import { execFileSync, spawn } from 'node:child_process';
import { mkdir, open, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';

const KEYCHAIN_SERVICE = 'interview-preparation-agent';

export function getSecret(account, { run = execFileSync } = {}) {
  return run('/usr/bin/security', [
    'find-generic-password',
    '-s', KEYCHAIN_SERVICE,
    '-a', account,
    '-w'
  ], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
}

export function promptSecret(account, { run = execFileSync } = {}) {
  run('/usr/bin/security', [
    'add-generic-password',
    '-U',
    '-s', KEYCHAIN_SERVICE,
    '-a', account,
    '-w'
  ], { stdio: 'inherit' });
}

export function saveNonSecretSetting(account, value, { run = execFileSync } = {}) {
  const normalized = String(value || '').trim();
  if (!normalized || /\p{C}/u.test(normalized)) throw new Error('Keychain setting is invalid.');
  run('/usr/bin/security', [
    'add-generic-password',
    '-U',
    '-s', KEYCHAIN_SERVICE,
    '-a', account,
    '-w', normalized
  ], { stdio: 'ignore' });
}

export async function startChannel({ name, entry, memoryDir, requireSetup, spawnProcess = spawn }) {
  requireSetup();
  const transportDir = path.join(memoryDir, 'transport');
  await mkdir(transportDir, { recursive: true, mode: 0o700 });
  const pidFile = path.join(transportDir, `${name}.pid`);
  try {
    const pid = Number(await readFile(pidFile, 'utf8'));
    process.kill(pid, 0);
    return `${name} is already running.`;
  } catch {}
  await rm(pidFile, { force: true });
  const log = await open(path.join(transportDir, `${name}.log`), 'a', 0o600);
  const child = spawnProcess(process.execPath, [entry, 'run'], {
    detached: true,
    stdio: ['ignore', log.fd, log.fd],
    env: process.env
  });
  child.unref();
  await writeFile(pidFile, String(child.pid), { mode: 0o600 });
  await log.close();
  return `${name} started.`;
}

export async function stopChannel({ name, memoryDir }) {
  const pidFile = path.join(memoryDir, 'transport', `${name}.pid`);
  try {
    const pid = Number(await readFile(pidFile, 'utf8'));
    if (!Number.isSafeInteger(pid) || pid <= 0) throw new Error('Invalid channel process ID.');
    process.kill(pid, 'SIGTERM');
    await rm(pidFile, { force: true });
    return `${name} stopped.`;
  } catch {
    await rm(pidFile, { force: true });
    return `${name} was not running.`;
  }
}
