import { execFileSync, spawn } from 'node:child_process';
import { open, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { handleChatMessage, handleChatMessageSafely, interpretWithCodex, requireCodexLogin, splitReport } from './chat.mjs';
import { markNotificationSent, pendingNotifications, runDueAutomations } from './automation.mjs';
import { initialize, MacKeychainProvider } from './storage.mjs';

export { GENERIC_ERROR_REPLY, interpretWithCodex } from './chat.mjs';

const SERVICE = 'finance-os';
const here = fileURLToPath(import.meta.url);
const defaultDataDir = path.join(os.homedir(), 'Library', 'Application Support', 'Finance OS');
const getSecret = account => execFileSync('/usr/bin/security', ['find-generic-password', '-s', SERVICE, '-a', account, '-w'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
const setSecretPrompt = account => execFileSync('/usr/bin/security', ['add-generic-password', '-U', '-s', SERVICE, '-a', account, '-w'], { stdio: 'inherit' });

function requireRuntimeSetup() {
  let token, userId;
  try { token = getSecret('telegram-bot-token'); }
  catch { throw new Error('Telegram bot token is missing. Run: npm run telegram:setup -- --user-id YOUR_NUMERIC_USER_ID'); }
  try { userId = getSecret('telegram-user-id'); }
  catch { throw new Error('Telegram user ID is missing. Run: npm run telegram:setup -- --user-id YOUR_NUMERIC_USER_ID'); }
  requireCodexLogin();
  return { token, userId };
}

export async function handleTelegramUpdate(update, { authorizedUserId, dataDir, keys, interpret }) {
  const message = update?.message;
  if (!message || message.chat?.type !== 'private' || typeof message.text !== 'string') return { accepted: false, reply: 'Only private text messages are supported.' };
  return handleChatMessage({ channel: 'telegram', id: String(update.update_id), senderId: String(message.from?.id || ''), text: message.text }, { authorizedSenderId: authorizedUserId, dataDir, keys, interpret });
}

export async function handleTelegramUpdateSafely(update, options) {
  const message = update?.message;
  if (!message || message.chat?.type !== 'private' || typeof message.text !== 'string') return { accepted: false, reply: 'Only private text messages are supported.' };
  return handleChatMessageSafely({ channel: 'telegram', id: String(update.update_id), senderId: String(message.from?.id || ''), text: message.text }, { authorizedSenderId: options.authorizedUserId, dataDir: options.dataDir, keys: options.keys, interpret: options.interpret, onError: options.onError });
}

async function telegramCall(token, method, body) {
  const response = await fetch(`https://api.telegram.org/bot${token}/${method}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(40_000) });
  const result = await response.json();
  if (!result.ok) throw new Error(`Telegram ${method} failed.`);
  return result.result;
}

async function run(dataDir) {
  const keys = new MacKeychainProvider();
  await initialize(dataDir, keys);
  const { token, userId } = requireRuntimeSetup();
  let offset = 0, stopping = false;
  process.once('SIGTERM', () => stopping = true);
  process.once('SIGINT', () => stopping = true);
  const deliverScheduled = async () => {
    await runDueAutomations(dataDir, keys);
    for (const item of await pendingNotifications(dataDir, keys, 'telegram')) {
      await telegramCall(token, 'sendMessage', { chat_id: userId, text: item.text });
      await markNotificationSent(dataDir, keys, item.id);
    }
  };
  while (!stopping) {
    try {
      await deliverScheduled();
      const updates = await telegramCall(token, 'getUpdates', { offset, timeout: 30, allowed_updates: ['message'] });
      for (const update of updates) {
        offset = Math.max(offset, update.update_id + 1);
        const result = await handleTelegramUpdateSafely(update, {
          authorizedUserId: userId, dataDir, keys, interpret: interpretWithCodex,
          onError: error => process.stderr.write(`${new Date().toISOString()} ${error.message}\n`)
        });
        if (!result.unauthorized && result.accepted && update.message?.chat?.id) {
          for (const text of splitReport(result.reply)) await telegramCall(token, 'sendMessage', { chat_id: update.message.chat.id, text });
        }
      }
      await deliverScheduled();
    } catch (error) {
      process.stderr.write(`${new Date().toISOString()} ${error.message}\n`);
      await new Promise(resolve => setTimeout(resolve, 2000));
    }
  }
}

async function lifecycle() {
  const action = process.argv[2], userIdArg = process.argv[process.argv.indexOf('--user-id') + 1], dataDir = path.resolve(process.env.FINANCE_OS_DATA_DIR || defaultDataDir), pidFile = path.join(dataDir, 'telegram.pid');
  if (action === 'setup') {
    if (!/^\d+$/.test(userIdArg || '')) throw new Error('Setup requires --user-id followed by your numeric Telegram user ID.');
    requireCodexLogin();
    let hasToken = false;
    try { hasToken = Boolean(getSecret('telegram-bot-token')); } catch {}
    if (!hasToken || process.argv.includes('--replace-token')) {
      process.stdout.write('Telegram bot token (input is hidden):\n');
      setSecretPrompt('telegram-bot-token');
    } else process.stdout.write('Using the Telegram bot token already saved in macOS Keychain.\n');
    execFileSync('/usr/bin/security', ['add-generic-password', '-U', '-s', SERVICE, '-a', 'telegram-user-id', '-w', userIdArg], { stdio: 'ignore' });
    return process.stdout.write('Telegram credentials saved in macOS Keychain. Codex CLI login is ready.\n');
  }
  if (action === 'run') return run(dataDir);
  if (action === 'start') {
    requireRuntimeSetup();
    await initialize(dataDir, new MacKeychainProvider());
    try { const pid = Number(await readFile(pidFile, 'utf8')); process.kill(pid, 0); return process.stdout.write('Telegram bot is already running.\n'); } catch {}
    await rm(pidFile, { force: true });
    const log = await open(path.join(dataDir, 'telegram.log'), 'a', 0o600);
    const child = spawn(process.execPath, [here, 'run'], { detached: true, stdio: ['ignore', log.fd, log.fd], env: process.env });
    child.unref();
    await writeFile(pidFile, String(child.pid), { mode: 0o600 });
    await log.close();
    return process.stdout.write(`Telegram bot started (PID ${child.pid}).\n`);
  }
  if (action === 'stop') {
    try { const pid = Number(await readFile(pidFile, 'utf8')); process.kill(pid, 'SIGTERM'); await rm(pidFile, { force: true }); return process.stdout.write('Telegram bot stopped.\n'); }
    catch { await rm(pidFile, { force: true }); return process.stdout.write('Telegram bot was not running.\n'); }
  }
  process.stdout.write('Use: setup --user-id ID | start | stop | run\n');
}

if (process.argv[1] && path.resolve(process.argv[1]) === here) lifecycle().catch(error => { process.stderr.write(`${error.message}\n`); process.exitCode = 1; });
