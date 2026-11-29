import { execFileSync, spawn } from 'node:child_process';
import { mkdir, open, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';

const SERVICE = 'knowledge-agent';

export function getSecret(account) {
  return execFileSync('/usr/bin/security', ['find-generic-password', '-s', SERVICE, '-a', account, '-w'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
}

export function promptSecret(account) {
  execFileSync('/usr/bin/security', ['add-generic-password', '-U', '-s', SERVICE, '-a', account, '-w'], { stdio: 'inherit' });
}

export function saveSecret(account, value) {
  execFileSync('/usr/bin/security', ['add-generic-password', '-U', '-s', SERVICE, '-a', account, '-w', String(value)], { stdio: 'ignore' });
}

export async function startChannel({ name, entry, memoryDir, requireSetup }) {
  requireSetup();
  await mkdir(memoryDir, { recursive: true, mode: 0o700 });
  const pidFile = path.join(memoryDir, `${name}.pid`);
  try {
    const pid = Number(await readFile(pidFile, 'utf8'));
    process.kill(pid, 0);
    return `${name} is already running.`;
  } catch {}
  await rm(pidFile, { force: true });
  const log = await open(path.join(memoryDir, `${name}.log`), 'a', 0o600);
  const child = spawn(process.execPath, [entry, 'run'], { detached: true, stdio: ['ignore', log.fd, log.fd], env: process.env });
  child.unref();
  await writeFile(pidFile, String(child.pid), { mode: 0o600 });
  await log.close();
  return `${name} started (PID ${child.pid}).`;
}

export async function stopChannel({ name, memoryDir }) {
  const pidFile = path.join(memoryDir, `${name}.pid`);
  try {
    const pid = Number(await readFile(pidFile, 'utf8'));
    process.kill(pid, 'SIGTERM');
    await rm(pidFile, { force: true });
    return `${name} stopped.`;
  } catch {
    await rm(pidFile, { force: true });
    return `${name} was not running.`;
  }
}
