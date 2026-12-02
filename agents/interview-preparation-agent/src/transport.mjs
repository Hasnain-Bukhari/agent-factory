import path from 'node:path';
import { readJson, updateJson } from './storage.mjs';

const CHANNELS = new Set(['telegram', 'whatsapp']);
const MAX_TRACKED_MESSAGES = 500;
const MAX_TRACKED_REQUESTS = 500;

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
  const fallback = defaultTransportState();
  if (!value || typeof value !== 'object' || Array.isArray(value)) return fallback;
  for (const channel of CHANNELS) {
    const source = value.channels?.[channel];
    if (!source || typeof source !== 'object' || Array.isArray(source)) continue;
    fallback.channels[channel] = {
      cursor: source.cursor == null ? null : String(source.cursor),
      messages: source.messages && typeof source.messages === 'object' && !Array.isArray(source.messages)
        ? structuredClone(source.messages)
        : {}
    };
  }
  fallback.logical_requests = value.logical_requests
    && typeof value.logical_requests === 'object'
    && !Array.isArray(value.logical_requests)
    ? structuredClone(value.logical_requests)
    : {};
  return fallback;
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

export async function claimTransportMessage(file, envelope, now = () => new Date()) {
  requireChannel(envelope.channel);
  let claimed = false;
  let reason = 'replay';
  await updateJson(file, defaultTransportState(), current => {
    const state = normalizeState(current);
    const channelState = state.channels[envelope.channel];
    if (channelState.messages[envelope.messageId]) return state;
    if (envelope.idempotencyKey && state.logical_requests[envelope.idempotencyKey]) {
      reason = 'duplicate_logical_request';
      return state;
    }

    const timestamp = now().toISOString();
    channelState.messages[envelope.messageId] = {
      status: 'pending',
      sender_id: envelope.senderId,
      conversation_id: envelope.conversationId,
      idempotency_key: envelope.idempotencyKey || null,
      updated_at: timestamp
    };
    channelState.messages = prune(channelState.messages, MAX_TRACKED_MESSAGES);
    if (envelope.idempotencyKey) {
      state.logical_requests[envelope.idempotencyKey] = {
        channel: envelope.channel,
        message_id: envelope.messageId,
        status: 'pending',
        updated_at: timestamp
      };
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
