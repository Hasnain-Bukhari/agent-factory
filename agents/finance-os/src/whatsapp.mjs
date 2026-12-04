import { execFileSync, spawn } from 'node:child_process';
import { chmod, open, readFile, rename, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { handleChatMessage, handleChatMessageSafely, interpretWithCodex, requireCodexLogin, splitReport } from './chat.mjs';
import { markNotificationSent, notificationTarget, pendingNotifications, runDueAutomations } from './automation.mjs';
import { initialize, MacKeychainProvider } from './storage.mjs';

const SERVICE = 'finance-os';
const API_BASE = 'https://api.whatsapp.com/agent/v1';
const here = fileURLToPath(import.meta.url);
const defaultDataDir = path.join(os.homedir(), 'Library', 'Application Support', 'Finance OS');
const getSecret = account => execFileSync('/usr/bin/security', ['find-generic-password', '-s', SERVICE, '-a', account, '-w'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
const setSecretPrompt = account => execFileSync('/usr/bin/security', ['add-generic-password', '-U', '-s', SERVICE, '-a', account, '-w'], { stdio: 'inherit' });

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
  try { body = text ? JSON.parse(text) : {}; } catch { body = {}; }
  if (!response.ok) throw responseError(response.status, body);
  const match = text.match(/"next_offset"\s*:\s*(-?\d+)/);
  if (match) body.next_offset = match[1];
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

export async function getWhatsAppUpdates(apiKey, { offset, timeout = 25, fetchImpl = fetch } = {}) {
  const url = new URL(`${API_BASE}/updates`);
  if (offset != null) url.searchParams.set('offset', String(offset));
  url.searchParams.set('limit', '50');
  url.searchParams.set('timeout', String(Math.max(0, Math.min(25, timeout))));
  const response = await fetchImpl(url, { headers: { authorization: `Bearer ${apiKey}`, accept: 'application/json' }, signal: AbortSignal.timeout(45_000) });
  const raw = await parseResponse(response);
  return raw ? normalizeWhatsAppUpdate(raw) : { messages: [], nextOffset: offset == null ? undefined : String(offset) };
}

export async function sendWhatsAppText(apiKey, { to, text, replyTo, fetchImpl = fetch }) {
  if (!/^user:.+/.test(to || '')) throw new Error('WhatsApp Agent returned an invalid creator identifier.');
  if (typeof text !== 'string' || !text || text.length > 4096) throw new Error('WhatsApp Agent reply must contain 1 to 4096 characters.');
  const body = { messaging_product: 'whatsapp', to, type: 'text', text: { body: text }, ...(replyTo ? { context: { message_id: replyTo } } : {}) };
  const response = await fetchImpl(`${API_BASE}/messages`, { method: 'POST', headers: { authorization: `Bearer ${apiKey}`, accept: 'application/json', 'content-type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(40_000) });
  return parseResponse(response);
}

export async function handleWhatsAppMessage(message, { dataDir, keys, interpret }) {
  if (!message || message.type !== 'text' || typeof message.text !== 'string') return { accepted: false, reply: 'Only private text messages are supported.' };
  return handleChatMessage({ channel: 'whatsapp', id: message.id, senderId: message.from, text: message.text }, { dataDir, keys, interpret });
}

export async function processWhatsAppUpdate(update, { dataDir, keys, interpret, sendReply, onError }) {
  let handled = 0;
  for (const message of update.messages) {
    const result = message.type === 'text' && typeof message.text === 'string'
      ? await handleChatMessageSafely({ channel: 'whatsapp', id: message.id, senderId: message.from, text: message.text }, { dataDir, keys, interpret, onError })
      : { accepted: false, reply: 'Only private text messages are supported.' };
    if (/^user:.+/.test(message.from) && result.reply) {
      for (const text of splitReport(result.reply)) await sendReply({ to: message.from, text, replyTo: message.id });
      handled += 1;
    }
  }
  return handled;
}

async function readState(file) {
  try {
    const state = JSON.parse(await readFile(file, 'utf8'));
    return { offset: typeof state.offset === 'string' && /^\d+$/.test(state.offset) ? state.offset : undefined };
  } catch { return {}; }
}

async function writeState(file, state) {
  const temporary = `${file}.${process.pid}.tmp`;
  await writeFile(temporary, `${JSON.stringify(state)}\n`, { mode: 0o600 });
  await rename(temporary, file);
  await chmod(file, 0o600);
}

async function run(dataDir) {
  const keys = new MacKeychainProvider();
  await initialize(dataDir, keys);
  const { apiKey } = requireRuntimeSetup(), stateFile = path.join(dataDir, 'whatsapp-state.json');
  let { offset } = await readState(stateFile), stopping = false, lastSendAt = 0;
  process.once('SIGTERM', () => stopping = true);
  process.once('SIGINT', () => stopping = true);

  const sendReply = async value => {
    const waitMs = Math.max(0, 5000 - (Date.now() - lastSendAt));
    if (waitMs) await new Promise(resolve => setTimeout(resolve, waitMs));
    const result = await sendWhatsAppText(apiKey, value);
    lastSendAt = Date.now();
    return result;
  };

  const deliverScheduled = async () => {
    await runDueAutomations(dataDir, keys);
    const target = await notificationTarget(dataDir, keys, 'whatsapp');
    if (!target) return;
    for (const item of await pendingNotifications(dataDir, keys, 'whatsapp')) {
      await sendReply({ to: target, text: item.text });
      await markNotificationSent(dataDir, keys, item.id);
    }
  };

  if (offset == null) {
    const initial = await getWhatsAppUpdates(apiKey, { timeout: 0 });
    if (initial.nextOffset != null) {
      offset = initial.nextOffset;
      await writeState(stateFile, { offset });
    }
  }

  while (!stopping) {
    try {
      await deliverScheduled();
      const update = await getWhatsAppUpdates(apiKey, { offset, timeout: 25 });
      await processWhatsAppUpdate(update, {
        dataDir, keys, interpret: interpretWithCodex,
        sendReply,
        onError: error => process.stderr.write(`${new Date().toISOString()} ${error.message}\n`)
      });
      if (update.nextOffset != null) {
        offset = update.nextOffset;
        await writeState(stateFile, { offset });
      }
      await deliverScheduled();
    } catch (error) {
      process.stderr.write(`${new Date().toISOString()} ${error.message}\n`);
      await new Promise(resolve => setTimeout(resolve, 3000));
    }
  }
}

async function lifecycle() {
  const action = process.argv[2], dataDir = path.resolve(process.env.FINANCE_OS_DATA_DIR || defaultDataDir), pidFile = path.join(dataDir, 'whatsapp.pid');
  if (action === 'setup') {
    requireCodexLogin();
    let hasKey = false;
    try { hasKey = Boolean(getSecret('whatsapp-agent-api-key')); } catch {}
    if (!hasKey || process.argv.includes('--replace-key')) {
      process.stdout.write('WhatsApp Agent API key (input is hidden):\n');
      setSecretPrompt('whatsapp-agent-api-key');
    } else process.stdout.write('Using the WhatsApp Agent API key already saved in macOS Keychain.\n');
    return process.stdout.write('WhatsApp Agent credentials saved in macOS Keychain. Codex CLI login is ready.\n');
  }
  if (action === 'run') return run(dataDir);
  if (action === 'start') {
    requireRuntimeSetup();
    await initialize(dataDir, new MacKeychainProvider());
    try { const pid = Number(await readFile(pidFile, 'utf8')); process.kill(pid, 0); return process.stdout.write('WhatsApp Agent is already running.\n'); } catch {}
    await rm(pidFile, { force: true });
    const log = await open(path.join(dataDir, 'whatsapp.log'), 'a', 0o600);
    const child = spawn(process.execPath, [here, 'run'], { detached: true, stdio: ['ignore', log.fd, log.fd], env: process.env });
    child.unref();
    await writeFile(pidFile, String(child.pid), { mode: 0o600 });
    await log.close();
    return process.stdout.write(`WhatsApp Agent started (PID ${child.pid}).\n`);
  }
  if (action === 'stop') {
    try { const pid = Number(await readFile(pidFile, 'utf8')); process.kill(pid, 'SIGTERM'); await rm(pidFile, { force: true }); return process.stdout.write('WhatsApp Agent stopped.\n'); }
    catch { await rm(pidFile, { force: true }); return process.stdout.write('WhatsApp Agent was not running.\n'); }
  }
  process.stdout.write('Use: setup | start | stop | run\n');
}

if (process.argv[1] && path.resolve(process.argv[1]) === here) lifecycle().catch(error => { process.stderr.write(`${error.message}\n`); process.exitCode = 1; });
