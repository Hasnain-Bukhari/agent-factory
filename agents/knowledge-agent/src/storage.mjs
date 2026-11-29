import path from 'node:path';
import { access, appendFile, copyFile, mkdir, open, readFile, rename, rm, stat } from 'node:fs/promises';

const queues = new Map();
const LOCK_WAIT_MS = 25;
const LOCK_TIMEOUT_MS = 10_000;
const STALE_LOCK_MS = 30_000;

function serialize(key, operation) {
  const prior = queues.get(key) || Promise.resolve();
  const next = prior.catch(() => {}).then(operation);
  queues.set(key, next);
  return next.finally(() => {
    if (queues.get(key) === next) queues.delete(key);
  });
}

async function withFileLock(file, operation) {
  const lock = `${file}.lock`;
  await mkdir(path.dirname(file), { recursive: true });
  const deadline = Date.now() + LOCK_TIMEOUT_MS;
  let handle;
  let identity;
  while (!handle) {
    try {
      handle = await open(lock, 'wx', 0o600);
      await handle.writeFile(`${process.pid} ${Date.now()}\n`, 'utf8');
      identity = await handle.stat();
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
      try {
        const info = await stat(lock);
        if (Date.now() - info.mtimeMs > STALE_LOCK_MS) {
          await rm(lock, { force: true });
          continue;
        }
      } catch (lockError) {
        if (lockError.code === 'ENOENT') continue;
        throw lockError;
      }
      if (Date.now() >= deadline) throw new Error(`Timed out waiting for state lock: ${path.basename(file)}`);
      await new Promise(resolve => setTimeout(resolve, LOCK_WAIT_MS));
    }
  }
  try {
    return await operation();
  } finally {
    await handle.close();
    try {
      const current = await stat(lock);
      if (current.dev === identity.dev && current.ino === identity.ino) await rm(lock, { force: true });
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
  }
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

async function replaceFile(file, text, { backup = true } = {}) {
  await mkdir(path.dirname(file), { recursive: true });
  const suffix = `${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}`;
  const temporary = `${file}.${suffix}.tmp`;

  if (backup && await exists(file)) {
    const backupTemporary = `${file}.bak.${suffix}.tmp`;
    await copyFile(file, backupTemporary);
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

async function readRecoverableText(file) {
  try {
    return { text: await readFile(file, 'utf8'), recovered: false };
  } catch (error) {
    if (error.code === 'ENOENT') throw error;
    const text = await readFile(`${file}.bak`, 'utf8');
    await replaceFile(file, text, { backup: false });
    return { text, recovered: true };
  }
}

async function parseWithRecovery(file, parser) {
  try {
    const text = await readFile(file, 'utf8');
    return parser(text);
  } catch (error) {
    if (error.code === 'ENOENT') throw error;
    const backupText = await readFile(`${file}.bak`, 'utf8');
    const value = parser(backupText);
    await replaceFile(file, backupText, { backup: false });
    return value;
  }
}

export async function writeJson(file, value) {
  return serialize(file, () => withFileLock(file, () => replaceFile(file, `${JSON.stringify(value, null, 2)}\n`)));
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
  return serialize(file, () => withFileLock(file, async () => {
    const current = await readJson(file, fallback);
    const next = await update(structuredClone(current));
    await replaceFile(file, `${JSON.stringify(next, null, 2)}\n`);
    return next;
  }));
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

export async function readJsonl(file) {
  try {
    return await parseWithRecovery(file, parseJsonl);
  } catch (error) {
    if (error.code === 'ENOENT') return [];
    throw error;
  }
}

export async function appendJsonl(file, value) {
  return serialize(file, () => withFileLock(file, async () => {
    await mkdir(path.dirname(file), { recursive: true });
    if (await exists(file)) await copyFile(file, `${file}.bak`);
    await appendFile(file, `${JSON.stringify(value)}\n`, { encoding: 'utf8', mode: 0o600 });
  }));
}

export async function writeMarkdown(file, markdown) {
  if (typeof markdown !== 'string') throw new TypeError('Markdown must be a string.');
  return serialize(file, () => withFileLock(file, () => replaceFile(file, markdown.endsWith('\n') ? markdown : `${markdown}\n`)));
}

export async function readMarkdown(file, fallback) {
  try {
    return (await readRecoverableText(file)).text;
  } catch (error) {
    if (error.code === 'ENOENT' && fallback !== undefined) return fallback;
    throw error;
  }
}

export function defaultProfile() {
  return {
    version: 1,
    name: null,
    agent_name: 'Knowledge Agent',
    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    learning_preferences: {},
    updated_at: new Date().toISOString()
  };
}

export async function initializeMemory(memoryDir) {
  await mkdir(memoryDir, { recursive: true });
  const profileFile = path.join(memoryDir, 'profile.json');
  const programsFile = path.join(memoryDir, 'programs.json');
  const automationFile = path.join(memoryDir, 'automation.json');
  const programsDir = path.join(memoryDir, 'programs');
  if (!await exists(profileFile)) await writeJson(profileFile, defaultProfile());
  else {
    const profile = await readJson(profileFile);
    if (typeof profile.agent_name !== 'string' || !profile.agent_name.trim()) await updateJson(profileFile, defaultProfile(), current => ({ ...defaultProfile(), ...current, agent_name: 'Knowledge Agent' }));
  }
  if (!await exists(programsFile)) {
    await writeJson(programsFile, { version: 1, selected_program_id: null, programs: [] });
  }
  await mkdir(programsDir, { recursive: true });
  return {
    profileFile,
    historyFile: path.join(memoryDir, 'chat-history.jsonl'),
    programsFile,
    programsDir,
    automationFile
  };
}
