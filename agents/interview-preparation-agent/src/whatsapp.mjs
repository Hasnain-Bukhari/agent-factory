#!/usr/bin/env node
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createInterviewPreparationAgent } from './agent.mjs';
import { createChannelBoundary } from './channel.mjs';
import {
  getSecret,
  promptSecret,
  saveNonSecretSetting,
  startChannel,
  stopChannel
} from './channel-runtime.mjs';
import { createCodexProvider, requireCodexLogin } from './model.mjs';
import { getTransportCursor, setTransportCursor, transportStateFile } from './transport.mjs';

const DEFAULT_API_BASE = 'https://api.whatsapp.com/agent/v1';
const here = fileURLToPath(import.meta.url);
const agentDir = path.dirname(path.dirname(here));
const defaultMemoryDir = path.join(agentDir, 'memory');

function validateApiKey(value) {
  const key = String(value || '').trim();
  if (key.length < 20 || key.length > 4096 || /\s|\p{C}/u.test(key)) throw new Error('WhatsApp Personal Agent API key is invalid.');
  return key;
}

function validateCreatorId(value) {
  const creator = String(value || '').trim();
  if (!/^user:[A-Za-z0-9._-]+$/.test(creator)) throw new Error('WhatsApp creator ID must use the user:identifier format.');
  return creator;
}

function validateApiBase(value) {
  const url = new URL(value || DEFAULT_API_BASE);
  if (url.protocol !== 'https:') throw new Error('WhatsApp API base must use HTTPS.');
  return url.toString().replace(/\/$/, '');
}

function responseError(status) {
  if (status === 401 || status === 403) return new Error('WhatsApp Personal Agent authentication failed.');
  if (status === 409) return new Error('WhatsApp Personal Agent polling conflict.');
  if (status === 429) return new Error('WhatsApp Personal Agent rate limit reached.');
  return new Error(`WhatsApp Personal Agent request failed (${status}).`);
}

async function parseResponse(response) {
  if (response.status === 204) return null;
  const text = await response.text();
  let body = {};
  try { body = text ? JSON.parse(text) : {}; } catch {}
  if (!response.ok) throw responseError(response.status);
  const exactOffset = text.match(/"next_offset"\s*:\s*(-?\d+)/);
  if (exactOffset) body.next_offset = exactOffset[1];
  return body;
}

export function normalizeWhatsAppBatch(raw) {
  const messages = [];
  for (const entry of Array.isArray(raw?.entry) ? raw.entry : []) {
    for (const change of Array.isArray(entry?.changes) ? entry.changes : []) {
      for (const message of Array.isArray(change?.value?.messages) ? change.value.messages : []) {
        if (message?.type !== 'text' || typeof message?.id !== 'string' || typeof message?.from !== 'string' || typeof message?.text?.body !== 'string') continue;
        messages.push({
          channel: 'whatsapp',
          messageId: message.id,
          senderId: message.from,
          conversationId: message.from,
          conversationType: 'private',
          text: message.text.body
        });
      }
    }
  }
  const nextOffset = typeof raw?.next_offset === 'string'
    ? raw.next_offset
    : Number.isFinite(raw?.next_offset) ? String(Math.trunc(raw.next_offset)) : null;
  return { messages, nextOffset };
}

export function createWhatsAppClient({
  apiKey,
  apiBase = process.env.INTERVIEW_PREPARATION_WHATSAPP_API_BASE || DEFAULT_API_BASE,
  fetchImpl = globalThis.fetch
}) {
  const validKey = validateApiKey(apiKey);
  const base = validateApiBase(apiBase);
  const headers = { authorization: `Bearer ${validKey}`, accept: 'application/json' };
  return {
    async getUpdates({ offset, timeout = 25 } = {}) {
      const url = new URL(`${base}/updates`);
      if (offset != null) url.searchParams.set('offset', String(offset));
      url.searchParams.set('limit', '50');
      url.searchParams.set('timeout', String(Math.max(0, Math.min(25, timeout))));
      const response = await fetchImpl(url, { headers, signal: AbortSignal.timeout(45_000) });
      const raw = await parseResponse(response);
      return raw ? normalizeWhatsAppBatch(raw) : { messages: [], nextOffset: offset == null ? null : String(offset) };
    },
    async sendText({ conversationId, replyTo, text }) {
      const creator = validateCreatorId(conversationId);
      const chunks = String(text).match(/[\s\S]{1,4000}/g) || [''];
      for (const [index, chunk] of chunks.entries()) {
        const body = {
          messaging_product: 'whatsapp',
          to: creator,
          type: 'text',
          text: { body: chunk },
          ...(index === 0 && replyTo ? { context: { message_id: replyTo } } : {})
        };
        const response = await fetchImpl(`${base}/messages`, {
          method: 'POST',
          headers: { ...headers, 'content-type': 'application/json' },
          body: JSON.stringify(body),
          signal: AbortSignal.timeout(40_000)
        });
        await parseResponse(response);
      }
    }
  };
}

export async function pollWhatsAppOnce({ client, creatorId, memoryDir, agent }) {
  const creator = validateCreatorId(creatorId);
  const stateFile = transportStateFile(memoryDir);
  const cursor = await getTransportCursor(stateFile, 'whatsapp');
  const batch = await client.getUpdates({ offset: cursor, timeout: 0 });
  const handler = createChannelBoundary({
    channel: 'whatsapp',
    ownerId: creator,
    memoryDir,
    agent,
    sendReply: reply => client.sendText(reply)
  });
  for (const message of batch.messages) await handler(message);
  if (batch.nextOffset != null) await setTransportCursor(stateFile, 'whatsapp', batch.nextOffset);
  return batch.nextOffset;
}

function runtimeSetup() {
  let apiKey;
  let creatorId;
  try { apiKey = validateApiKey(getSecret('whatsapp-personal-agent-api-key')); }
  catch { throw new Error('WhatsApp Personal Agent API key is missing. Run npm run whatsapp:setup -- --creator-id user:YOUR_ID.'); }
  try { creatorId = validateCreatorId(getSecret('whatsapp-creator-id')); }
  catch { throw new Error('WhatsApp creator ID is missing. Run npm run whatsapp:setup -- --creator-id user:YOUR_ID.'); }
  requireCodexLogin();
  return { apiKey, creatorId };
}

export async function runWhatsApp({
  apiKey,
  creatorId,
  memoryDir = path.resolve(process.env.INTERVIEW_PREPARATION_MEMORY_DIR || defaultMemoryDir),
  fetchImpl = globalThis.fetch
} = {}) {
  const client = createWhatsAppClient({ apiKey, fetchImpl });
  const agent = await createInterviewPreparationAgent({
    agentDir,
    memoryDir,
    chatOnly: true,
    provider: createCodexProvider({ agentDir })
  });
  let stopping = false;
  process.once('SIGINT', () => { stopping = true; });
  process.once('SIGTERM', () => { stopping = true; });
  while (!stopping) {
    try {
      const cursor = await getTransportCursor(transportStateFile(memoryDir), 'whatsapp');
      const batch = await client.getUpdates({ offset: cursor, timeout: 25 });
      const handler = createChannelBoundary({
        channel: 'whatsapp', ownerId: validateCreatorId(creatorId), memoryDir, agent, sendReply: reply => client.sendText(reply)
      });
      for (const message of batch.messages) await handler(message);
      if (batch.nextOffset != null) await setTransportCursor(transportStateFile(memoryDir), 'whatsapp', batch.nextOffset);
    } catch (error) {
      if (stopping) break;
      process.stderr.write(`${JSON.stringify({ whatsapp_error: error.message })}\n`);
      await new Promise(resolve => setTimeout(resolve, 3_000));
    }
  }
}

async function lifecycle() {
  const action = process.argv[2];
  const memoryDir = path.resolve(process.env.INTERVIEW_PREPARATION_MEMORY_DIR || defaultMemoryDir);
  if (action === 'setup') {
    const index = process.argv.indexOf('--creator-id');
    const creatorId = validateCreatorId(index >= 0 ? process.argv[index + 1] : '');
    requireCodexLogin();
    if (process.argv.includes('--replace-key')) {
      process.stdout.write('WhatsApp Personal Agent API key (input is hidden):\n');
      promptSecret('whatsapp-personal-agent-api-key');
    } else {
      try { validateApiKey(getSecret('whatsapp-personal-agent-api-key')); }
      catch {
        process.stdout.write('WhatsApp Personal Agent API key (input is hidden):\n');
        promptSecret('whatsapp-personal-agent-api-key');
      }
    }
    saveNonSecretSetting('whatsapp-creator-id', creatorId);
    return process.stdout.write('WhatsApp Personal Agent settings saved in macOS Keychain.\n');
  }
  if (action === 'run') return runWhatsApp(runtimeSetup());
  if (action === 'start') return process.stdout.write(`${await startChannel({ name: 'whatsapp', entry: here, memoryDir, requireSetup: runtimeSetup })}\n`);
  if (action === 'stop') return process.stdout.write(`${await stopChannel({ name: 'whatsapp', memoryDir })}\n`);
  process.stdout.write('Use: setup --creator-id user:ID | start | stop | run\n');
}

if (process.argv[1] && path.resolve(process.argv[1]) === here) {
  lifecycle().catch(error => {
    process.stderr.write(`${error.message}\n`);
    process.exitCode = 1;
  });
}
