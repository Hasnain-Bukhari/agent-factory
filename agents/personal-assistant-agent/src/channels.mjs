import { execFileSync } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { digest } from './agent.mjs';
import { RejectedDelivery } from './scheduler.mjs';

const service = 'agent-factory.personal-assistant-agent';
const timeout = (ms, signal) => signal ? AbortSignal.any([signal, AbortSignal.timeout(ms)]) : AbortSignal.timeout(ms);
const safeTelegramId = value => /^[1-9]\d{0,19}$/.test(String(value));
const safeWhatsAppId = value => /^user:[a-zA-Z0-9._-]{1,150}$/.test(String(value));
const isOwner = { telegram: safeTelegramId, whatsapp: safeWhatsAppId };
const telegramCursorMaxAge = 6 * 86_400_000;
const preSubmissionErrors = new Set(['ENOTFOUND', 'EAI_AGAIN', 'ECONNREFUSED', 'ENETUNREACH', 'EHOSTUNREACH', 'UND_ERR_CONNECT_TIMEOUT']);

async function channelFetch(fetchImpl, url, options, delivery) {
  try { return await fetchImpl(url, options); }
  catch (error) {
    if (delivery && preSubmissionErrors.has(error?.cause?.code)) throw new RejectedDelivery({ retrySeconds: 60 });
    throw error;
  }
}

export function getSecret(account) {
  try {
    return execFileSync('/usr/bin/security', ['find-generic-password', '-s', service, '-a', account, '-w'], {
      encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 10000
    }).trim() || null;
  } catch {
    return null;
  }
}

export function saveSetting(account, value) {
  // This path accepts account identifiers and base64url-encoded OAuth data.
  // Send it through stdin, never as an argument visible in process listings.
  if (!/^[a-zA-Z0-9:._-]+$/.test(value)) throw new Error('Invalid Keychain setting.');
  try {
    execFileSync('/usr/bin/security', ['-i'], {
      input: 'add-generic-password -U -s ' + service + ' -a ' + account + ' -w ' + value + '\n',
      stdio: ['pipe', 'ignore', 'ignore'], timeout: 15000
    });
    if (getSecret(account) !== value) throw new Error();
  } catch {
    throw new Error('The assistant could not verify the macOS Keychain entry.');
  }
}

export function setupChannel(channel, ownerId) {
  if (!isOwner[channel]?.(ownerId)) throw new Error('Enter the correct private ' + channel + ' owner ID.');
  const account = channel + '-credential';
  console.log('Enter the agent-specific ' + channel + ' credential in the hidden Keychain prompt.');
  execFileSync('/usr/bin/security', ['add-generic-password', '-U', '-s', service, '-a', account, '-w'], { stdio: 'inherit' });
  if (!getSecret(account)) throw new Error('The channel credential could not be verified in Keychain.');
  saveSetting(channel + '-owner', ownerId);
}

export function calendarCredentials() {
  const value = getSecret('google-calendar-oauth');
  return value && JSON.parse(Buffer.from(value, 'base64url').toString('utf8'));
}

export function saveCalendarCredentials(credentials) {
  saveSetting('google-calendar-oauth', Buffer.from(JSON.stringify(credentials)).toString('base64url'));
}

export function gmailCredentials() {
  const value = getSecret('google-gmail-oauth');
  return value && JSON.parse(Buffer.from(value, 'base64url').toString('utf8'));
}

export function saveGmailCredentials(credentials) {
  saveSetting('google-gmail-oauth', Buffer.from(JSON.stringify(credentials)).toString('base64url'));
}

async function parseResponse(response, { delivery = false, telegram = false } = {}) {
  const raw = response.status === 204 ? '' : await response.text();
  let parsed;
  try { parsed = raw ? JSON.parse(raw) : null; }
  catch { throw new Error('The private channel returned an invalid response.'); }
  if (!response.ok || (telegram && parsed?.ok !== true)) {
    const status = telegram && Number.isInteger(parsed?.error_code) ? parsed.error_code : response.status;
    if (delivery && [400, 401, 403, 404, 429].includes(status)) {
      const seconds = Number(parsed?.parameters?.retry_after ?? response.headers.get('retry-after'));
      throw new RejectedDelivery(status === 429 ? { retrySeconds: seconds > 0 ? seconds : 60 } : {});
    }
    throw new Error('The private channel request failed.');
  }
  return { parsed, raw };
}

export function createTelegramClient({ credential, fetchImpl = fetch }) {
  const request = async (method, body, { signal, delivery = false } = {}) => {
    const url = 'https://api.telegram.org/bot' + credential + '/' + method;
    const response = await channelFetch(fetchImpl, url, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
      signal: timeout(35000, signal), redirect: 'error'
    }, delivery);
    return (await parseResponse(response, { delivery, telegram: true })).parsed.result;
  };
  return {
    async poll(cursor, signal) {
      const result = await request('getUpdates', { ...(cursor != null ? { offset: cursor } : {}), timeout: 20, allowed_updates: ['message'] }, { signal });
      if (!Array.isArray(result)) throw new Error('Invalid Telegram poll result.');
      const updates = result.filter(update => Number.isSafeInteger(update?.update_id) && update.update_id >= 0 && update.update_id < Number.MAX_SAFE_INTEGER)
        .sort((a, b) => a.update_id - b.update_id);
      const messages = updates.flatMap(update => {
        const message = update.message;
        if (message?.chat?.type !== 'private' || message.from?.is_bot || message.sender_chat
          || !Number.isSafeInteger(message.chat.id) || message.chat.id !== message.from?.id || typeof message.text !== 'string'
          || !Number.isSafeInteger(message.message_id) || message.message_id <= 0) return [];
        return [{ ownerId: String(message.from.id), id: 'message:' + message.message_id, updateId: String(update.update_id), text: message.text }];
      });
      return { messages, cursor: updates.length ? updates.at(-1).update_id + 1 : cursor };
    },
    async send(ownerId, text, _replyTo, delivery = false) {
      const saved = await request('sendMessage', { chat_id: ownerId, text, link_preview_options: { is_disabled: true } }, { delivery });
      if (!Number.isSafeInteger(saved?.message_id) || saved.message_id <= 0 || String(saved?.chat?.id) !== ownerId) {
        throw new Error('Telegram did not return a message receipt for the private owner.');
      }
    }
  };
}

const WHATSAPP = 'https://api.whatsapp.com/agent/v1';

export function createWhatsAppClient({ credential, fetchImpl = fetch }) {
  const headers = { authorization: 'Bearer ' + credential, accept: 'application/json' };
  return {
    async poll(cursor, signal) {
      const url = new URL(WHATSAPP + '/updates');
      url.search = new URLSearchParams({ limit: '50', timeout: '20', ...(cursor != null ? { offset: cursor } : {}) });
      const response = await fetchImpl(url, { headers, signal: timeout(35000, signal), redirect: 'error' });
      const { parsed, raw } = await parseResponse(response);
      const exact = raw.match(/"next_offset"\s*:\s*(-?\d+)/)?.[1] ?? parsed?.next_offset;
      const messages = [];
      for (const entry of Array.isArray(parsed?.entry) ? parsed.entry : []) {
        for (const change of Array.isArray(entry?.changes) ? entry.changes : []) {
          const batch = change?.value?.messages;
          for (const message of Array.isArray(batch) ? batch : []) {
            if (message?.type !== 'text' || message.group_id || message.group || message.chat?.type === 'group'
              || !safeWhatsAppId(message.from) || typeof message.text?.body !== 'string' || typeof message.id !== 'string') continue;
            messages.push({ ownerId: message.from, id: message.id, text: message.text.body });
          }
        }
      }
      return { messages, cursor: /^-?\d{1,24}$/.test(String(exact)) ? String(exact) : cursor };
    },
    async send(ownerId, text, replyTo, delivery = false) {
      const response = await channelFetch(fetchImpl, WHATSAPP + '/messages', {
        method: 'POST', headers: { ...headers, 'content-type': 'application/json' },
        body: JSON.stringify({
          messaging_product: 'whatsapp', to: ownerId, type: 'text', text: { body: text },
          ...(replyTo ? { context: { message_id: replyTo } } : {})
        }),
        signal: timeout(20000), redirect: 'error'
      }, delivery);
      const { parsed } = await parseResponse(response, { delivery });
      if (typeof parsed?.messages?.[0]?.id !== 'string' || !parsed.messages[0].id) {
        throw new Error('WhatsApp did not return a message receipt.');
      }
    }
  };
}

export function configuredChannels() {
  const clients = {};
  for (const [channel, factory] of Object.entries({ telegram: createTelegramClient, whatsapp: createWhatsAppClient })) {
    const credential = getSecret(channel + '-credential');
    const owner = getSecret(channel + '-owner');
    if (credential && isOwner[channel](owner)) clients[channel] = { owner, client: factory({ credential }) };
  }
  return clients;
}

function transport(state, key) {
  return state.channels[key] ??= { cursor: null, claims: {} };
}

function replyChunks(text) {
  const points = [...text];
  const messages = [];
  for (let i = 0; i < points.length; i += 1800) messages.push(points.slice(i, i + 1800).join(''));
  return messages;
}

export async function pollOnce({ store, agent, channel, owner, client, signal, clock = () => new Date() }) {
  if (!isOwner[channel]?.(owner)) throw new Error('Invalid configured channel owner.');
  const identity = channel + ':' + owner;
  const transportState = (await store.read()).channels[identity];
  const cursor = channel === 'telegram' && !(clock() - Date.parse(transportState?.cursorAt) < telegramCursorMaxAge)
    ? null : transportState?.cursor ?? null;
  const batch = await client.poll(cursor, signal);
  for (const message of batch.messages) {
    if (message.ownerId !== owner || typeof message.text !== 'string' || !message.text.trim()
      || typeof message.id !== 'string' || !message.id || message.id.length > 256) continue;
    const key = digest(message.id);
    const at = clock().toISOString();
    const claimed = await store.change(state => {
      const current = transport(state, identity);
      if (Object.hasOwn(current.claims, key)) return false;
      // Existing stores used Telegram's update ID instead of its private message ID.
      if (channel === 'telegram' && message.updateId) {
        const legacy = current.claims[digest(message.updateId)];
        if (Date.parse(at) - Date.parse(legacy?.at) < telegramCursorMaxAge) return false;
      }
      current.claims[key] = { at, status: 'started' };
      return true;
    });
    if (!claimed) continue;
    let outcome = 'processed';
    try {
      const reply = await agent.reply(message.text, { channel, ownerId: owner });
      for (const [index, chunk] of replyChunks(reply).entries()) await client.send(owner, chunk, index === 0 ? message.id : undefined);
    } catch {
      outcome = 'unverified';
    }
    await store.change(state => { transport(state, identity).claims[key].status = outcome; });
  }
  if (batch.cursor != null && batch.cursor !== cursor) {
    await store.change(state => {
      const current = transport(state, identity);
      current.cursor = batch.cursor;
      current.cursorAt = clock().toISOString();
    });
  }
}

export async function pollChannel(options) {
  while (!options.signal.aborted) {
    try {
      await pollOnce(options);
      await delay(1200, null, { signal: options.signal });
    } catch {
      if (options.signal.aborted) break;
      console.error('The private ' + options.channel + ' connection failed. Retrying.');
      await delay(5000, null, { signal: options.signal }).catch(() => {});
    }
  }
}
