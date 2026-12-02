import path from 'node:path';
import { randomUUID } from 'node:crypto';
import {
  access,
  appendFile,
  chmod,
  copyFile,
  mkdir,
  open,
  readFile,
  rename,
  rm,
  stat
} from 'node:fs/promises';

const queues = new Map();
const LOCK_WAIT_MS = 20;
const LOCK_TIMEOUT_MS = 10_000;
const STALE_LOCK_MS = 30_000;
const ID_PREFIX = /^[a-z][a-z0-9-]{0,31}$/;

function serialize(key, operation) {
  const previous = queues.get(key) || Promise.resolve();
  const next = previous.catch(() => {}).then(operation);
  queues.set(key, next);
  return next.finally(() => {
    if (queues.get(key) === next) queues.delete(key);
  });
}

async function exists(file) {
  try {
    await access(file);
    return true;
  } catch (error) {
    if (error.code === 'ENOENT') return false;
    throw error;
  }
}

async function ensurePrivateDirectory(directory) {
  await mkdir(directory, { recursive: true, mode: 0o700 });
  await chmod(directory, 0o700);
}

async function withFileLock(file, operation) {
  const lockFile = `${file}.lock`;
  await ensurePrivateDirectory(path.dirname(file));
  const deadline = Date.now() + LOCK_TIMEOUT_MS;
  let handle;
  let lockIdentity;

  while (!handle) {
    try {
      handle = await open(lockFile, 'wx', 0o600);
      await handle.writeFile(`${process.pid} ${Date.now()}\n`, 'utf8');
      lockIdentity = await handle.stat();
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
      try {
        const lockStat = await stat(lockFile);
        if (Date.now() - lockStat.mtimeMs > STALE_LOCK_MS) {
          await rm(lockFile, { force: true });
          continue;
        }
      } catch (lockError) {
        if (lockError.code === 'ENOENT') continue;
        throw lockError;
      }
      if (Date.now() >= deadline) {
        throw new Error(`Timed out waiting for state lock: ${path.basename(file)}`);
      }
      await new Promise(resolve => setTimeout(resolve, LOCK_WAIT_MS));
    }
  }

  try {
    return await operation();
  } finally {
    await handle.close();
    try {
      const current = await stat(lockFile);
      if (current.dev === lockIdentity.dev && current.ino === lockIdentity.ino) {
        await rm(lockFile, { force: true });
      }
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
  }
}

async function replaceFile(file, text, { backup = true } = {}) {
  await ensurePrivateDirectory(path.dirname(file));
  const suffix = `${process.pid}-${Date.now()}-${randomUUID()}`;
  const temporary = `${file}.${suffix}.tmp`;

  if (backup && await exists(file)) {
    const backupTemporary = `${file}.bak.${suffix}.tmp`;
    await copyFile(file, backupTemporary);
    await chmod(backupTemporary, 0o600);
    await rename(backupTemporary, `${file}.bak`);
  }

  const handle = await open(temporary, 'wx', 0o600);
  try {
    await handle.writeFile(text, 'utf8');
    await handle.sync();
  } finally {
    await handle.close();
  }
  await rename(temporary, file);
}

async function parseWithRecovery(file, parser) {
  try {
    return parser(await readFile(file, 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') throw error;
    const backup = await readFile(`${file}.bak`, 'utf8');
    const value = parser(backup);
    await replaceFile(file, backup, { backup: false });
    return value;
  }
}

function parseJsonl(text) {
  if (!text.trim()) return [];
  return text.trimEnd().split('\n').map((line, index) => {
    try {
      return JSON.parse(line);
    } catch {
      throw new Error(`Invalid JSONL at line ${index + 1}.`);
    }
  });
}

export function createStableId(prefix) {
  if (typeof prefix !== 'string' || !ID_PREFIX.test(prefix)) {
    throw new TypeError('Stable ID prefix must start with a lowercase letter and contain only lowercase letters, digits, or hyphens.');
  }
  return `${prefix}_${randomUUID()}`;
}

export async function writeJson(file, value) {
  const text = `${JSON.stringify(value, null, 2)}\n`;
  return serialize(file, () => withFileLock(file, () => replaceFile(file, text)));
}

export async function readJson(file, fallback) {
  try {
    return await parseWithRecovery(file, JSON.parse);
  } catch (error) {
    if (error.code === 'ENOENT' && fallback !== undefined) return structuredClone(fallback);
    throw error;
  }
}

export async function updateJson(file, fallback, update) {
  if (typeof update !== 'function') throw new TypeError('JSON update must be a function.');
  return serialize(file, () => withFileLock(file, async () => {
    const current = await readJson(file, fallback);
    const next = await update(structuredClone(current));
    await replaceFile(file, `${JSON.stringify(next, null, 2)}\n`);
    return next;
  }));
}

export async function appendJsonl(file, value) {
  return serialize(file, () => withFileLock(file, async () => {
    await ensurePrivateDirectory(path.dirname(file));
    if (await exists(file)) await copyFile(file, `${file}.bak`);
    await appendFile(file, `${JSON.stringify(value)}\n`, { encoding: 'utf8', mode: 0o600 });
    await chmod(file, 0o600);
  }));
}

export async function readJsonl(file) {
  try {
    return await parseWithRecovery(file, parseJsonl);
  } catch (error) {
    if (error.code === 'ENOENT') return [];
    throw error;
  }
}

export async function writeMarkdown(file, markdown) {
  if (typeof markdown !== 'string') throw new TypeError('Markdown must be a string.');
  const text = markdown.endsWith('\n') ? markdown : `${markdown}\n`;
  return serialize(file, () => withFileLock(file, () => replaceFile(file, text)));
}

export async function readMarkdown(file, fallback) {
  try {
    return await parseWithRecovery(file, text => text);
  } catch (error) {
    if (error.code === 'ENOENT' && fallback !== undefined) return fallback;
    throw error;
  }
}

export async function initializeMemory(memoryDir) {
  const resolved = path.resolve(memoryDir);
  const directories = {
    memoryDir: resolved,
    campaignsDir: path.join(resolved, 'campaigns'),
    improvementDir: path.join(resolved, 'improvement'),
    transportDir: path.join(resolved, 'transport')
  };
  await Promise.all(Object.values(directories).map(ensurePrivateDirectory));
  return directories;
}
