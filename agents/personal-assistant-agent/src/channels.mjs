import { execFileSync } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { digest } from './agent.mjs';
import { RejectedDelivery } from './scheduler.mjs';

const service = 'agent-factory.personal-assistant-agent';
const timeout = (ms, signal) => signal ? AbortSignal.any([signal, AbortSignal.timeout(ms)]) : AbortSignal.timeout(ms);
const safeTelegramId = value => /^[1-9]\d{0,19}$/.test(String(value));
const safeWhatsAppId = value => typeof value === 'string' && /^user:[a-zA-Z0-9._-]{1,150}$/.test(value);
const isOwner = { telegram: safeTelegramId, whatsapp: safeWhatsAppId };
export const channelLinkCode = /^Link PA [a-f0-9]{32}$/;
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

export function saveSetting(account, value, { replace = true } = {}) {
  // This path accepts account identifiers and base64url-encoded OAuth data.
  // Send it through stdin, never as an argument visible in process listings.
  if (!/^[a-zA-Z0-9:._-]+$/.test(value)) throw new Error('Invalid Keychain setting.');
  try {
    execFileSync('/usr/bin/security', ['-i'], {
      input: 'add-generic-password' + (replace ? ' -U' : '') + ' -s ' + service + ' -a ' + account + ' -w ' + value + '\n',
      stdio: ['pipe', 'ignore', 'ignore'], timeout: 15000
    });
    if (getSecret(account) !== value) throw new Error();
  } catch {
    throw new Error('The assistant could not verify the macOS Keychain entry.');
  }
}

export function calendarCredentials() {
  const value = getSecret('google-calendar-oauth');
  return value && JSON.parse(Buffer.from(value, 'base64url').toString('utf8'));
}

export function saveCalendarCredentials(credentials) {
  saveSetting('google-calendar-oauth', Buffer.from(JSON.stringify(credentials)).toString('base64url'));
}

export function outlookCalendarCredentials() {
  const value = getSecret('outlook-calendar-oauth');
  return value && JSON.parse(Buffer.from(value, 'base64url').toString('utf8'));
}

export function saveOutlookCalendarCredentials(credentials) {
  saveSetting('outlook-calendar-oauth', Buffer.from(JSON.stringify(credentials)).toString('base64url'));
}

export function outlookTestCredentials() {
  const value = getSecret('outlook-calendar-test-oauth');
  return value && JSON.parse(Buffer.from(value, 'base64url').toString('utf8'));
}

export function saveOutlookTestCredentials(credentials) {
  saveSetting('outlook-calendar-test-oauth', Buffer.from(JSON.stringify(credentials)).toString('base64url'));
}

function settingExists(account) {
  try {
    execFileSync('/usr/bin/security', ['find-generic-password', '-s', service, '-a', account], { stdio: 'ignore', timeout: 10_000 });
    return true;
  } catch (error) {
    if (error.status === 44) return false; // macOS errSecItemNotFound (-25300).
    throw new Error('This assistant’s macOS Keychain settings could not be checked.');
  }
}

export function channelLinkState(channel) {
  if (settingExists(channel + '-binding')) return 'linked';
  const hasOwner = settingExists(channel + '-owner');
  const hasCredential = settingExists(channel + '-credential');
  if (!hasOwner && !hasCredential) return 'missing';
  return hasOwner && hasCredential && isOwner[channel](getSecret(channel + '-owner')) ? 'linked' : 'incomplete';
}

export function whatsappLinkAvailable() {
  try { return channelLinkState('whatsapp') === 'linked'; }
  catch { return false; }
}

export function saveChannelBinding(channel, { owner, credential }) {
  if (!isOwner[channel](owner) || !credential) throw new Error('Invalid private channel link.');
  saveSetting(channel + '-binding', Buffer.from(JSON.stringify({ owner, credential })).toString('base64url'), { replace: false });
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

export function createTelegramClient({ credential, fetchImpl = fetch, enrollment = false }) {
  const request = async (method, body, { signal, delivery = false } = {}) => {
    const url = 'https://api.telegram.org/bot' + credential + '/' + method;
    let response;
    try {
      response = await channelFetch(fetchImpl, url, {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
        signal: timeout(35000, signal), redirect: 'error'
      }, delivery);
    } catch (error) {
      if (enrollment) throw new Error('Telegram could not be reached. Check your connection and try again.');
      throw error;
    }
    if (enrollment && response.status === 409) throw new Error('This Telegram bot already has a poller or webhook. Pair a dedicated bot.');
    if (enrollment && [401, 404].includes(response.status)) throw new Error('Telegram did not accept this bot token.');
    return (await parseResponse(response, { delivery, telegram: true })).parsed.result;
  };
  return {
    async checkEnrollment(signal) {
      const webhook = await request('getWebhookInfo', {}, { signal });
      if (typeof webhook?.url !== 'string') throw new Error('Telegram did not verify this bot’s webhook status.');
      if (webhook.url) throw new Error('This Telegram bot already has a webhook. Pair a dedicated bot.');
    },
    async poll(cursor, signal) {
      // A short poll without an offset leaves the queue and any long poll in place.
      const query = enrollment ? { timeout: 0 }
        : { ...(cursor != null ? { offset: cursor } : {}), timeout: 20, allowed_updates: ['message', 'callback_query'] };
      const result = await request('getUpdates', query, { signal });
      if (!Array.isArray(result)) throw new Error('Invalid Telegram poll result.');
      const updates = result.filter(update => Number.isSafeInteger(update?.update_id) && update.update_id >= 0 && update.update_id < Number.MAX_SAFE_INTEGER)
        .sort((a, b) => a.update_id - b.update_id);
      const messages = updates.flatMap(update => {
        const callback = update.callback_query;
        if (!enrollment && callback?.message?.chat?.type === 'private' && callback.from?.is_bot === false
          && safeTelegramId(callback.from.id) && callback.from.id === callback.message.chat.id
          && typeof callback.id === 'string' && callback.id.length > 0 && callback.id.length <= 240
          && typeof callback.data === 'string'
          && /^(?:view:list|undo:undo)-[a-f0-9]{16}$/.test(callback.data)) {
          return [{ ownerId: String(callback.from.id), id: 'callback:' + callback.id, callbackId: callback.id, button: callback.data }];
        }
        const message = update.message;
        if (message?.chat?.type !== 'private' || message.from?.is_bot || message.sender_chat
          || !Number.isSafeInteger(message.chat.id) || message.chat.id !== message.from?.id || typeof message.text !== 'string'
          || !Number.isSafeInteger(message.message_id) || message.message_id <= 0) return [];
        if (enrollment && (!safeTelegramId(message.from.id) || message.from.is_bot !== false || !Number.isSafeInteger(message.date)
          || message.forward_origin || message.forward_date || message.forward_from || message.forward_from_chat || message.forward_sender_name
          || message.is_automatic_forward || message.via_bot || message.business_connection_id || message.guest_query_id)) return [];
        if (!enrollment && channelLinkCode.test(message.text)) return [];
        return [{ ownerId: String(message.from.id), id: 'message:' + message.message_id,
          updateId: String(update.update_id), text: message.text, ...(enrollment ? { timestamp: message.date } : {}) }];
      });
      return { messages, cursor: updates.length ? updates.at(-1).update_id + 1 : cursor };
    },
    async acknowledgeButton(callbackId) {
      await request('answerCallbackQuery', { callback_query_id: callbackId });
    },
    async send(ownerId, text, _replyTo, delivery = false, buttons = []) {
      const saved = await request('sendMessage', { chat_id: ownerId, text, link_preview_options: { is_disabled: true },
        ...(buttons.length ? { reply_markup: { inline_keyboard: [buttons] } } : {}) }, { delivery });
      if (!Number.isSafeInteger(saved?.message_id) || saved.message_id <= 0 || String(saved?.chat?.id) !== ownerId) {
        throw new Error('Telegram did not return a message receipt for the private owner.');
      }
    }
  };
}

const WHATSAPP = 'https://api.whatsapp.com/agent/v1';

export function createWhatsAppClient({ credential, fetchImpl = fetch, enrollment = false }) {
  const headers = { authorization: 'Bearer ' + credential, accept: 'application/json' };
  return {
    async poll(cursor, signal) {
      const url = new URL(WHATSAPP + '/updates');
      url.search = new URLSearchParams({ limit: '50', timeout: '20', ...(cursor != null ? { offset: cursor } : {}) });
      let response;
      try { response = await fetchImpl(url, { headers, signal: timeout(35000, signal), redirect: 'error' }); }
      catch { throw new Error('WhatsApp polling failed. Check your connection and try again.'); }
      if (enrollment && [400, 401, 403].includes(response.status)) throw new Error('WhatsApp did not accept this Personal Agent API key.');
      if (enrollment && response.status === 409) throw new Error('Another process is already using this WhatsApp Personal Agent API key.');
      const { parsed, raw } = await parseResponse(response);
      const exact = raw.match(/"next_offset"\s*:\s*(-?\d+)/)?.[1] ?? parsed?.next_offset;
      const messages = [];
      if (enrollment && response.status !== 204 && (parsed?.object !== 'whatsapp_agent_platform' || !Array.isArray(parsed.entry)
        || parsed.entry.length !== 1 || !/^\d+$/.test(parsed.entry[0]?.id ?? '') || !Array.isArray(parsed.entry[0]?.changes)
        || parsed.entry[0].changes.length !== 1)) {
        throw new Error('WhatsApp did not return a verified Personal Agent update.');
      }
      for (const entry of Array.isArray(parsed?.entry) ? parsed.entry : []) {
        for (const change of Array.isArray(entry?.changes) ? entry.changes : []) {
          if (enrollment && (change?.field !== 'messages' || change.value?.messaging_product !== 'whatsapp')) {
            throw new Error('WhatsApp did not return a verified Personal Agent update.');
          }
          const batch = change?.value?.messages;
          for (const message of Array.isArray(batch) ? batch : []) {
            if (message?.type !== 'text' || message.group_id || message.group || message.chat?.type === 'group'
              || !safeWhatsAppId(message.from) || typeof message.text?.body !== 'string' || typeof message.id !== 'string') continue;
            if (enrollment ? !/^\d+$/.test(message.timestamp ?? '') || !message.id || message.id.length > 256
              : channelLinkCode.test(message.text.body)) continue;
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
    try {
      const account = channel + '-binding';
      let binding;
      if (settingExists(account)) {
        const saved = getSecret(account);
        if (saved) binding = JSON.parse(Buffer.from(saved, 'base64url').toString('utf8'));
      } else {
        binding = { owner: getSecret(channel + '-owner'), credential: getSecret(channel + '-credential') };
      }
      if (isOwner[channel](binding?.owner) && typeof binding.credential === 'string' && binding.credential) {
        clients[channel] = { owner: binding.owner, client: factory({ credential: binding.credential }) };
      }
    } catch {
      // Leave the other channel usable if this channel's settings cannot be read.
    }
  }
  return clients;
}

function transport(state, key) {
  return state.channels[key] ??= { cursor: null, claims: {} };
}

function replyChunks(text) {
  const points = [...text];
  const messages = [];
  let start = 0;
  while (start < points.length) {
    const end = Math.min(start + 1800, points.length);
    const lines = points.slice(start, end);
    const breakAfter = end === points.length ? -1 : lines.lastIndexOf('\n');
    const length = breakAfter > 0 ? breakAfter + 1 : lines.length;
    messages.push(lines.slice(0, length).join('').trimEnd());
    start += length;
  }
  return messages;
}

const privateReply = reply => reply.replace(/ \[(?:(?:task|note|rem|adm|trip|leg|list|item|evt|section)-[a-f0-9]{16}|(?:event|series):[^\]\r\n]{1,1100})\]/gu, '');

export async function pollOnce({ store, agent, channel, owner, client, signal, clock = () => new Date() }) {
  if (!isOwner[channel]?.(owner)) throw new Error('Invalid configured channel owner.');
  const identity = channel + ':' + owner;
  const transportState = (await store.read()).channels[identity];
  const cursor = channel === 'telegram' && !(clock() - Date.parse(transportState?.cursorAt) < telegramCursorMaxAge)
    ? null : transportState?.cursor ?? null;
  const batch = await client.poll(cursor, signal);
  for (const message of batch.messages) {
    if (signal?.aborted) return;
    const button = channel === 'telegram' && typeof message.button === 'string' && typeof message.callbackId === 'string';
    if (message.ownerId !== owner || (!button && (typeof message.text !== 'string' || !message.text.trim()))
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
      const origin = { channel, ownerId: owner };
      let buttons = [];
      const publish = result => {
        if (channel !== 'telegram') return;
        if (result.list) buttons.push({ text: 'View checklist', callback_data: 'view:' + result.list });
        if (result.undo) buttons.push({ text: 'Undo', callback_data: 'undo:' + result.undo });
        buttons = buttons.slice(-2);
      };
      if (button) await client.acknowledgeButton(message.callbackId).catch(() => {});
      const reply = button ? await agent.checklistButton(message.button, origin, publish) : await agent.reply(message.text, origin, publish);
      const chunks = replyChunks(privateReply(reply));
      for (const [index, chunk] of chunks.entries()) {
        await client.send(owner, chunk, !button && index === 0 ? message.id : undefined, false, index === chunks.length - 1 ? buttons : []);
      }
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
