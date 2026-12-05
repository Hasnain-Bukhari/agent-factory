import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { previewStorageRecovery, restoreStorageRecovery } from '../src/storage-recovery.mjs';
import {
  appendJsonl,
  createStableId,
  initializeJson,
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

test('writes private JSON atomically and refuses silent rollback on corruption', async () => {
  await withTemporaryMemory(async memoryDir => {
    const file = path.join(memoryDir, 'profile.json');
    await writeJson(file, { version: 1 });
    await writeJson(file, { version: 2 });
    assert.deepEqual(await readJson(file), { version: 2 });
    assert.equal((await stat(file)).mode & 0o777, 0o600);

    await writeFile(file, '{invalid', 'utf8');
    await assert.rejects(readJson(file), /Recovery required for corrupted/);
    await assert.rejects(updateJson(file, {}, () => ({ version: 3 })), /Recovery required for corrupted/);
    assert.equal(await readFile(file, 'utf8'), '{invalid');
    assert.deepEqual(JSON.parse(await readFile(`${file}.bak`, 'utf8')), { version: 1 });
  });
});

test('fails closed on corrupt JSON or JSONL without a valid backup instead of returning empty state', async () => {
  await withTemporaryMemory(async memoryDir => {
    const json = path.join(memoryDir, 'profile.json');
    const jsonl = path.join(memoryDir, 'events.jsonl');
    await writeFile(json, '{invalid', 'utf8');
    await writeFile(jsonl, '{invalid\n', 'utf8');
    await assert.rejects(readJson(json, { version: 1 }), /Recovery required for corrupted profile.json/);
    await assert.rejects(readJsonl(jsonl), /Recovery required for corrupted events.jsonl/);
    await assert.rejects(appendJsonl(jsonl, { sequence: 2 }), /Recovery required for corrupted events.jsonl/);
    assert.equal(await readFile(json, 'utf8'), '{invalid');
    assert.equal(await readFile(jsonl, 'utf8'), '{invalid\n');
    await writeFile(`${json}.bak`, '{also invalid', 'utf8');
    await assert.rejects(readJson(json, { version: 1 }), /Recovery required for corrupted/);
    assert.equal(await readFile(json, 'utf8'), '{invalid');
  });
});

test('fails closed when a primary is missing and a backup exists', async () => {
  await withTemporaryMemory(async memoryDir => {
    const file = path.join(memoryDir, 'profile.json');
    await writeJson(file, { version: 1 });
    await writeJson(file, { version: 2 });
    await rm(file);
    await assert.rejects(readJson(file, { version: 0 }), /Recovery required for missing/);
    assert.deepEqual(JSON.parse(await readFile(`${file}.bak`, 'utf8')), { version: 1 });
    await writeFile(`${file}.bak`, '{invalid', 'utf8');
    await assert.rejects(readJson(file, { version: 0 }), /Recovery required for missing/);
  });
});

test('recovery requires an allowlisted file, unchanged preview, and explicit confirmation', async () => {
  await withTemporaryMemory(async memoryDir => {
    const file = path.join(memoryDir, 'profile.json');
    await writeJson(file, { version: 1 });
    await writeJson(file, { version: 2 });
    await writeFile(file, '{broken');
    await assert.rejects(previewStorageRecovery(memoryDir, '../profile.json'), /Unknown recovery file/);
    await assert.rejects(previewStorageRecovery(memoryDir, 'transport/state.json'), /Unknown recovery file/);
    const preview = await previewStorageRecovery(memoryDir, 'profile.json');
    assert.match(preview.warning, /may omit recent changes/);
    await assert.rejects(restoreStorageRecovery(memoryDir, preview), /explicit confirmation/);
    await assert.rejects(restoreStorageRecovery(memoryDir, { ...preview, warning: 'changed' }, { confirmed: true }), /stale or has been changed/);
    assert.equal(await readFile(file, 'utf8'), '{broken');
    const result = await restoreStorageRecovery(memoryDir, preview, { confirmed: true });
    assert.equal(result.status, 'restored');
    assert.deepEqual(await readJson(file), { version: 1 });
    assert.equal(await readFile(`${file}.damaged.${preview.primary_sha256}`, 'utf8'), '{broken');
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

test('initialization racing a first write preserves the winning record', async () => {
  await withTemporaryMemory(async memoryDir => {
    const file = path.join(memoryDir, 'candidate.json');
    let claimLock;
    const locked = new Promise(resolve => { claimLock = resolve; });
    let finishWrite;
    const ready = new Promise(resolve => { finishWrite = resolve; });
    const write = updateJson(file, {}, async () => {
      claimLock();
      await ready;
      return { name: 'Synthetic candidate' };
    });
    await locked;
    const initialize = initializeJson(file, { name: 'Default candidate' });
    finishWrite();
    assert.deepEqual(await initialize, await write);
    assert.deepEqual(await readJson(file), { name: 'Synthetic candidate' });
  });
});

test('appends and reads JSONL records in order', async () => {
  await withTemporaryMemory(async memoryDir => {
    const file = path.join(memoryDir, 'events.jsonl');
    await appendJsonl(file, { sequence: 1 });
    await appendJsonl(file, { sequence: 2 });
    assert.deepEqual(await readJsonl(file), [{ sequence: 1 }, { sequence: 2 }]);
    assert.equal(await readFile(`${file}.bak`, 'utf8'), '{"sequence":1}\n');
    assert.equal((await stat(file)).mode & 0o777, 0o600);
  });
});

test('appending to a valid final line without a newline preserves both records', async () => {
  await withTemporaryMemory(async memoryDir => {
    const file = path.join(memoryDir, 'events.jsonl');
    await writeFile(file, '{"sequence":1}');
    await appendJsonl(file, { sequence: 2 });
    assert.deepEqual(await readJsonl(file), [{ sequence: 1 }, { sequence: 2 }]);
  });
});

test('rejects non-serializable values without damaging existing storage', async () => {
  await withTemporaryMemory(async memoryDir => {
    const json = path.join(memoryDir, 'state.json');
    const log = path.join(memoryDir, 'events.jsonl');
    await writeJson(json, { version: 1 });
    await appendJsonl(log, { sequence: 1 });
    await assert.rejects(writeJson(json, undefined), /serializable/);
    await assert.rejects(updateJson(json, {}, () => undefined), /serializable/);
    await assert.rejects(appendJsonl(log, undefined), /serializable/);
    await assert.rejects(writeJson(json, { value: Number.NaN }), /serializable/);
    await assert.rejects(writeJson(json, { value: undefined }), /serializable/);
    await assert.rejects(appendJsonl(log, { value: Infinity }), /serializable/);
    assert.deepEqual(await readJson(json), { version: 1 });
    assert.deepEqual(await readJsonl(log), [{ sequence: 1 }]);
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

test('campaign Markdown backup can be restored only from a reviewed preview', async () => {
  await withTemporaryMemory(async memoryDir => {
    const name = `campaigns/campaign_${'a'.repeat(8)}-${'b'.repeat(4)}-4${'c'.repeat(3)}-8${'d'.repeat(3)}-${'e'.repeat(12)}/notes/plan.md`;
    const file = path.join(memoryDir, name);
    await writeMarkdown(file, '# Original');
    await writeMarkdown(file, '# Revised');
    const preview = await previewStorageRecovery(memoryDir, name);
    await assert.rejects(restoreStorageRecovery(memoryDir, preview), /explicit confirmation/);
    await restoreStorageRecovery(memoryDir, preview, { confirmed: true });
    assert.equal(await readMarkdown(file), '# Original\n');
    assert.equal(await readFile(`${file}.damaged.${preview.primary_sha256}`, 'utf8'), '# Revised\n');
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
