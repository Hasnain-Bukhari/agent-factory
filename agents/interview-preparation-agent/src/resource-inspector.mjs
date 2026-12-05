import { createHash } from 'node:crypto';
import { lookup } from 'node:dns/promises';
import https from 'node:https';
import { isIP } from 'node:net';
import { createStableId } from './storage.mjs';

const MAX_URL_LENGTH = 2000;
const MAX_BYTES = 512 * 1024;
const MAX_REDIRECTS = 3;
const TIMEOUT_MS = 10_000;
const ALLOWED_CONTENT_TYPES = new Set(['text/html', 'text/plain']);
const INSPECTION_ID = /^inspection_[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

function timestamp(value, label) {
  const normalized = value instanceof Date ? value.toISOString() : value;
  if (typeof normalized !== 'string' || !/^\d{4}-\d{2}-\d{2}T/.test(normalized) || !Number.isFinite(Date.parse(normalized))) {
    throw new Error(`${label} must be an ISO date-time.`);
  }
  return normalized;
}

function text(value, label, maximum) {
  if (typeof value !== 'string') throw new Error(`${label} must be text.`);
  const normalized = value.trim();
  if (!normalized || normalized.length > maximum || /\p{C}/u.test(normalized)) throw new Error(`${label} is invalid.`);
  return normalized;
}

function normalizeUrl(value) {
  if (typeof value !== 'string' || !value.trim() || value.length > MAX_URL_LENGTH) {
    throw new Error('Resource URL is invalid.');
  }
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new Error('Resource URL must be valid public HTTPS.');
  }
  if (url.protocol !== 'https:' || url.username || url.password || (url.port && url.port !== '443')) {
    throw new Error('Resource URL must be public HTTPS without credentials or a custom port.');
  }
  url.hash = '';
  if (url.href.length > MAX_URL_LENGTH) throw new Error('Resource URL is too long.');
  const hostname = url.hostname.toLowerCase().replace(/\.$/, '').replace(/^\[|\]$/g, '');
  if (!hostname || hostname === 'localhost' || hostname.endsWith('.localhost') || hostname.endsWith('.local')) {
    throw new Error('Resource URL host is not public.');
  }
  return url;
}

function publicIpv4(address) {
  const octets = address.split('.').map(Number);
  if (octets.length !== 4 || octets.some(value => !Number.isInteger(value) || value < 0 || value > 255)) return false;
  const [a, b, c] = octets;
  if (a === 0 || a === 10 || a === 127 || a >= 224) return false;
  if (a === 100 && b >= 64 && b <= 127) return false;
  if (a === 169 && b === 254) return false;
  if (a === 172 && b >= 16 && b <= 31) return false;
  if (a === 192 && (b === 168 || b === 0 || (b === 88 && c === 99) || (b === 0 && c === 2))) return false;
  if (a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100))) return false;
  if (a === 203 && b === 0 && c === 113) return false;
  return true;
}

function publicIpv6(address) {
  const normalized = address.toLowerCase().split('%')[0];
  const mapped = normalized.match(/::ffff:(\d+\.\d+\.\d+\.\d+)$/);
  if (mapped) return publicIpv4(mapped[1]);
  const first = Number.parseInt(normalized.split(':')[0], 16);
  return Number.isInteger(first) && first >= 0x2000 && first <= 0x3fff
    && !normalized.startsWith('2001:db8:');
}

export function isPublicAddress(address) {
  const family = isIP(address);
  return family === 4 ? publicIpv4(address) : family === 6 ? publicIpv6(address) : false;
}

async function defaultResolver(hostname) {
  return lookup(hostname, { all: true, verbatim: true });
}

async function resolveAddress(url, resolver) {
  const hostname = url.hostname.replace(/^\[|\]$/g, '');
  if (isIP(hostname)) {
    if (!isPublicAddress(hostname)) throw new Error('Resource URL resolves to a non-public address.');
    return { address: hostname, family: isIP(hostname) };
  }
  let answers;
  try {
    answers = await resolver(hostname);
  } catch {
    throw new Error('Resource host could not be resolved.');
  }
  if (!Array.isArray(answers)) answers = [answers];
  const normalized = answers.map(answer => typeof answer === 'string'
    ? { address: answer, family: isIP(answer) }
    : { address: answer?.address, family: answer?.family || isIP(answer?.address) });
  if (!normalized.length || normalized.some(answer => !answer.address || !isPublicAddress(answer.address))) {
    throw new Error('Resource host resolved to a non-public or invalid address.');
  }
  return normalized[0];
}

function pinnedRequest({ url, address, family, maxBytes = MAX_BYTES, timeoutMs = TIMEOUT_MS }) {
  return new Promise((resolve, reject) => {
    const request = https.request(url, {
      method: 'GET',
      agent: false,
      family,
      autoSelectFamily: false,
      signal: AbortSignal.timeout(timeoutMs),
      headers: {
        accept: 'text/html,text/plain;q=0.9',
        'accept-encoding': 'identity',
        'user-agent': 'InterviewPreparationAgent/0.1 resource-inspector'
      },
      servername: url.hostname,
      lookup(_hostname, _options, callback) {
        callback(null, address, family);
      }
    }, response => {
      response.on('error', reject);
      response.on('aborted', () => reject(new Error('Resource response was interrupted.')));
      const headers = Object.fromEntries(Object.entries(response.headers).map(([key, value]) => [
        key.toLowerCase(), Array.isArray(value) ? value.join(', ') : value || ''
      ]));
      if ([301, 302, 303, 307, 308].includes(response.statusCode)) {
        response.resume();
        resolve({ status: response.statusCode, headers, body: Buffer.alloc(0) });
        return;
      }
      const declared = Number(headers['content-length']);
      if (Number.isFinite(declared) && declared > maxBytes) {
        response.destroy();
        reject(new Error('Resource response exceeds the inspection size limit.'));
        return;
      }
      const chunks = [];
      let size = 0;
      response.on('data', chunk => {
        size += chunk.length;
        if (size > maxBytes) {
          response.destroy(new Error('Resource response exceeds the inspection size limit.'));
          return;
        }
        chunks.push(chunk);
      });
      response.on('end', () => resolve({ status: response.statusCode, headers, body: Buffer.concat(chunks) }));
    });
    request.setTimeout(timeoutMs, () => request.destroy(new Error('Resource inspection timed out.')));
    request.on('error', reject);
    request.end();
  });
}

function decodeEntities(value) {
  const character = code => Number.isInteger(code) && code >= 0 && code <= 0x10ffff
    ? String.fromCodePoint(code) : ' ';
  return value
    .replace(/&amp;/gi, '&').replace(/&lt;/gi, '<').replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"').replace(/&#39;|&apos;/gi, "'")
    .replace(/&#(\d+);/g, (_match, code) => character(Number(code)))
    .replace(/&#x([0-9a-f]+);/gi, (_match, code) => character(parseInt(code, 16)));
}

function cleanMarkup(value, maximum) {
  const cleaned = decodeEntities(value.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim());
  return cleaned && !/\p{C}/u.test(cleaned) ? cleaned.slice(0, maximum) : null;
}

function inspectBody(body, contentType, finalUrl) {
  const source = body.toString('utf8');
  if (source.includes('\uFFFD')) throw new Error('Resource response is not valid UTF-8 text.');
  if (contentType === 'text/plain') {
    const firstLine = source.split(/\r?\n/).map(line => line.trim()).find(Boolean);
    const title = firstLine ? text(firstLine.slice(0, 300), 'Resource title', 300) : finalUrl.hostname;
    return { title, sections: [{ label: title, locator: finalUrl.href }], previews: [source.trim().slice(0, 1000)] };
  }
  const withoutScripts = source.replace(/<(script|style|template|nav|footer)\b[^>]*>[\s\S]*?<\/\1>/gi, ' ');
  const titleMatch = withoutScripts.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i);
  const title = cleanMarkup(titleMatch?.[1] || '', 300) || finalUrl.hostname;
  const sections = [];
  const main = withoutScripts.match(/<main\b[^>]*>([\s\S]*?)<\/main>/i)?.[1] || withoutScripts;
  const headingPattern = /<h([1-6])\b([^>]*)>([\s\S]*?)<\/h\1>/gi;
  const offsets = [];
  let match;
  while ((match = headingPattern.exec(main)) && sections.length < 80) {
    const label = cleanMarkup(match[3], 300);
    if (!label) continue;
    const idMatch = match[2].match(/\s+id\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s>]+))/i);
    const locator = new URL(finalUrl.href);
    if (idMatch) locator.hash = encodeURIComponent(idMatch[1] || idMatch[2] || idMatch[3]);
    sections.push({ label, locator: locator.href });
    offsets.push([match.index, headingPattern.lastIndex]);
  }
  if (!sections.length) {
    return { title, sections: [{ label: title, locator: finalUrl.href }], previews: [''] };
  }
  return {
    title, sections,
    previews: offsets.map(([, start], index) =>
      cleanMarkup(main.slice(start, Math.min(offsets[index + 1]?.[0] ?? main.length, start + 12_000)), 1000) || '')
  };
}

function validateHeaders(result) {
  if (!result || typeof result !== 'object' || !Number.isInteger(result.status) || !result.headers
    || !Buffer.isBuffer(result.body)) throw new Error('Resource transport returned an invalid response.');
  const encoding = String(result.headers['content-encoding'] || '').trim().toLowerCase();
  if (encoding && encoding !== 'identity') throw new Error('Compressed resource responses are not accepted for bounded inspection.');
}

export async function inspectResourceCandidate(urlValue, {
  confirmed = false,
  at,
  resolver = defaultResolver,
  transport = pinnedRequest,
  onPreview,
  maxBytes = MAX_BYTES,
  timeoutMs = TIMEOUT_MS,
  maxRedirects = MAX_REDIRECTS
} = {}) {
  if (confirmed !== true) throw new Error('Resource network inspection requires explicit owner confirmation.');
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 1024 || maxBytes > MAX_BYTES) throw new Error('Resource inspection size bound is invalid.');
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 100 || timeoutMs > TIMEOUT_MS) throw new Error('Resource inspection timeout is invalid.');
  if (!Number.isSafeInteger(maxRedirects) || maxRedirects < 0 || maxRedirects > MAX_REDIRECTS) throw new Error('Resource redirect bound is invalid.');
  const requested = normalizeUrl(urlValue);
  let current = requested;
  const redirectChain = [];
  let response;
  for (let redirects = 0; ; redirects += 1) {
    const deadline = AbortSignal.timeout(timeoutMs);
    let listener;
    const timedOut = new Promise((_, reject) => {
      listener = () => reject(new Error('Resource inspection timed out.'));
      deadline.addEventListener('abort', listener, { once: true });
    });
    let resolved;
    try {
      resolved = await Promise.race([resolveAddress(current, resolver), timedOut]);
    } finally {
      deadline.removeEventListener('abort', listener);
    }
    response = await transport({ url: current, ...resolved, maxBytes, timeoutMs });
    validateHeaders(response);
    if (![301, 302, 303, 307, 308].includes(response.status)) break;
    if (redirects >= maxRedirects) throw new Error('Resource inspection exceeded the redirect limit.');
    const location = response.headers.location;
    if (!location) throw new Error('Resource redirect is missing a location.');
    const next = normalizeUrl(new URL(location, current).href);
    redirectChain.push(next.href);
    current = next;
  }
  if (response.status !== 200) throw new Error(`Resource inspection failed with HTTP status ${response.status}.`);
  if (response.body.length > maxBytes) throw new Error('Resource response exceeds the inspection size limit.');
  const rawContentType = String(response.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
  if (!ALLOWED_CONTENT_TYPES.has(rawContentType)) throw new Error(`Resource content type is not inspectable: ${rawContentType || 'missing'}.`);
  const inspected = inspectBody(response.body, rawContentType, current);
  onPreview?.(inspected.sections.map((section, index) => ({ ...section, excerpt: inspected.previews[index] })));
  return {
    schema_version: 1,
    id: createStableId('inspection'),
    requested_url: requested.href,
    final_url: current.href,
    retrieved_at: timestamp(at || new Date(), 'Resource retrieval time'),
    http_status: response.status,
    content_type: rawContentType,
    byte_length: response.body.length,
    content_sha256: createHash('sha256').update(response.body).digest('hex'),
    title: inspected.title,
    publisher_host: current.hostname.toLowerCase(),
    inspected_sections: inspected.sections.slice(0, 20),
    redirect_chain: redirectChain
  };
}

export function validateResourceInspection(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Resource inspection must be an object.');
  const expected = [
    'schema_version', 'id', 'requested_url', 'final_url', 'retrieved_at', 'http_status', 'content_type',
    'byte_length', 'content_sha256', 'title', 'publisher_host', 'inspected_sections', 'redirect_chain'
  ].sort();
  const actual = Object.keys(value).sort();
  if (actual.length !== expected.length || actual.some((key, index) => key !== expected[index])) {
    throw new Error('Resource inspection contains unsupported or missing fields.');
  }
  if (value.schema_version !== 1 || typeof value.id !== 'string' || !INSPECTION_ID.test(value.id)) throw new Error('Resource inspection identity is invalid.');
  const requested = normalizeUrl(value.requested_url);
  const final = normalizeUrl(value.final_url);
  timestamp(value.retrieved_at, 'Resource inspection retrieved_at');
  if (value.http_status !== 200 || !ALLOWED_CONTENT_TYPES.has(value.content_type)) throw new Error('Resource inspection access result is invalid.');
  if (!Number.isSafeInteger(value.byte_length) || value.byte_length < 0 || value.byte_length > MAX_BYTES) throw new Error('Resource inspection byte length is invalid.');
  if (typeof value.content_sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(value.content_sha256)) throw new Error('Resource inspection digest is invalid.');
  text(value.title, 'Resource inspection title', 300);
  if (value.publisher_host !== final.hostname.toLowerCase()) throw new Error('Resource inspection publisher host does not match its final URL.');
  if (!Array.isArray(value.inspected_sections) || !value.inspected_sections.length || value.inspected_sections.length > 20) throw new Error('Resource inspected sections are invalid.');
  for (const section of value.inspected_sections) {
    if (!section || typeof section !== 'object' || Array.isArray(section)
      || Object.keys(section).sort().join(',') !== 'label,locator') throw new Error('Resource inspected section is invalid.');
    text(section.label, 'Resource inspected section label', 300);
    const locator = normalizeUrl(section.locator);
    if (locator.origin !== final.origin || locator.pathname !== final.pathname || locator.search !== final.search) {
      throw new Error('Resource inspected section locator must remain within the inspected document.');
    }
  }
  if (!Array.isArray(value.redirect_chain) || value.redirect_chain.length > MAX_REDIRECTS) throw new Error('Resource redirect chain is invalid.');
  value.redirect_chain.forEach(item => normalizeUrl(item));
  if (value.redirect_chain.length && value.redirect_chain.at(-1) !== final.href) throw new Error('Resource redirect chain does not end at the final URL.');
  if (!value.redirect_chain.length && requested.href !== final.href) throw new Error('Resource final URL differs without a redirect record.');
  return structuredClone(value);
}
