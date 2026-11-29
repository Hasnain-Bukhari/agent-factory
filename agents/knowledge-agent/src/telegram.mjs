#!/usr/bin/env node
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createKnowledgeAgent } from './agent.mjs';
import { createChannelHandler } from './channel.mjs';
import { getSecret, promptSecret, saveSecret, startChannel, stopChannel } from './channel-runtime.mjs';
import { createCodexProvider, requireCodexLogin } from './model.mjs';

const here = fileURLToPath(import.meta.url);
const agentDir = path.dirname(path.dirname(here));
const defaultMemoryDir = path.join(agentDir, 'memory');

function requireRuntimeSetup() {
  let token;
  let ownerId;
  try { token = getSecret('telegram-bot-token'); }
  catch { throw new Error('Telegram bot token is missing. Run: npm run telegram:setup -- --user-id YOUR_NUMERIC_USER_ID'); }
  try { ownerId = getSecret('telegram-user-id'); }
  catch { throw new Error('Telegram user ID is missing. Run: npm run telegram:setup -- --user-id YOUR_NUMERIC_USER_ID'); }
  requireCodexLogin();
  return { token, ownerId };
}

function normalizeTelegramUpdate(update) {
  const message = update?.message;
  if (!Number.isSafeInteger(update?.update_id) || message?.chat?.type !== 'private' || typeof message.text !== 'string') return null;
  return { channel: 'telegram', id: String(update.update_id), senderId: String(message.from?.id || ''), conversationId: String(message.chat.id || ''), text: message.text };
}

export function createUpdateHandler({ ownerId, agent, sendMessage }) {
  const handle = createChannelHandler({ channel: 'telegram', authorizedSenderId: String(ownerId || ''), agent, sendMessage });
  return async update => {
    const message = normalizeTelegramUpdate(update);
    return message ? handle(message) : false;
  };
}

export async function runTelegram({ token, ownerId, memoryDir = path.resolve(process.env.KNOWLEDGE_AGENT_MEMORY_DIR || defaultMemoryDir), fetchImpl = globalThis.fetch } = {}) {
  if (!token) throw new Error('Telegram bot token is required.');
  if (!/^\d+$/.test(String(ownerId || ''))) throw new Error('Telegram owner ID is required.');
  requireCodexLogin();
  const request = async (method, body) => {
    const response = await fetchImpl(`https://api.telegram.org/bot${token}/${method}`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(40_000)
    });
    const result = await response.json();
    if (!response.ok || !result.ok) throw new Error(`Telegram ${method} failed.`);
    return result.result;
  };
  const sendMessage = async (chatId, text) => {
    const chunks = String(text).match(/[\s\S]{1,4000}/g) || [''];
    for (const chunk of chunks) await request('sendMessage', { chat_id: chatId, text: chunk });
  };
  const owner = String(ownerId);
  const agent = await createKnowledgeAgent({ agentDir, memoryDir, provider: createCodexProvider({ agentDir }), automationOptions: { deliveryChannel: 'telegram', deliveryOwnerId: owner } });
  const handle = createUpdateHandler({ ownerId: owner, agent, sendMessage });
  let offset = (await agent.getAutomationStatus()).telegram?.update_offset || 0;
  let stopping = false;
  process.once('SIGINT', () => { stopping = true; });
  process.once('SIGTERM', () => { stopping = true; });

  while (!stopping) {
    try {
      const pending = (await agent.getAutomationStatus()).telegram?.pending_update;
      if (pending) {
        await sendMessage(owner, `A previous Telegram request (update ${pending.update_id}) was interrupted before its result was confirmed. Its outcome is uncertain; retry the request if needed.`);
        await agent.finishChannelUpdate('telegram', pending.update_id, 'notified');
        offset = Math.max(offset, pending.update_id + 1);
      }
      try { await agent.runScheduledJobs({ deliver: sendMessage }); }
      catch (error) { process.stderr.write(`${JSON.stringify({ scheduled_delivery_error: error.message })}\n`); }
      const updates = await request('getUpdates', { offset, timeout: 30, allowed_updates: ['message'] });
      for (const update of updates) {
        if (!await agent.claimChannelUpdate('telegram', update)) {
          offset = Math.max(offset, update.update_id + 1);
          continue;
        }
        try {
          const handled = await handle(update);
          await agent.finishChannelUpdate('telegram', update.update_id, handled ? 'processed' : 'ignored');
          offset = Math.max(offset, update.update_id + 1);
        } catch (error) {
          await agent.finishChannelUpdate('telegram', update.update_id, 'delivery_failed');
          throw error;
        }
      }
    } catch (error) {
      if (stopping) break;
      process.stderr.write(`${JSON.stringify({ error: error.message })}\n`);
      await new Promise(resolve => setTimeout(resolve, 2_000));
    }
  }
}

async function lifecycle() {
  const action = process.argv[2];
  const memoryDir = path.resolve(process.env.KNOWLEDGE_AGENT_MEMORY_DIR || defaultMemoryDir);
  if (action === 'setup') {
    const index = process.argv.indexOf('--user-id');
    const userId = index >= 0 ? process.argv[index + 1] : null;
    if (!/^\d+$/.test(userId || '')) throw new Error('Setup requires --user-id followed by your numeric Telegram user ID.');
    requireCodexLogin();
    let hasToken = false;
    try { hasToken = Boolean(getSecret('telegram-bot-token')); } catch {}
    if (!hasToken || process.argv.includes('--replace-token')) {
      process.stdout.write('Telegram bot token (input is hidden):\n');
      promptSecret('telegram-bot-token');
    } else process.stdout.write('Using the Telegram bot token already saved in macOS Keychain.\n');
    saveSecret('telegram-user-id', userId);
    return process.stdout.write('Telegram credentials saved in macOS Keychain. Codex CLI login is ready.\n');
  }
  if (action === 'run') return runTelegram(requireRuntimeSetup());
  if (action === 'start') return process.stdout.write(`${await startChannel({ name: 'telegram', entry: here, memoryDir, requireSetup: requireRuntimeSetup })}\n`);
  if (action === 'stop') return process.stdout.write(`${await stopChannel({ name: 'telegram', memoryDir })}\n`);
  process.stdout.write('Use: setup --user-id ID | start | stop | run\n');
}

if (process.argv[1] && path.resolve(process.argv[1]) === here) lifecycle().catch(error => {
  process.stderr.write(`${error.message}\n`);
  process.exitCode = 1;
});
