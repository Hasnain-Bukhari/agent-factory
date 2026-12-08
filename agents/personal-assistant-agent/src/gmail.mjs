import { createHash } from 'node:crypto';
import { connectGoogle, exchangeGoogleToken } from './google-oauth.mjs';
import { containsSensitive } from './records.mjs';

const API = 'https://gmail.googleapis.com/gmail/v1/users/me/';
const scopes = ['gmail.readonly', 'gmail.send'].map(name => 'https://www.googleapis.com/auth/' + name);
const messageLimit = 16;
const bodyLimit = 6;
const addressPattern = /^(?=.{3,254}$)[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?)+$/;
const unsafeHeader = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u;
const displayControls = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\p{Cf}\p{Zl}\p{Zp}]/gu;
const allowedLabels = ['SENT', 'DRAFT', 'SPAM', 'TRASH', 'INBOX', 'UNREAD', 'IMPORTANT', 'STARRED'];
const metaFields = 'id,messages(id,threadId,internalDate,labelIds,snippet,payload(headers))';

export class GmailError extends Error {
  constructor(message, { status = null, disconnected = false } = {}) {
    super(message);
    this.status = status;
    this.disconnected = disconnected;
  }
}

const requestToken = (fields, fetchImpl) => exchangeGoogleToken(fields, fetchImpl,
  () => new GmailError('Gmail authorization is unavailable. Reconnect if consent has expired.'));

function verifyGrant(result) {
  const granted = typeof result.scope === 'string' ? new Set(result.scope.split(/\s+/).filter(Boolean)) : new Set();
  if (granted.size !== scopes.length || !scopes.every(scope => granted.has(scope))) {
    throw new GmailError('Gmail needs a separate grant for both read and send scopes. Use the Gmail Desktop client and grant both permissions.');
  }
}

export const connectGmail = options => connectGoogle({
  ...options, requestToken, ConsentError: GmailError, scope: scopes.join(' '), product: 'Gmail', verifyGrant
});

export const gmailId = value => typeof value === 'string' && /^[a-zA-Z0-9_-]{1,80}$/.test(value);
export function threadId(value) {
  const id = typeof value === 'string' ? value.replace(/^gmail:/i, '') : '';
  if (!gmailId(id)) throw new GmailError('Use the Gmail thread reference shown in search results.');
  return id;
}

export function mailText(value, limit, multiline = false) {
  if (typeof value !== 'string' || containsSensitive(value)) return '';
  const cleaned = value.replace(/\r\n?/g, '\n').replace(displayControls, ' ').trim();
  const result = (multiline ? cleaned : cleaned.replace(/\s+/g, ' ')).slice(0, limit).replace(/[\uD800-\uDBFF]$/u, '');
  return containsSensitive(result) ? '' : result;
}

function address(value) {
  if (typeof value !== 'string' || unsafeHeader.test(value)) return null;
  const trimmed = value.trim();
  const single = /^(?:[^<>",;]+|"[^"\\]*")?\s*<([^<>]+)>$/.exec(trimmed)?.[1] ?? trimmed;
  if (!addressPattern.test(single)) return null;
  const [local, domain] = single.split('@');
  if (local.length > 64 || local.startsWith('.') || local.endsWith('.') || local.includes('..')
    || domain.split('.').some(label => label.length > 63)) return null;
  return local + '@' + domain.toLowerCase();
}

const sameAddress = (left, right) => Boolean(left && right && left.toLowerCase() === right.toLowerCase());
const messageIdHeader = value => typeof value === 'string' && /^<[^<>]+>$/.test(value)
  && addressPattern.test(value.slice(1, -1)) ? value : null;

function header(headers, name) {
  const matches = headers.filter(field => typeof field?.name === 'string' && field.name.toLowerCase() === name);
  return matches.length === 1 && typeof matches[0].value === 'string' ? matches[0].value : null;
}

function decodeSubject(value) {
  if (value === null || unsafeHeader.test(value) || value.length > 1024) return null;
  try {
    return value.replace(/(\?=)[ \t]+(?==\?)/g, '$1').replace(/=\?([a-z0-9._-]+)\?([bq])\?([^? ]+)\?=/gi,
      (_word, charset, encoding, contents) => {
        if (encoding.toLowerCase() === 'b' && !/^[a-z0-9+/]+={0,2}$/i.test(contents)) throw new Error();
        const bytes = encoding.toLowerCase() === 'b' ? Buffer.from(contents, 'base64')
          : Buffer.from(contents.replace(/_/g, ' ').replace(/=([0-9a-f]{2})/gi, (_, code) => String.fromCharCode(parseInt(code, 16))), 'latin1');
        return new TextDecoder(charset, { fatal: true }).decode(bytes);
      });
  } catch {
    return null;
  }
}

function metadata(item, id) {
  const time = Number(item?.internalDate);
  if (item?.threadId !== id || !gmailId(item.id) || !/^\d{1,15}$/.test(item.internalDate ?? '')
    || time > 8_640_000_000_000_000 || !Array.isArray(item.labelIds) || !Array.isArray(item.payload?.headers)) {
    throw new GmailError('Gmail returned incomplete thread metadata.');
  }
  const headers = item.payload.headers;
  const from = header(headers, 'from');
  const subject = decodeSubject(header(headers, 'subject'));
  return {
    id: item.id, time, at: new Date(time).toISOString(), labels: allowedLabels.filter(label => item.labelIds.includes(label)),
    from: mailText(from, 240), to: address(header(headers, 'to')), recipient: address(from),
    subject: mailText(subject, 240) || '(no subject)', snippet: mailText(item.snippet, 420),
    replySubject: headers.some(field => /^subject$/i.test(field?.name ?? ''))
      ? (subject !== null && !unsafeHeader.test(subject) && subject.length <= 240 && !containsSensitive(subject) ? subject : null) : '',
    messageId: messageIdHeader(header(headers, 'message-id')), replyAddress: header(headers, 'reply-to'),
    hasReplyAddress: headers.some(field => /^reply-to$/i.test(field?.name ?? ''))
  };
}

async function boundedJSON(response, maxBytes) {
  if (!response.body || Number(response.headers.get('content-length')) > maxBytes) {
    await response.body?.cancel();
    throw new GmailError('Gmail returned a response beyond the read limit.');
  }
  const reader = response.body.getReader();
  const chunks = [];
  let size = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxBytes) throw new GmailError('Gmail returned a response beyond the read limit.');
      chunks.push(value);
    }
    return JSON.parse(Buffer.concat(chunks, size).toString('utf8'));
  } finally {
    await reader.cancel().catch(() => {});
  }
}

function plainText(root) {
  let visited = 0;
  const scan = (part, depth) => {
    if (!part || depth > 6 || ++visited > 30 || part.filename || part.body?.attachmentId
      || (Array.isArray(part.headers) && part.headers.some(field => /^content-disposition$/i.test(field?.name ?? '')
        && /^\s*attachment(?:\s|;|$)/i.test(field.value ?? '')))) return '';
    const mime = String(part.mimeType ?? '').toLowerCase();
    if (mime === 'text/plain' && typeof part.body?.data === 'string') {
      const { data } = part.body;
      if (!/^[\w-]+={0,2}$/.test(data)) return '';
      return mailText(Buffer.from(data.slice(0, 12_000), 'base64url').toString('utf8'), 1600, true);
    }
    if (!mime.startsWith('multipart/') || !Array.isArray(part.parts)) return '';
    for (const child of part.parts.slice(0, 12)) {
      const found = scan(child, depth + 1);
      if (found) return found;
    }
    return '';
  };
  return scan(root, 0);
}

export const latestMail = thread => thread.messages.at(-1);
export const incoming = message => Boolean(message && !message.labels.includes('SENT'));
export const gmailLink = id => 'https://mail.google.com/mail/#all/' + threadId(id);

export function replyTarget(thread, profile) {
  const message = latestMail(thread);
  if (!incoming(message) || !message.recipient || !message.messageId || message.replySubject === null
    || sameAddress(message.recipient, profile) || containsSensitive(message.recipient)
    || (message.hasReplyAddress && !sameAddress(address(message.replyAddress), message.recipient))) {
    throw new GmailError('Choose a thread whose latest message has a valid single sender, compatible reply address and usable reply headers.');
  }
  return { thread: thread.id, message: message.id, to: message.recipient, from: profile,
    subject: /^re:/i.test(message.replySubject) ? message.replySubject : 'Re:' + (message.replySubject ? ' ' + message.replySubject : ''),
    parent: message.messageId };
}

export function expectedContact(thread, profile) {
  const message = latestMail(thread);
  if (!message?.labels.includes('SENT') || !sameAddress(message.recipient, profile) || !message.to
    || sameAddress(message.to, profile) || containsSensitive(message.to)) {
    throw new GmailError('Choose a thread whose latest message you sent from your primary address to one recipient.');
  }
  return { message: message.id, contact: message.to };
}

export function replyReceived(record, thread) {
  const index = thread.messages.findIndex(message => message.id === record.message);
  if (index === -1) return null;
  return thread.messages.slice(index + 1).some(message => incoming(message) && sameAddress(message.recipient, record.contact));
}

function encodedSubject(subject) {
  if (/^[\x20-\x7e]*$/.test(subject)) return subject;
  const prefix = /^re: */i.exec(subject)?.[0] ?? '';
  const words = [];
  let part = '';
  for (const character of subject.slice(prefix.length)) {
    if (Buffer.byteLength(part + character) > 42) {
      words.push(part);
      part = '';
    }
    part += character;
  }
  if (part) words.push(part);
  return prefix + words.map(word => '=?UTF-8?B?' + Buffer.from(word).toString('base64') + '?=').join('\r\n ');
}

function replyMime(target, content, messageId) {
  if (!gmailId(target.thread) || !gmailId(target.message) || !addressPattern.test(target.to) || !addressPattern.test(target.from)
    || !target.subject || target.subject.length > 244 || unsafeHeader.test(target.subject)
    || !messageIdHeader(target.parent) || !messageIdHeader(messageId)
    || typeof content !== 'string' || !content.trim() || content.length > 2400 || mailText(content, 2400, true) !== content) {
    throw new GmailError('The reply contains invalid headers or body text.');
  }
  const body = Buffer.from(content.replace(/\n/g, '\r\n')).toString('base64').match(/.{1,76}/g).join('\r\n');
  return Buffer.from([
    'From: ' + target.from, 'To: ' + target.to, 'Subject: ' + encodedSubject(target.subject),
    'In-Reply-To: ' + target.parent, 'References: ' + target.parent, 'Message-ID: ' + messageId,
    'MIME-Version: 1.0', 'Content-Type: text/plain; charset=UTF-8', 'Content-Transfer-Encoding: base64', '', body, ''
  ].join('\r\n')).toString('base64url');
}

export function createGmail({ readCredentials, fetchImpl = fetch }) {
  let cached;
  let refresh;
  async function credentials(expected) {
    let data;
    try { data = await readCredentials(); } catch {}
    if (![data?.client_id, data?.client_secret, data?.refresh_token].every(value => typeof value === 'string' && value.length)) {
      throw new GmailError('Gmail is not connected.', { disconnected: true });
    }
    const connection = createHash('sha256').update(JSON.stringify([data.client_id, data.refresh_token])).digest('hex');
    if (expected && connection !== expected) {
      throw new GmailError('The Gmail connection changed. Review the current account and start again.', { disconnected: true });
    }
    return { ...data, connection };
  }

  async function token(expected) {
    const { connection, client_id, client_secret, refresh_token } = await credentials(expected);
    if (cached?.connection === connection && cached.expiresAt > Date.now()) return cached.value;
    if (refresh?.connection !== connection) {
      const pending = requestToken({ client_id, client_secret, refresh_token, grant_type: 'refresh_token' }, fetchImpl).then(body => {
        if (body.scope) verifyGrant(body);
        cached = { connection, value: body.access_token, expiresAt: Date.now() + Math.max(0, body.expires_in - 60) * 1000 };
        return body.access_token;
      }).finally(() => { if (refresh?.pending === pending) refresh = undefined; });
      refresh = { connection, pending };
    }
    return refresh.pending;
  }

  async function request(resource, params, connection, { body, beforePost, limit = 512 * 1024 } = {}) {
    const bearer = await token(connection);
    if (beforePost) await beforePost();
    const url = new URL(resource, API);
    url.search = new URLSearchParams(Array.isArray(params) ? params : Object.entries(params));
    const errorMessage = body ? 'Gmail did not verify the send.' : 'Gmail could not be read.';
    try {
      const response = await fetchImpl(url.href, {
        method: body ? 'POST' : 'GET', headers: { authorization: 'Bearer ' + bearer,
          ...(body ? { 'content-type': 'application/json' } : {}) },
        ...(body ? { body: JSON.stringify(body) } : {}), redirect: 'error', signal: AbortSignal.timeout(12_000)
      });
      if (response.status === 401 && cached?.value === bearer) cached = undefined;
      if (!response.ok) {
        await response.body?.cancel();
        throw new GmailError(errorMessage, { status: response.status });
      }
      return await boundedJSON(response, limit);
    } catch (error) {
      if (error instanceof GmailError) throw error;
      throw new GmailError(errorMessage);
    }
  }

  async function getThread(id, connection, { content = false } = {}) {
    const key = threadId(id);
    const headers = ['From', 'To', 'Subject', 'Message-ID', 'Reply-To'].map(name => ['metadataHeaders', name]);
    const data = await request('threads/' + key, [['format', 'metadata'], ['fields', metaFields], ...headers], connection);
    if (data?.id !== key || !Array.isArray(data.messages) || !data.messages.length) throw new GmailError('Gmail returned an invalid thread.');
    const excluded = new Set(['DRAFT', 'SPAM', 'TRASH']);
    const messages = data.messages.filter(item => !Array.isArray(item?.labelIds) || !item.labelIds.some(label => excluded.has(label)))
      .map(item => metadata(item, key)).sort((a, b) => a.time - b.time);
    if (new Set(messages.map(message => message.id)).size !== messages.length) throw new GmailError('Gmail returned duplicate message IDs.');
    const recent = messages.slice(-(content ? bodyLimit : messageLimit));
    if (content) {
      await Promise.all(recent.map(async message => {
        try {
          const full = await request('messages/' + message.id, { format: 'full', fields: 'id,threadId,payload' }, connection, { limit: 256 * 1024 });
          if (full.id === message.id && full.threadId === key) message.body = plainText(full.payload);
        } catch {}
      }));
    }
    return { id: key, messages: recent, partial: recent.length < messages.length || (content && recent.some(message => !message.body)) };
  }

  return {
    async connection() { return (await credentials()).connection; },
    async profile(connection) {
      const data = await request('profile', { fields: 'emailAddress' }, connection);
      const profile = address(data?.emailAddress);
      if (!profile || containsSensitive(profile)) throw new GmailError('Gmail did not verify the mailbox address.');
      return profile;
    },
    async search(query, connection, limit = 8) {
      if (typeof query !== 'string' || !query.trim() || query.length > 200 || unsafeHeader.test(query)
        || !Number.isInteger(limit) || limit < 1 || limit > 8 || containsSensitive(query)) throw new GmailError('Use a Gmail search of up to 200 characters.');
      const data = await request('threads', { q: query, maxResults: String(limit), fields: 'threads(id),nextPageToken' }, connection);
      const listed = data?.threads ?? [];
      if (!Array.isArray(listed) || listed.some(item => !gmailId(item?.id))) throw new GmailError('Gmail returned invalid search results.');
      const ids = [...new Set(listed.slice(0, limit).map(item => item.id))];
      const results = await Promise.allSettled(ids.map(id => getThread(id, connection)));
      return { threads: results.filter(result => result.status === 'fulfilled').map(result => result.value),
        partial: Boolean(data.nextPageToken || listed.length > limit || results.some(result => result.status === 'rejected')) };
    },
    getThread,
    async send(target, body, messageId, connection, beforePost) {
      const raw = replyMime(target, body, messageId);
      const result = await request('messages/send', { fields: 'id,threadId' }, connection,
        { body: { raw, threadId: target.thread }, beforePost, limit: 16 * 1024 });
      if (!gmailId(result?.id) || result.threadId !== target.thread) throw new GmailError('Gmail returned an unverified send response.');
      return result;
    },
    async sentMessage(messageId, connection, expectedThread) {
      if (!messageIdHeader(messageId) || !gmailId(expectedThread)) throw new GmailError('The local send reference is invalid.');
      const data = await request('messages', { q: 'in:sent rfc822msgid:' + messageId.slice(1, -1),
        maxResults: '3', fields: 'messages(id,threadId)' }, connection);
      const matches = data?.messages ?? [];
      if (!Array.isArray(matches) || matches.some(match => !gmailId(match?.id) || !gmailId(match.threadId))) {
        throw new GmailError('Gmail returned invalid send verification results.');
      }
      for (const match of matches.slice(0, 3)) {
        if (match.threadId !== expectedThread) continue;
        const message = await request('messages/' + match.id, { format: 'metadata', metadataHeaders: 'Message-ID',
          fields: 'id,threadId,labelIds,payload(headers)' }, connection);
        if (message?.id === match.id && message.threadId === match.threadId && message.labelIds?.includes('SENT')
          && Array.isArray(message.payload?.headers) && header(message.payload.headers, 'message-id') === messageId) return match;
      }
      return null;
    }
  };
}
