import path from 'node:path';
import { inspectJsonBackup, readJson, updateJson } from './storage.mjs';

const CHANNELS = new Set(['telegram', 'whatsapp']);
const MAX_TRACKED_MESSAGES = 500;
const MAX_TRACKED_REQUESTS = 500;
const AUTO_IDENTITY_WINDOW_MS = 60_000;

export function defaultTransportState() {
  return {
    version: 1,
    channels: {
      telegram: { cursor: null, messages: {} },
      whatsapp: { cursor: null, messages: {} }
    },
    logical_requests: {}
  };
}

export function transportStateFile(memoryDir) {
  return path.join(memoryDir, 'transport', 'state.json');
}

function requireChannel(channel) {
  if (!CHANNELS.has(channel)) throw new Error(`Unsupported channel: ${channel}`);
  return channel;
}

function normalizeState(value) {
  const object = item => item && typeof item === 'object' && !Array.isArray(item);
  const validText = item => typeof item === 'string' && item.length > 0 && item.length <= 256 && !/\p{C}/u.test(item);
  const statuses = new Set(['pending', 'processed', 'failed_reply_sent', 'delivery_failed']);
  if (!object(value) || value.version !== 1 || !object(value.channels) || !object(value.logical_requests)) throw new Error('Invalid transport state; explicit recovery is required.');
  for (const channel of CHANNELS) {
    const source = value.channels[channel];
    if (!object(source) || !(source.cursor === null || validText(source.cursor)) || !object(source.messages) || Object.keys(source.messages).length > MAX_TRACKED_MESSAGES) throw new Error('Invalid transport state; explicit recovery is required.');
    for (const [id, record] of Object.entries(source.messages)) {
      if (!validText(id) || !object(record) || !statuses.has(record.status) || !validText(record.sender_id) || !validText(record.conversation_id) || !(record.idempotency_key === null || validText(record.idempotency_key)) || !validText(record.updated_at) || !Number.isFinite(Date.parse(record.updated_at))) throw new Error('Invalid transport state; explicit recovery is required.');
    }
  }
  if (Object.keys(value.logical_requests).length > MAX_TRACKED_REQUESTS) throw new Error('Invalid transport state; explicit recovery is required.');
  for (const [key, record] of Object.entries(value.logical_requests)) {
    if (!validText(key) || !object(record) || !CHANNELS.has(record.channel) || !validText(record.message_id) || !statuses.has(record.status) || !validText(record.updated_at) || !Number.isFinite(Date.parse(record.updated_at))) throw new Error('Invalid transport state; explicit recovery is required.');
  }
  return structuredClone(value);
}

function prune(object, limit) {
  const entries = Object.entries(object);
  if (entries.length <= limit) return object;
  entries.sort((left, right) => String(right[1]?.updated_at || '').localeCompare(String(left[1]?.updated_at || '')));
  return Object.fromEntries(entries.slice(0, limit));
}

export function readTransportState(file) {
  return readJson(file, defaultTransportState()).then(normalizeState);
}

function recoveryPreview({ primary, backup, primaryDigest, backupDigest }) {
  if (primary !== null) {
    try { normalizeState(JSON.parse(primary)); throw new Error('Primary transport state is valid; recovery is not needed.'); }
    catch (error) { if (error.message === 'Primary transport state is valid; recovery is not needed.') throw error; }
  }
  let state;
  try { state = normalizeState(JSON.parse(backup)); }
  catch (error) { throw new Error('Transport backup is invalid; recovery is unavailable.', { cause: error }); }
  return { version: 1, primary_sha256: primaryDigest, backup_sha256: backupDigest,
    telegram_messages: Object.keys(state.channels.telegram.messages).length,
    whatsapp_messages: Object.keys(state.channels.whatsapp.messages).length,
    logical_requests: Object.keys(state.logical_requests).length,
    warning: 'Backup may omit recent messages, requests, or cursors; reconcile uncertain actions and deliveries before resuming channels.' };
}

export function previewTransportRecovery(file) { return inspectJsonBackup(file, recoveryPreview); }
export async function restoreTransportRecovery(file, preview, { confirmed = false } = {}) {
  if (confirmed !== true) throw new Error('Transport recovery requires explicit confirmation.');
  if (!preview || typeof preview !== 'object' || Array.isArray(preview)) throw new Error('A reviewed transport recovery preview is required.');
  await inspectJsonBackup(file, recoveryPreview, preview);
  return { status: 'restored', preserved_primary: preview.primary_sha256 === null ? null : `${file}.damaged.${preview.primary_sha256}`, warning: preview.warning };
}

export async function claimTransportMessage(file, envelope, now = () => new Date()) {
  requireChannel(envelope.channel);
  let claimed = false;
  let reason = 'replay';
  await updateJson(file, defaultTransportState(), current => {
    const state = normalizeState(current);
    const channelState = state.channels[envelope.channel];
    if (Object.hasOwn(channelState.messages, envelope.messageId)) return state;
    if (envelope.idempotencyKey && Object.hasOwn(state.logical_requests, envelope.idempotencyKey)) {
      const previous = state.logical_requests[envelope.idempotencyKey];
      const autoIdentity = envelope.idempotencyKey.startsWith('auto-identity:');
      const elapsed = now().getTime() - Date.parse(previous.updated_at);
      const recentOtherChannel = previous.channel !== envelope.channel
        && elapsed >= 0 && elapsed < AUTO_IDENTITY_WINDOW_MS;
      if (!autoIdentity || previous.status !== 'processed' || recentOtherChannel) {
        reason = 'duplicate_logical_request';
        return state;
      }
    }

    const timestamp = now().toISOString();
    Object.defineProperty(channelState.messages, envelope.messageId, { enumerable: true, configurable: true, writable: true, value: {
      status: 'pending',
      sender_id: envelope.senderId,
      conversation_id: envelope.conversationId,
      idempotency_key: envelope.idempotencyKey || null,
      updated_at: timestamp
    } });
    channelState.messages = prune(channelState.messages, MAX_TRACKED_MESSAGES);
    if (envelope.idempotencyKey) {
      Object.defineProperty(state.logical_requests, envelope.idempotencyKey, { enumerable: true, configurable: true, writable: true, value: {
        channel: envelope.channel,
        message_id: envelope.messageId,
        status: 'pending',
        updated_at: timestamp
      } });
      state.logical_requests = prune(state.logical_requests, MAX_TRACKED_REQUESTS);
    }
    claimed = true;
    reason = 'claimed';
    return state;
  });
  return { claimed, reason };
}

export async function finishTransportMessage(file, envelope, status, now = () => new Date()) {
  const allowed = new Set(['processed', 'failed_reply_sent', 'delivery_failed']);
  if (!allowed.has(status)) throw new Error(`Unsupported transport completion status: ${status}`);
  requireChannel(envelope.channel);
  return updateJson(file, defaultTransportState(), current => {
    const state = normalizeState(current);
    const record = state.channels[envelope.channel].messages[envelope.messageId];
    if (!record) throw new Error('Cannot finish an unclaimed transport message.');
    const timestamp = now().toISOString();
    record.status = status;
    record.updated_at = timestamp;
    if (record.idempotency_key && state.logical_requests[record.idempotency_key]) {
      state.logical_requests[record.idempotency_key].status = status;
      state.logical_requests[record.idempotency_key].updated_at = timestamp;
    }
    return state;
  });
}

export async function setTransportCursor(file, channel, cursor) {
  requireChannel(channel);
  if (cursor == null || (typeof cursor !== 'string' && typeof cursor !== 'number')) {
    throw new TypeError('Transport cursor must be text or a number.');
  }
  const normalized = String(cursor);
  if (!normalized || normalized.length > 256 || /\p{C}/u.test(normalized)) {
    throw new Error('Transport cursor is invalid.');
  }
  return updateJson(file, defaultTransportState(), current => {
    const state = normalizeState(current);
    state.channels[channel].cursor = normalized;
    return state;
  });
}

export async function getTransportCursor(file, channel) {
  requireChannel(channel);
  return (await readTransportState(file)).channels[channel].cursor;
}
