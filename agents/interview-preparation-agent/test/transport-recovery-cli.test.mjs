import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { setTransportCursor, transportStateFile } from '../src/transport.mjs';
import { writeJson } from '../src/storage.mjs';

const exec = promisify(execFile);
const entry = fileURLToPath(new URL('../interview-preparation.mjs', import.meta.url));
const run = (memoryDir, args) => exec(process.execPath, [entry, ...args], { env: { ...process.env, INTERVIEW_PREPARATION_MEMORY_DIR: memoryDir } });

test('local recovery CLI requires the exact reviewed preview and immediate confirmation', async t => {
  const memoryDir = await mkdtemp(path.join(os.tmpdir(), 'interview-preparation-transport-recovery-'));
  t.after(() => rm(memoryDir, { recursive: true, force: true }));
  const file = transportStateFile(memoryDir);
  await setTransportCursor(file, 'telegram', '1');
  await setTransportCursor(file, 'telegram', '2');
  await writeFile(file, '{corrupt', 'utf8');
  const preview = JSON.parse((await run(memoryDir, ['transport:recovery:preview'])).stdout);
  await assert.rejects(run(memoryDir, ['transport:recovery:restore', '--json', JSON.stringify(preview)]), /explicit confirmation/);
  assert.equal(await readFile(file, 'utf8'), '{corrupt');
  const result = JSON.parse((await run(memoryDir, ['transport:recovery:restore', '--json', JSON.stringify(preview), '--confirm'])).stdout);
  assert.equal(result.status, 'restored');
  assert.equal(await readFile(result.preserved_primary, 'utf8'), '{corrupt');
});

test('registry recovery CLI works before agent initialization and requires confirmation', async t => {
  const memoryDir = await mkdtemp(path.join(os.tmpdir(), 'interview-preparation-registry-recovery-'));
  t.after(() => rm(memoryDir, { recursive: true, force: true }));
  const file = path.join(memoryDir, 'profile.json');
  await writeJson(file, { version: 1 });
  await writeJson(file, { version: 2 });
  await writeFile(file, '{corrupt');
  const preview = JSON.parse((await run(memoryDir, ['storage:recovery:preview', '--file', 'profile.json'])).stdout);
  await assert.rejects(run(memoryDir, ['storage:recovery:restore', '--json', JSON.stringify(preview)]), /explicit confirmation/);
  assert.equal(await readFile(file, 'utf8'), '{corrupt');
  const result = JSON.parse((await run(memoryDir, ['storage:recovery:restore', '--json', JSON.stringify(preview), '--confirm'])).stdout);
  assert.equal(result.status, 'restored');
  assert.deepEqual(JSON.parse(await readFile(file, 'utf8')), { version: 1 });
});
