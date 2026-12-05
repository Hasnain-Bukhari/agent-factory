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

const here = fileURLToPath(import.meta.url);
const agentDir = path.dirname(path.dirname(here));
const defaultMemoryDir = path.join(agentDir, 'memory');

function validateToken(token) {
  const value = String(token || '').trim();
  if (!/^\d+:[A-Za-z0-9_-]{20,}$/.test(value)) throw new Error('Telegram bot token is invalid.');
  return value;
}

function validateOwnerId(ownerId) {
  const value = String(ownerId || '').trim();
  if (!/^\d+$/.test(value)) throw new Error('Telegram owner ID must be numeric.');
  return value;
}

export function normalizeTelegramUpdate(update) {
  const message = update?.message;
  if (!Number.isSafeInteger(update?.update_id)) return null;
  if (message?.chat?.type !== 'private' || typeof message?.text !== 'string') return null;
  const senderId = String(message.from?.id || '');
  const conversationId = String(message.chat?.id || '');
  if (!senderId || !conversationId) return null;
  return {
    channel: 'telegram',
    messageId: String(update.update_id),
    senderId,
    conversationId,
    conversationType: 'private',
    text: message.text
  };
}

export function createTelegramClient({ token, fetchImpl = globalThis.fetch }) {
  const validToken = validateToken(token);
  const request = async (method, body) => {
    const response = await fetchImpl(`https://api.telegram.org/bot${validToken}/${method}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(40_000)
    });
    const result = await response.json();
    if (!response.ok || !result?.ok) throw new Error(`Telegram ${method} failed.`);
    return result.result;
  };
  return {
    getUpdates({ offset, timeout = 30 } = {}) {
      return request('getUpdates', {
        ...(offset == null ? {} : { offset: Number(offset) }),
        timeout,
        allowed_updates: ['message']
      });
    },
    async sendText({ conversationId, text }) {
      const chunks = String(text).match(/[\s\S]{1,4000}/g) || [''];
      for (const chunk of chunks) await request('sendMessage', { chat_id: conversationId, text: chunk });
    }
  };
}

export async function pollTelegramOnce({ client, ownerId, memoryDir, agent }) {
  const owner = validateOwnerId(ownerId);
  const stateFile = transportStateFile(memoryDir);
  const cursor = await getTransportCursor(stateFile, 'telegram');
  const updates = await client.getUpdates({ offset: cursor == null ? undefined : cursor, timeout: 0 });
  const handler = createChannelBoundary({
    channel: 'telegram',
    ownerId: owner,
    memoryDir,
    agent,
    sendReply: reply => client.sendText(reply)
  });
  let nextCursor = cursor;
  for (const update of Array.isArray(updates) ? updates : []) {
    if (!Number.isSafeInteger(update?.update_id)) continue;
    const envelope = normalizeTelegramUpdate(update);
    if (envelope) await handler(envelope);
    nextCursor = String(update.update_id + 1);
    await setTransportCursor(stateFile, 'telegram', nextCursor);
  }
  return nextCursor;
}

function runtimeSetup() {
  let token;
  let ownerId;
  try { token = validateToken(getSecret('telegram-bot-token')); }
  catch { throw new Error('Telegram bot token is missing. Run npm run telegram:setup -- --user-id YOUR_NUMERIC_ID.'); }
  try { ownerId = validateOwnerId(getSecret('telegram-owner-id')); }
  catch { throw new Error('Telegram owner ID is missing. Run npm run telegram:setup -- --user-id YOUR_NUMERIC_ID.'); }
  requireCodexLogin();
  return { token, ownerId };
}

export async function runTelegram({
  token,
  ownerId,
  memoryDir = path.resolve(process.env.INTERVIEW_PREPARATION_MEMORY_DIR || defaultMemoryDir),
  fetchImpl = globalThis.fetch
} = {}) {
  const client = createTelegramClient({ token, fetchImpl });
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
      const cursor = await getTransportCursor(transportStateFile(memoryDir), 'telegram');
      const updates = await client.getUpdates({ offset: cursor == null ? undefined : cursor, timeout: 30 });
      const handler = createChannelBoundary({
        channel: 'telegram', ownerId: validateOwnerId(ownerId), memoryDir, agent, sendReply: reply => client.sendText(reply)
      });
      for (const update of Array.isArray(updates) ? updates : []) {
        if (!Number.isSafeInteger(update?.update_id)) continue;
        const envelope = normalizeTelegramUpdate(update);
        if (envelope) await handler(envelope);
        await setTransportCursor(transportStateFile(memoryDir), 'telegram', String(update.update_id + 1));
      }
    } catch (error) {
      if (stopping) break;
      process.stderr.write(`${JSON.stringify({ telegram_error: error.message })}\n`);
      await new Promise(resolve => setTimeout(resolve, 2_000));
    }
  }
}

async function lifecycle() {
  const action = process.argv[2];
  const memoryDir = path.resolve(process.env.INTERVIEW_PREPARATION_MEMORY_DIR || defaultMemoryDir);
  if (action === 'setup') {
    const index = process.argv.indexOf('--user-id');
    const ownerId = validateOwnerId(index >= 0 ? process.argv[index + 1] : '');
    requireCodexLogin();
    if (process.argv.includes('--replace-token')) {
      process.stdout.write('Telegram bot token (input is hidden):\n');
      promptSecret('telegram-bot-token');
    } else {
      try { validateToken(getSecret('telegram-bot-token')); }
      catch {
        process.stdout.write('Telegram bot token (input is hidden):\n');
        promptSecret('telegram-bot-token');
      }
    }
    saveNonSecretSetting('telegram-owner-id', ownerId);
    return process.stdout.write('Telegram settings saved in macOS Keychain.\n');
  }
  if (action === 'run') return runTelegram(runtimeSetup());
  if (action === 'start') return process.stdout.write(`${await startChannel({ name: 'telegram', entry: here, memoryDir, requireSetup: runtimeSetup })}\n`);
  if (action === 'stop') return process.stdout.write(`${await stopChannel({ name: 'telegram', memoryDir })}\n`);
  process.stdout.write('Use: setup --user-id ID | start | stop | run\n');
}

if (process.argv[1] && path.resolve(process.argv[1]) === here) {
  lifecycle().catch(error => {
    process.stderr.write(`${error.message}\n`);
    process.exitCode = 1;
  });
}
