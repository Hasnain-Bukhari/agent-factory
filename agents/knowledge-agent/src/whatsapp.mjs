#!/usr/bin/env node
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createKnowledgeAgent } from './agent.mjs';
import { createChannelHandler } from './channel.mjs';
import { getSecret, promptSecret, startChannel, stopChannel } from './channel-runtime.mjs';
import { createCodexProvider, requireCodexLogin } from './model.mjs';

const API_BASE = 'https://api.whatsapp.com/agent/v1';
const here = fileURLToPath(import.meta.url);
const agentDir = path.dirname(path.dirname(here));
const defaultMemoryDir = path.join(agentDir, 'memory');

function requireRuntimeSetup() {
  let apiKey;
  try { apiKey = getSecret('whatsapp-agent-api-key'); }
  catch { throw new Error('WhatsApp Agent API key is missing. Run: npm run whatsapp:setup'); }
  requireCodexLogin();
  return { apiKey };
}

function responseError(status, body) {
  const code = body?.error?.code;
  if (status === 401 || status === 403) return new Error('WhatsApp Agent authentication failed. Replace the API key with: npm run whatsapp:setup -- --replace-key');
  if (status === 409) return new Error('WhatsApp Agent polling conflict. Stop the other process using this API key.');
  if (status === 429) return new Error('WhatsApp Agent rate limit reached. The message will be retried.');
  return new Error(`WhatsApp Agent API request failed (${status}${code ? `, code ${code}` : ''}).`);
}

async function parseResponse(response) {
  if (response.status === 204) return null;
  const text = await response.text();
  let body = {};
  try { body = text ? JSON.parse(text) : {}; } catch {}
  if (!response.ok) throw responseError(response.status, body);
  const offset = text.match(/"next_offset"\s*:\s*(-?\d+)/);
  if (offset) body.next_offset = offset[1];
  return body;
}

export function normalizeWhatsAppUpdate(raw) {
  const messages = [];
  for (const entry of Array.isArray(raw?.entry) ? raw.entry : []) {
    for (const change of Array.isArray(entry?.changes) ? entry.changes : []) {
      for (const message of Array.isArray(change?.value?.messages) ? change.value.messages : []) {
        if (typeof message?.id !== 'string' || typeof message?.from !== 'string' || typeof message?.type !== 'string') continue;
        messages.push({ id: message.id, from: message.from, type: message.type, text: message.type === 'text' ? message.text?.body : undefined });
      }
    }
  }
  const nextOffset = typeof raw?.next_offset === 'string' ? raw.next_offset : Number.isFinite(raw?.next_offset) ? String(Math.trunc(raw.next_offset)) : undefined;
  return { messages, nextOffset };
}

export async function getWhatsAppUpdates(apiKey, { offset, timeout = 25, fetchImpl = globalThis.fetch } = {}) {
  const url = new URL(`${API_BASE}/updates`);
  if (offset != null) url.searchParams.set('offset', String(offset));
  url.searchParams.set('limit', '50');
  url.searchParams.set('timeout', String(Math.max(0, Math.min(25, timeout))));
  const response = await fetchImpl(url, { headers: { authorization: `Bearer ${apiKey}`, accept: 'application/json' }, signal: AbortSignal.timeout(45_000) });
  const raw = await parseResponse(response);
  return raw ? normalizeWhatsAppUpdate(raw) : { messages: [], nextOffset: offset == null ? undefined : String(offset) };
}

export async function sendWhatsAppText(apiKey, { to, text, replyTo, fetchImpl = globalThis.fetch }) {
  if (!/^user:.+/.test(to || '')) throw new Error('WhatsApp Agent returned an invalid creator identifier.');
  if (typeof text !== 'string' || !text || text.length > 4096) throw new Error('WhatsApp Agent reply must contain 1 to 4096 characters.');
  const body = { messaging_product: 'whatsapp', to, type: 'text', text: { body: text }, ...(replyTo ? { context: { message_id: replyTo } } : {}) };
  const response = await fetchImpl(`${API_BASE}/messages`, {
    method: 'POST', headers: { authorization: `Bearer ${apiKey}`, accept: 'application/json', 'content-type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(40_000)
  });
  return parseResponse(response);
}

export function createWhatsAppHandler({ agent, sendMessage }) {
  const handle = createChannelHandler({ channel: 'whatsapp', agent, sendMessage });
  return message => handle({ channel: 'whatsapp', id: message.id, senderId: message.from, conversationId: message.from, text: message.text });
}

export async function runWhatsApp({ apiKey, memoryDir = path.resolve(process.env.KNOWLEDGE_AGENT_MEMORY_DIR || defaultMemoryDir), fetchImpl = globalThis.fetch } = {}) {
  if (!apiKey) throw new Error('WhatsApp Agent API key is required.');
  requireCodexLogin();
  const agent = await createKnowledgeAgent({ agentDir, memoryDir, provider: createCodexProvider({ agentDir }), automationOptions: { deliveryChannel: 'whatsapp' } });
  let lastSendAt = 0;
  const sendMessage = async (to, text, replyTo) => {
    const chunks = String(text).match(/[\s\S]{1,4000}/g) || [''];
    for (const [index, chunk] of chunks.entries()) {
      const wait = Math.max(0, 5_000 - (Date.now() - lastSendAt));
      if (wait) await new Promise(resolve => setTimeout(resolve, wait));
      await sendWhatsAppText(apiKey, { to, text: chunk, replyTo: index === 0 ? replyTo : undefined, fetchImpl });
      lastSendAt = Date.now();
    }
  };
  const handle = createWhatsAppHandler({ agent, sendMessage });
  let offset = (await agent.getAutomationStatus()).whatsapp?.update_offset;
  let stopping = false;
  process.once('SIGINT', () => { stopping = true; });
  process.once('SIGTERM', () => { stopping = true; });
  if (offset == null) {
    const initial = await getWhatsAppUpdates(apiKey, { timeout: 0, fetchImpl });
    if (initial.nextOffset != null) {
      offset = initial.nextOffset;
      await agent.setChannelCursor('whatsapp', offset);
    }
  }

  while (!stopping) {
    try {
      const pending = (await agent.getAutomationStatus()).whatsapp?.pending_update;
      if (pending) {
        const to = pending.message?.from_id;
        if (/^user:.+/.test(to || '')) await sendMessage(to, `A previous WhatsApp request (${pending.id}) was interrupted before its result was confirmed. Its outcome is uncertain; retry the request if needed.`);
        await agent.finishChannelUpdate('whatsapp', pending.id, 'notified');
      }
      try { await agent.runScheduledJobs({ deliver: sendMessage }); }
      catch (error) { process.stderr.write(`${JSON.stringify({ scheduled_delivery_error: error.message })}\n`); }
      const update = await getWhatsAppUpdates(apiKey, { offset, timeout: 25, fetchImpl });
      for (const message of update.messages) {
        if (!await agent.claimChannelUpdate('whatsapp', message)) continue;
        try {
          const handled = message.type === 'text' && typeof message.text === 'string' ? await handle(message) : false;
          await agent.finishChannelUpdate('whatsapp', message.id, handled ? 'processed' : 'ignored');
        } catch (error) {
          await agent.finishChannelUpdate('whatsapp', message.id, 'delivery_failed');
          throw error;
        }
      }
      if (update.nextOffset != null) {
        offset = update.nextOffset;
        await agent.setChannelCursor('whatsapp', offset);
      }
    } catch (error) {
      if (stopping) break;
      process.stderr.write(`${JSON.stringify({ error: error.message })}\n`);
      await new Promise(resolve => setTimeout(resolve, 3_000));
    }
  }
}

async function lifecycle() {
  const action = process.argv[2];
  const memoryDir = path.resolve(process.env.KNOWLEDGE_AGENT_MEMORY_DIR || defaultMemoryDir);
  if (action === 'setup') {
    requireCodexLogin();
    let hasKey = false;
    try { hasKey = Boolean(getSecret('whatsapp-agent-api-key')); } catch {}
    if (!hasKey || process.argv.includes('--replace-key')) {
      process.stdout.write('WhatsApp Agent API key (input is hidden):\n');
      promptSecret('whatsapp-agent-api-key');
    } else process.stdout.write('Using the WhatsApp Agent API key already saved in macOS Keychain.\n');
    return process.stdout.write('WhatsApp Agent credentials saved in macOS Keychain. Codex CLI login is ready.\n');
  }
  if (action === 'run') return runWhatsApp(requireRuntimeSetup());
  if (action === 'start') return process.stdout.write(`${await startChannel({ name: 'whatsapp', entry: here, memoryDir, requireSetup: requireRuntimeSetup })}\n`);
  if (action === 'stop') return process.stdout.write(`${await stopChannel({ name: 'whatsapp', memoryDir })}\n`);
  process.stdout.write('Use: setup | start | stop | run\n');
}

if (process.argv[1] && path.resolve(process.argv[1]) === here) lifecycle().catch(error => {
  process.stderr.write(`${error.message}\n`);
  process.exitCode = 1;
});
