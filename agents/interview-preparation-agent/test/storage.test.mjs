import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  appendJsonl,
  createStableId,
  initializeMemory,
  readJson,
  readJsonl,
  readMarkdown,
  updateJson,
  writeJson,
  writeMarkdown
} from '../src/storage.mjs';

async function withTemporaryMemory(run) {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'interview-preparation-storage-'));
  try {
    return await run(directory);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

test('initializes only the agent-local private memory structure', async () => {
  await withTemporaryMemory(async memoryDir => {
    const result = await initializeMemory(memoryDir);
    assert.equal(result.memoryDir, path.resolve(memoryDir));
    assert.deepEqual(
      Object.keys(result).sort(),
      ['campaignsDir', 'improvementDir', 'memoryDir', 'transportDir']
    );
    for (const directory of Object.values(result)) {
      const information = await stat(directory);
      assert.equal(information.isDirectory(), true);
      assert.equal(information.mode & 0o777, 0o700);
    }
  });
});

test('writes private JSON atomically and recovers the last-known-good backup', async () => {
  await withTemporaryMemory(async memoryDir => {
    const file = path.join(memoryDir, 'profile.json');
    await writeJson(file, { version: 1 });
    await writeJson(file, { version: 2 });
    assert.deepEqual(await readJson(file), { version: 2 });
    assert.equal((await stat(file)).mode & 0o777, 0o600);

    await writeFile(file, '{invalid', 'utf8');
    assert.deepEqual(await readJson(file), { version: 1 });
    assert.deepEqual(JSON.parse(await readFile(file, 'utf8')), { version: 1 });
  });
});

test('serializes concurrent JSON updates without losing writes', async () => {
  await withTemporaryMemory(async memoryDir => {
    const file = path.join(memoryDir, 'counter.json');
    await Promise.all(Array.from({ length: 20 }, () => (
      updateJson(file, { count: 0 }, current => ({ count: current.count + 1 }))
    )));
    assert.deepEqual(await readJson(file), { count: 20 });
  });
});

test('appends and reads JSONL records in order', async () => {
  await withTemporaryMemory(async memoryDir => {
    const file = path.join(memoryDir, 'events.jsonl');
    await appendJsonl(file, { sequence: 1 });
    await appendJsonl(file, { sequence: 2 });
    assert.deepEqual(await readJsonl(file), [{ sequence: 1 }, { sequence: 2 }]);
    assert.equal((await stat(file)).mode & 0o777, 0o600);
  });
});

test('normalizes Markdown and supports explicit missing-file fallback', async () => {
  await withTemporaryMemory(async memoryDir => {
    const file = path.join(memoryDir, 'notes', 'plan.md');
    await writeMarkdown(file, '# Plan');
    assert.equal(await readMarkdown(file), '# Plan\n');
    assert.equal(await readMarkdown(path.join(memoryDir, 'missing.md'), ''), '');
  });
});

test('creates namespaced stable IDs and rejects unsafe prefixes', () => {
  const first = createStableId('campaign');
  const second = createStableId('campaign');
  assert.match(first, /^campaign_[0-9a-f-]{36}$/);
  assert.notEqual(first, second);
  assert.throws(() => createStableId('../campaign'), /Stable ID prefix/);
  assert.throws(() => createStableId('Campaign'), /Stable ID prefix/);
});
