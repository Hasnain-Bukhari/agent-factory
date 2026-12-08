import { spawn } from 'node:child_process';
import { constants } from 'node:fs';
import { lstat, mkdir, open, unlink } from 'node:fs/promises';
import { createConnection, createServer } from 'node:net';
import path from 'node:path';
import { channelNames, runChannelService } from './channel-service.mjs';
import { withLock } from './storage.mjs';

const controlPath = './control.sock';
const logPath = './worker.log';
const timeout = 5000;
const localFailure = 'The Personal Assistant background worker could not be reached.';
const idle = { active: [], stopped: [] };

async function enterControlDirectory(directory, create) {
  if (create) await mkdir(directory, { recursive: true, mode: 0o700 });
  const target = path.join(directory, '.channels');
  if (create) await mkdir(target, { mode: 0o700 }).catch(error => { if (error.code !== 'EEXIST') throw error; });
  const info = await lstat(target).catch(error => {
    if (!create && error.code === 'ENOENT') return null;
    throw error;
  });
  if (!info) return false;
  if (!info.isDirectory() || info.uid !== process.getuid() || (info.mode & 0o077)) {
    throw new Error('The Personal Assistant background control folder must be private and owned by the current user.');
  }
  // macOS limits Unix socket names. A relative address works even in a long workspace path.
  process.chdir(target);
  return true;
}

async function socketInfo() {
  const info = await lstat(controlPath).catch(error => {
    if (error.code === 'ENOENT') return null;
    throw error;
  });
  if (info && (!info.isSocket() || info.uid !== process.getuid())) {
    throw new Error('The Personal Assistant control path is occupied. Existing files were preserved.');
  }
  return info;
}

async function connectControl() {
  const socket = createConnection(controlPath);
  socket.setTimeout(timeout, () => socket.destroy(new Error(localFailure)));
  return new Promise((resolve, reject) => {
    socket.once('connect', () => resolve(socket));
    socket.once('error', error => {
      if (['ENOENT', 'ECONNREFUSED'].includes(error.code)) resolve(null);
      else reject(new Error(localFailure));
    });
  });
}

async function request(operation, selection) {
  if (!(await socketInfo())) return;
  const socket = await connectControl();
  if (!socket) return;
  return new Promise((resolve, reject) => {
    let body = '';
    socket.setEncoding('utf8');
    socket.on('data', chunk => {
      body += chunk;
      if (body.length > 1000) socket.destroy(new Error(localFailure));
    });
    socket.once('end', () => {
      try { resolve(JSON.parse(body)); }
      catch { reject(new Error(localFailure)); }
    });
    socket.once('error', () => reject(new Error(localFailure)));
    socket.once('close', () => reject(new Error(localFailure)));
    socket.write(`${operation} ${selection}\n`);
  });
}

async function listen(controls) {
  const previous = await socketInfo();
  if (previous) {
    const socket = await connectControl();
    if (socket) {
      socket.destroy();
      throw new Error('A process is already listening at the Personal Assistant control address.');
    }
    const current = await socketInfo();
    if (current && (current.ino !== previous.ino || current.dev !== previous.dev)) {
      throw new Error('The Personal Assistant control address changed during startup. Try again shortly.');
    }
    if (current) await unlink(controlPath);
  }
  const server = createServer(socket => {
    let command = '';
    socket.setEncoding('utf8');
    socket.setTimeout(timeout, () => socket.destroy());
    socket.on('error', () => {});
    socket.on('data', chunk => {
      command += chunk;
      if (command.length > 40) return socket.destroy();
      if (!command.includes('\n')) return;
      socket.pause();
      const parsed = /^(start|stop) (telegram|whatsapp|all)\n$/.exec(command);
      let result;
      try {
        if (!parsed) throw new Error('Invalid Personal Assistant background command.');
        const [, operation, selection] = parsed;
        result = operation === 'start' ? { active: controls.start(selection) } : controls.stop(selection);
      } catch (error) {
        result = { error: error.message };
      }
      socket.end(JSON.stringify(result));
    });
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(controlPath, resolve);
  });
  return () => new Promise(resolve => server.close(resolve));
}

async function launch(directory, entry, selection) {
  const flags = constants.O_WRONLY | constants.O_APPEND | constants.O_CREAT | constants.O_NOFOLLOW | constants.O_NONBLOCK;
  const logfile = await open(logPath, flags, 0o600);
  try {
    const info = await logfile.stat();
    if (!info.isFile() || info.uid !== process.getuid() || (info.mode & 0o077)) throw new Error('The background log must be a private file.');
    const child = spawn(process.execPath, [entry, 'channels-worker', selection], { detached: true,
      stdio: ['ignore', logfile.fd, logfile.fd, 'ipc'], env: { ...process.env, PERSONAL_ASSISTANT_MEMORY_DIR: directory } });
    let timer;
    try {
      return await new Promise((resolve, reject) => {
        const failed = () => reject(new Error('The background worker did not start. Check .channels/worker.log in the assistant’s memory folder.'));
        timer = setTimeout(failed, 15_000);
        child.once('message', resolve);
        child.once('error', failed);
        child.once('exit', failed);
      });
    } finally {
      clearTimeout(timer);
      if (child.connected) child.disconnect();
      child.unref();
    }
  } finally {
    await logfile.close();
  }
}

export async function controlBackground({ directory, entry, operation, selection }) {
  if (!(await enterControlDirectory(directory, operation === 'start'))) return idle;
  return withLock('./commands.lock', async () => {
    const existing = await request(operation, selection);
    const result = existing === undefined ? (operation === 'start' ? await launch(directory, entry, selection) : idle) : existing;
    if (typeof result?.error === 'string') throw new Error(result.error);
    const names = values => Array.isArray(values) && values.every(channel => channelNames.includes(channel));
    if (!names(result?.active) || (operation === 'stop' && !names(result.stopped))) throw new Error(localFailure);
    return result;
  });
}

export async function runBackgroundWorker(options) {
  if (!process.connected) throw new Error('Use a background start command to launch the assistant worker.');
  const startup = new AbortController();
  const interrupt = () => startup.abort();
  process.once('disconnect', interrupt);
  try {
    if (!(await enterControlDirectory(options.store.directory, false))) throw new Error('The background control folder is missing.');
    await options.store.init();
    await runChannelService({ ...options, control: listen, startupSignal: startup.signal, ready(active) {
      process.off('disconnect', interrupt);
      if (!process.connected) {
        interrupt();
        return;
      }
      process.send({ active }, error => { if (error) interrupt(); });
    } });
  } catch (error) {
    if (process.connected) {
      const message = error.code ? 'The background worker could not access a required local resource.' : error.message;
      await new Promise(resolve => process.send({ error: message }, resolve));
    }
    throw error;
  } finally {
    process.off('disconnect', interrupt);
    if (process.connected) process.disconnect();
  }
}
