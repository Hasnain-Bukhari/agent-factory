import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import { lstat, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { createStore } from '../src/storage.mjs';

const pa = fileURLToPath(new URL('../', import.meta.url));
const entry = path.join(pa, 'personal-assistant.mjs');
const run = promisify(execFile);

async function until(read, predicate) {
  for (let attempt = 0; attempt < 100; attempt++) {
    const result = await read();
    if (predicate(result)) return result;
    await delay(100);
  }
  assert.fail('The synthetic worker did not reach the expected state.');
}

async function fixture(t) {
  const directory = await mkdtemp(path.join(tmpdir(), 'pa-channel-fixture-'));
  const memory = path.join(directory, 'a-long-personal-assistant-workspace-path'.repeat(3), 'memory');
  const preload = path.join(directory, 'synthetic.mjs');
  const events = path.join(directory, 'events.jsonl');
  const control = path.join(memory, '.channels', 'control.sock');
  const links = path.join(directory, 'linked.txt');
  await writeFile(links, 'telegram whatsapp');
  await writeFile(preload, `
    import assert from 'node:assert/strict';
    import cp from 'node:child_process';
    import { appendFileSync, readFileSync } from 'node:fs';
    import { syncBuiltinESMExports } from 'node:module';
    cp.execFileSync = (executable,args) => {
      assert.equal(executable, '/usr/bin/security');
      const account = args[4];
      const linked = readFileSync(${JSON.stringify(links)},'utf8').split(' ');
      if (linked.includes('telegram') && account === 'telegram-credential') return 'synthetic-key';
      if (linked.includes('telegram') && account === 'telegram-owner') return '123456';
      if (linked.includes('whatsapp') && account === 'whatsapp-credential') return 'synthetic-key';
      if (linked.includes('whatsapp') && account === 'whatsapp-owner') return 'user:synthetic-owner';
      throw Object.assign(new Error('fixture missing'), {status:44});
    };
    syncBuiltinESMExports();
    globalThis.fetch = async input => {
      const url = new URL(input);
      const channel = url.hostname === 'api.telegram.org' ? 'telegram' : 'whatsapp';
      assert.ok(['api.telegram.org','api.whatsapp.com'].includes(url.hostname));
      const send = url.pathname.endsWith('/messages') || url.pathname.endsWith('/sendMessage');
      appendFileSync(${JSON.stringify(events)}, JSON.stringify({pid:process.pid, channel, operation:send ? 'send' : 'poll'})+'\\n');
      if (channel === 'telegram') return Response.json({ok:true,result:send ? {message_id:1,chat:{id:123456}} : []});
      return send ? Response.json({messages:[{id:'wamid.fixture-receipt'}]}) : new Response(null,{status:204});
    };`);
  const env = { ...process.env, PATH: `${path.dirname(process.execPath)}:${process.env.PATH}`,
    NODE_OPTIONS: `--import=${preload}`, PERSONAL_ASSISTANT_MEMORY_DIR: memory };
  const options = { cwd: pa, env, timeout: 12_000 };
  const cli = (...args) => run(process.execPath, [entry, ...args], options);
  const npm = command => run('npm', ['run', '--silent', command], options);
  const trace = async () => (await readFile(events, 'utf8').catch(error => {
    if (error.code === 'ENOENT') return '';
    throw error;
  })).trim().split('\n').filter(Boolean).map(line => JSON.parse(line));
  const socketExists = () => lstat(control).then(() => true, error => {
    if (error.code === 'ENOENT') return false;
    throw error;
  });
  t.after(async () => {
    await cli('channels-stop', 'all').catch(() => {});
    await until(socketExists, exists => !exists).catch(() => {});
    await rm(directory, { recursive: true, force: true });
  });
  return { memory, control, cli, npm, trace, socketExists, options, links };
}

test('background commands share one worker and scheduler while enabling and stopping selected channels', async t => {
  const s = await fixture(t);
  await writeFile(s.links, 'telegram');
  const store = createStore(s.memory);
  await store.init();
  await store.change(state => {
    state.settings.calendarProvider = 'none';
    state.settings.destination = { channel: 'telegram', ownerId: '123456' };
  });
  const [first, duplicate] = await Promise.all([s.npm('telegram:start'), s.npm('telegram:start')]);
  for (const result of [first, duplicate]) assert.match(result.stdout, /in the background on telegram/);
  await assert.rejects(s.npm('whatsapp:start'), /npm run whatsapp:setup/);

  await writeFile(s.links, 'telegram whatsapp');
  const both = await s.npm('channels:start');
  assert.match(both.stdout, /in the background on telegram and whatsapp/);
  const now = new Date().toISOString();
  await store.change(state => {
    state.reminders.push({ id: 'synthetic-due', title: 'Synthetic reminder', status: 'pending', nextAt: now, updatedAt: now });
  });
  await until(s.trace, rows => rows.some(row => row.channel === 'whatsapp') && rows.some(row => row.operation === 'send'));
  const stopped = await s.npm('whatsapp:stop');
  assert.match(stopped.stdout, /Stopped accepting new requests on whatsapp/);
  const before = await s.trace();
  const otherKeepsRunning = await until(s.trace, rows => rows.length > before.length);
  assert.ok(otherKeepsRunning.slice(before.length).every(row => row.channel === 'telegram'));
  assert.match((await s.cli('channels-stop', 'whatsapp')).stdout, /already stopped/);
  assert.match((await s.npm('telegram:stop')).stdout, /Stopped accepting new requests on telegram/);
  await until(s.socketExists, exists => !exists);

  const events = await s.trace();
  assert.equal(new Set(events.map(row => row.pid)).size, 1);
  assert.equal(events.filter(row => row.operation === 'send').length, 1);
  assert.deepEqual(Object.values((await store.read()).deliveries).map(job => job.status), ['sent']);
  assert.match((await s.npm('whatsapp:start')).stdout, /in the background on whatsapp/);
  await until(s.trace, rows => rows.length > events.length);
  await s.npm('channels:stop');
  await until(s.socketExists, exists => !exists);
  assert.equal((await s.trace()).filter(row => row.operation === 'send').length, 1);
});

test('background controls refuse a second scheduler and leave foreground and unrelated processes alone', async t => {
  const s = await fixture(t);
  const foreground = spawn(process.execPath, [entry, 'serve', '--channel', 'telegram'], { ...s.options, stdio: 'ignore', timeout: 0 });
  const exited = once(foreground, 'exit');
  t.after(async () => {
    if (foreground.exitCode === null && foreground.signalCode === null) foreground.kill('SIGTERM');
    await exited;
  });
  await until(s.trace, rows => rows.some(row => row.pid === foreground.pid));
  await writeFile(path.join(s.memory, 'telegram.pid'), String(foreground.pid));
  assert.match((await s.cli('channels-stop', 'telegram')).stdout, /already stopped in the background/);
  await assert.rejects(s.cli('channels-start', 'whatsapp'), /already holds this lock/);
  const before = await s.trace();
  const after = await until(s.trace, rows => rows.length > before.length);
  assert.ok(after.every(row => row.pid === foreground.pid && row.channel === 'telegram'));
  assert.equal(await readFile(path.join(s.memory, 'telegram.pid'), 'utf8'), String(foreground.pid));
});

test('stale sockets recover and unexpected control files are preserved', async t => {
  const s = await fixture(t);
  const target = path.dirname(s.control);
  await mkdir(target, { recursive: true, mode: 0o700 });
  const stale = spawn(process.execPath, ['--input-type=module', '-e', `
    import {createServer} from 'node:net';
    createServer().listen('./control.sock', () => process.stdout.write('ready'));`], { cwd: target, stdio: ['ignore', 'pipe', 'ignore'] });
  const ended = once(stale, 'exit');
  await once(stale.stdout, 'data');
  stale.kill('SIGKILL');
  await ended;
  assert.ok(await s.socketExists());
  assert.match((await s.cli('channels-stop', 'all')).stdout, /already stopped/);
  assert.match((await s.cli('channels-start', 'whatsapp')).stdout, /in the background on whatsapp/);
  await s.cli('channels-stop', 'all');
  await until(s.socketExists, exists => !exists);
  await writeFile(s.control, 'fixture to preserve', { mode: 0o600 });
  await assert.rejects(s.cli('channels-start', 'all'), /control path is occupied/);
  assert.equal(await readFile(s.control, 'utf8'), 'fixture to preserve');
  await rm(s.control);
});
