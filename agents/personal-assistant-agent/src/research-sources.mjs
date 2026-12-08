import { lookup } from 'node:dns';
import { request } from 'node:https';
import { isIP } from 'node:net';

const wiki = 'https://en.wikipedia.org';
const weekendSources = [
  'https://www.bacc.or.th/en/whats-on',
  'https://rivercitybangkok.com/whats-on/'
];
const maxBytes = 768 * 1024;
const maxPageText = 8_000;
const maxWatchAgeSeconds = 300;

function parseUrl(value, base) {
  try { return new URL(value, base); }
  catch { return null; }
}

export function publicPage(value) {
  if (typeof value !== 'string' || value.length > 400 || /[\s\\?#]|%(?:0[0-9a-f]|1[0-9a-f]|7f)/iu.test(value)
    || !/^https:\/\/[a-z0-9-]/iu.test(value) || /^https:\/\/[^/]*@/iu.test(value)) return null;
  const url = parseUrl(value);
  if (!url || url.username || url.password || url.port || url.search || url.hash || isIP(url.hostname.replace(/^\[|\]$/g, ''))
    || !/^[a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z]{2,63}$/u.test(url.hostname)
    || /(?:^|\.)(?:local|internal|localhost|test|example|onion|invalid)$/u.test(url.hostname)) return null;
  return url;
}

function publicIPv4(address) {
  if (isIP(address) !== 4) return false;
  const [first, second, third] = address.split('.').map(Number);
  return first > 0 && first < 224 && ![10, 127].includes(first)
    && !(first === 100 && second >= 64 && second <= 127)
    && !(first === 169 && second === 254) && !(first === 172 && second >= 16 && second <= 31)
    && !(first === 192 && (second === 168 || second === 0 && third <= 2 || second === 88 && third === 99))
    && !(first === 198 && ([18, 19].includes(second) || second === 51 && third === 100))
    && !(first === 203 && second === 0 && third === 113);
}

function pinnedPublicLookup(host, _options, done) {
  lookup(host, { family: 4, all: true }, (error, answers) => {
    if (error || !answers.length || answers.some(({ address }) => !publicIPv4(address))) {
      return done(new Error('No public IPv4 address was verified.'));
    }
    done(null, answers[0].address, 4);
  });
}

function get(url, signal, types, exact, redirects = 0) {
  return new Promise((resolve, reject) => {
    const req = request(url, {
      method: 'GET', signal, family: 4, lookup: pinnedPublicLookup, agent: false,
      headers: { 'user-agent': 'PersonalAssistantResearch/0.1 (local public research)', accept: types.join(', '),
        'cache-control': 'no-cache', 'accept-encoding': 'identity' }
    }, response => {
      const status = response.statusCode;
      if ([301, 302, 303, 307, 308].includes(status)) {
        response.destroy();
        const next = parseUrl(response.headers.location ?? '', url);
        if (exact || redirects >= 2 || !response.headers.location || !next || next.origin !== url.origin || !publicPage(next.href)) {
          return reject(new Error('Unverified public redirect.'));
        }
        return resolve(get(next, signal, types, exact, redirects + 1));
      }
      const type = response.headers['content-type']?.split(';')[0]?.toLowerCase();
      const encoding = response.headers['content-encoding'];
      if (status !== 200 || !types.includes(type) || (encoding && encoding !== 'identity')
        || Number(response.headers['content-length']) > maxBytes) {
        response.destroy();
        return reject(new Error('The public source returned an unsupported response.'));
      }
      const chunks = [];
      let bytes = 0;
      response.on('data', chunk => {
        bytes += chunk.length;
        if (bytes > maxBytes) response.destroy(new Error('The public source exceeded its size limit.'));
        else chunks.push(chunk);
      });
      response.on('error', reject);
      response.on('end', () => resolve({
        body: Buffer.concat(chunks).toString('utf8'), type, url: url.href, lastModified: response.headers['last-modified'],
        age: response.headers.age, date: response.headers.date
      }));
    });
    req.on('error', reject);
    req.end();
  });
}

const fetchPublic = (url, types, { exact = false } = {}) => get(url, AbortSignal.timeout(8_000), types, exact);
const entities = { amp: '&', apos: "'", quot: '"', lt: '<', gt: '>', nbsp: ' ', ndash: '–', mdash: '—',
  rsquo: '’', lsquo: '‘', rdquo: '”', ldquo: '“', hellip: '…' };

function decodeEntities(value) {
  return value.replace(/&(#x[0-9a-f]{1,6}|#\d{1,7}|[a-z]+);/giu, (entity, token) => {
    const code = token[0] === '#' ? Number(token[1].toLowerCase() === 'x' ? '0x' + token.slice(2) : token.slice(1)) : 0;
    if (code > 0 && code <= 0x10ffff && (code < 0xd800 || code > 0xdfff)) return String.fromCodePoint(code);
    return Object.hasOwn(entities, token) ? entities[token] : entity;
  });
}

export const normalizeEvidence = value => value.normalize('NFC').replace(/[\p{Cf}\p{Cc}\s]+/gu, ' ').trim();

function pageText(html) {
  const visible = html.replace(/<!--[\s\S]*?-->/gu, ' ')
    .replace(/<(script|style|noscript|template|svg|iframe|head|nav|footer)\b[^>]*>[\s\S]*?<\/\1\s*>/giu, ' ');
  return normalizeEvidence(decodeEntities(visible.replace(/<[^>]*>/gu, ' '))).slice(0, maxPageText);
}

function verifiedPage(target, response) {
  const url = publicPage(response.url);
  if (!url || url.origin !== target.origin || Number(response.age) > 86_400
    || !['text/html', 'text/plain'].includes(response.type)) throw new Error('The public source was stale or unverified.');
  const text = response.type === 'text/html' ? pageText(response.body) : normalizeEvidence(response.body).slice(0, maxPageText);
  if (!text) throw new Error('The public source did not provide readable text.');
  const modified = typeof response.lastModified === 'string' ? Date.parse(response.lastModified) : NaN;
  return { url: url.href, text, modified: Number.isFinite(modified) ? new Date(modified).toISOString().slice(0, 10) : null };
}

async function wikipediaLinks(topic, read) {
  const search = new URL('/w/rest.php/v1/search/page', wiki);
  search.searchParams.set('q', topic);
  search.searchParams.set('limit', '3');
  const response = await read(search, ['application/json']);
  if (response.url !== search.href || Number(response.age) > 86_400) throw new Error('The public index was stale or unverified.');
  const { pages } = JSON.parse(response.body);
  if (!Array.isArray(pages)) throw new Error('The public index returned an unsupported response.');
  return pages.slice(0, 3).flatMap(({ key }) =>
    typeof key === 'string' && key.length > 0 && key.length <= 100 && !/[\p{Cc}\p{Cf}\/:#?]/u.test(key) && !['.', '..'].includes(key)
      ? [wiki + '/wiki/' + encodeURIComponent(key)] : []);
}

export function createResearchSources({ read = fetchPublic, clock = () => new Date() } = {}) {
  return {
    async readWatchPage(link, inspect) {
      const target = publicPage(link);
      if (!target) throw new Error('Invalid public watch source.');
      const response = await read(target, ['text/html', 'text/plain'], { exact: true });
      const page = verifiedPage(target, response);
      const checkedAt = clock();
      const sourceTime = new Date(response.date);
      const elapsed = checkedAt - sourceTime;
      const validAge = response.age === undefined || (typeof response.age === 'string'
        && /^\d+$/u.test(response.age) && Number(response.age) <= maxWatchAgeSeconds);
      if (page.url !== target.href || sourceTime.toUTCString() !== response.date
        || !Number.isFinite(elapsed) || elapsed < 0 || elapsed > maxWatchAgeSeconds * 1_000 || !validAge) {
        throw new Error('The watch source was stale or could not be verified at the exact page.');
      }
      if (inspect) {
        const freshUntil = new Date(Math.min(+sourceTime + maxWatchAgeSeconds * 1_000,
          +checkedAt + (maxWatchAgeSeconds - Number(response.age ?? 0)) * 1_000));
        const checked = checkedAt.toISOString();
        return { value: inspect(response, checked), checkedAt: checked, freshUntil: freshUntil.toISOString() };
      }
      return { ...page, checkedAt: checkedAt.toISOString() };
    },
    async collect({ mode, topic, urls }) {
      let indexUnavailable = false;
      let links = mode === 'bangkok_weekend' ? weekendSources : urls;
      if (!links.length) {
        const comparison = mode === 'comparison' && /^(.*?)\s+(?:vs\.?|versus|with|and)\s+(.+)$/iu.exec(topic);
        const queries = comparison ? comparison.slice(1) : [topic];
        const searches = await Promise.allSettled(queries.map(query => wikipediaLinks(query, read)));
        indexUnavailable = searches.some(result => result.status === 'rejected');
        links = searches.flatMap(result => result.status === 'fulfilled' ? result.value.slice(0, comparison ? 2 : 3) : []);
      }
      const results = await Promise.allSettled([...new Set(links)].map(async link => {
        const target = publicPage(link);
        if (!target) throw new Error('Invalid public source.');
        return verifiedPage(target, await read(target, ['text/html', 'text/plain']));
      }));
      return {
        pages: results.filter(result => result.status === 'fulfilled').map(result => result.value),
        unavailable: results.filter(result => result.status === 'rejected').length,
        indexUnavailable
      };
    }
  };
}
