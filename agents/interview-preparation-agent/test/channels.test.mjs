import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createChannelBoundary } from '../src/channel.mjs';
import {
  getTransportCursor,
  previewTransportRecovery,
  readTransportState,
  restoreTransportRecovery,
  setTransportCursor,
  transportStateFile
} from '../src/transport.mjs';

async function memoryFixture(t) {
  const memoryDir = await mkdtemp(path.join(os.tmpdir(), 'interview-preparation-channels-'));
  t.after(() => rm(memoryDir, { recursive: true, force: true }));
  return memoryDir;
}

function envelope(channel, overrides = {}) {
  const owner = channel === 'telegram' ? '42' : 'user:owner';
  return {
    channel,
    messageId: `${channel}-1`,
    senderId: owner,
    conversationId: owner,
    conversationType: 'private',
    text: 'How should I prepare?',
    ...overrides
  };
}

function boundary({ channel, memoryDir, calls, replies, agent } = {}) {
  const ownerId = channel === 'telegram' ? '42' : 'user:owner';
  return createChannelBoundary({
    channel,
    ownerId,
    memoryDir,
    agent: agent || { async reply(text) { calls.push(text); return `reply:${text}`; } },
    async sendReply(reply) { replies.push(structuredClone(reply)); }
  });
}

test('rejects group, public, malformed, unauthorized, and wrong-channel envelopes before interpretation', async t => {
  const memoryDir = await memoryFixture(t);
  const calls = [], replies = [];
  const telegram = boundary({ channel: 'telegram', memoryDir, calls, replies });

  assert.deepEqual(await telegram(envelope('telegram', { conversationType: 'group' })), { accepted: false, reason: 'invalid_envelope' });
  assert.deepEqual(await telegram(envelope('telegram', { conversationType: 'public' })), { accepted: false, reason: 'invalid_envelope' });
  assert.deepEqual(await telegram(envelope('telegram', { text: '' })), { accepted: false, reason: 'invalid_envelope' });
  assert.deepEqual(await telegram(envelope('telegram', { senderId: '7' })), { accepted: false, reason: 'unauthorized' });
  assert.deepEqual(await telegram(envelope('telegram', { conversationId: '7' })), { accepted: false, reason: 'unauthorized' });
  assert.deepEqual(await telegram(envelope('whatsapp')), { accepted: false, reason: 'wrong_channel' });
  assert.deepEqual(calls, []);
  assert.deepEqual(replies, []);
});

test('routes a Telegram reply only through the originating private conversation and rejects replay', async t => {
  const memoryDir = await memoryFixture(t);
  const calls = [], replies = [];
  const telegram = boundary({ channel: 'telegram', memoryDir, calls, replies });
  const message = envelope('telegram');

  assert.deepEqual(await telegram(message), { accepted: true, status: 'processed' });
  assert.deepEqual(await telegram(message), { accepted: false, reason: 'replay' });
  assert.deepEqual(calls, ['How should I prepare?']);
  assert.deepEqual(replies, [{
    channel: 'telegram',
    conversationId: '42',
    replyTo: 'telegram-1',
    text: 'reply:How should I prepare?'
  }]);
});

test('keeps Telegram and WhatsApp state separate while deduplicating an explicit logical request', async t => {
  const memoryDir = await memoryFixture(t);
  const calls = [], telegramReplies = [], whatsappReplies = [];
  const telegram = boundary({ channel: 'telegram', memoryDir, calls, replies: telegramReplies });
  const whatsapp = boundary({ channel: 'whatsapp', memoryDir, calls, replies: whatsappReplies });
  const idempotencyKey = 'request-shared-1';

  assert.deepEqual(await telegram(envelope('telegram', { idempotencyKey })), { accepted: true, status: 'processed' });
  assert.deepEqual(
    await whatsapp(envelope('whatsapp', { messageId: 'whatsapp-9', idempotencyKey })),
    { accepted: false, reason: 'duplicate_logical_request' }
  );
  assert.equal(calls.length, 1);
  assert.equal(telegramReplies.length, 1);
  assert.equal(whatsappReplies.length, 0);

  const state = await readTransportState(transportStateFile(memoryDir));
  assert.equal(state.channels.telegram.messages['telegram-1'].status, 'processed');
  assert.equal(state.channels.whatsapp.messages['whatsapp-9'], undefined);
  assert.equal(state.logical_requests[idempotencyKey].channel, 'telegram');
});

test('validates owner-supplied request keys before interpretation or claiming', async t => {
  const memoryDir = await memoryFixture(t);
  const calls = [], replies = [];
  const telegram = boundary({ channel: 'telegram', memoryDir, calls, replies });
  for (const [index, text] of ['[request:] hello', '[request:bad/key] hello', '[request:key]', '[request key] hello', `[request:${'a'.repeat(81)}] hello`].entries()) {
    assert.deepEqual(await telegram(envelope('telegram', { messageId: `invalid-${index}`, text })), { accepted: false, reason: 'invalid_request_key' });
  }
  assert.deepEqual(await telegram(envelope('telegram', { messageId: 'intruder-key', senderId: '7', text: '[request:valid] hello' })), { accepted: false, reason: 'unauthorized' });
  assert.deepEqual(await telegram(envelope('telegram', { messageId: 'valid-key', text: '[request:valid] hello' })), { accepted: true, status: 'processed' });
  assert.deepEqual(calls, ['hello']);
  assert.equal(replies[0].text, 'reply:hello');
  const state = await readTransportState(transportStateFile(memoryDir));
  assert.ok(state.logical_requests['owner-request:valid']);
  assert.equal(state.channels.telegram.messages['intruder-key'], undefined);
  assert.equal(state.channels.telegram.messages['invalid-0'], undefined);
});

test('preserves large cursors exactly and namespaces them by channel', async t => {
  const memoryDir = await memoryFixture(t);
  const file = transportStateFile(memoryDir);
  await setTransportCursor(file, 'telegram', 41);
  await setTransportCursor(file, 'whatsapp', '90071992547409930003');
  assert.equal(await getTransportCursor(file, 'telegram'), '41');
  assert.equal(await getTransportCursor(file, 'whatsapp'), '90071992547409930003');
});

test('reports agent failure honestly and blocks automatic replay', async t => {
  const memoryDir = await memoryFixture(t);
  const calls = [], replies = [];
  const telegram = boundary({
    channel: 'telegram',
    memoryDir,
    calls,
    replies,
    agent: { async reply() { calls.push('called'); throw new Error('provider failed'); } }
  });
  const message = envelope('telegram');
  assert.deepEqual(await telegram(message), { accepted: true, status: 'failed_reply_sent' });
  assert.match(replies[0].text, /Nothing was reported as completed/);
  assert.deepEqual(await telegram(message), { accepted: false, reason: 'replay' });
  assert.equal(calls.length, 1);
});

test('records uncertain delivery without claiming success', async t => {
  const memoryDir = await memoryFixture(t);
  const handler = createChannelBoundary({
    channel: 'whatsapp',
    ownerId: 'user:owner',
    memoryDir,
    agent: { async reply() { return 'answer'; } },
    async sendReply() { throw new Error('delivery failed'); }
  });
  await assert.rejects(handler(envelope('whatsapp')), /delivery failed/);
  const state = await readTransportState(transportStateFile(memoryDir));
  assert.equal(state.channels.whatsapp.messages['whatsapp-1'].status, 'delivery_failed');
});

test('retains a shared key after uncertain delivery and blocks cross-channel retry', async t => {
  const memoryDir = await memoryFixture(t);
  let calls = 0;
  const failing = createChannelBoundary({ channel: 'telegram', ownerId: '42', memoryDir,
    agent: { async reply() { calls++; return 'Synthetic response'; } },
    async sendReply() { throw new Error('Synthetic uncertain delivery'); } });
  await assert.rejects(failing(envelope('telegram', { text: '[request:uncertain] Synthetic question' })), /uncertain delivery/);
  const replies = [];
  const restarted = boundary({ channel: 'whatsapp', memoryDir, calls: [], replies });
  assert.deepEqual(await restarted(envelope('whatsapp', { text: '[request:uncertain] Synthetic question' })), { accepted: false, reason: 'duplicate_logical_request' });
  assert.equal(calls, 1);
  assert.deepEqual(replies, []);
  const state = await readTransportState(transportStateFile(memoryDir));
  assert.equal(state.logical_requests['owner-request:uncertain'].status, 'delivery_failed');
});

test('transport corruption fails closed until an exact reviewed backup restoration is confirmed', async t => {
  const memoryDir = await memoryFixture(t);
  const calls = [], replies = [];
  const telegram = boundary({ channel: 'telegram', memoryDir, calls, replies });
  await telegram(envelope('telegram', { messageId: 'first', text: '[request:first] one' }));
  await telegram(envelope('telegram', { messageId: 'second', text: '[request:second] two' }));
  const file = transportStateFile(memoryDir);
  await writeFile(file, '{corrupt', 'utf8');
  await assert.rejects(telegram(envelope('telegram', { messageId: 'third' })), /automatic rollback is disabled/);
  assert.deepEqual(calls, ['one', 'two']);
  assert.equal(await readFile(file, 'utf8'), '{corrupt');
  const preview = await previewTransportRecovery(file);
  assert.match(preview.warning, /omit recent/);
  await assert.rejects(restoreTransportRecovery(file, preview), /explicit confirmation/);
  await writeFile(file, '{changed', 'utf8');
  await assert.rejects(restoreTransportRecovery(file, preview, { confirmed: true }), /stale or has been changed/);
  const fresh = await previewTransportRecovery(file);
  const restored = await restoreTransportRecovery(file, fresh, { confirmed: true });
  assert.equal(restored.status, 'restored');
  assert.equal(await readFile(restored.preserved_primary, 'utf8'), '{changed');
  assert.ok((await readTransportState(file)).channels.telegram.messages.first);
  await assert.rejects(previewTransportRecovery(file), /recovery is not needed/);
});

test('missing or structurally invalid replay state fails closed when a backup exists', async t => {
  const memoryDir = await memoryFixture(t);
  const file = transportStateFile(memoryDir);
  await setTransportCursor(file, 'telegram', '1');
  await setTransportCursor(file, 'telegram', '2');
  await rm(file);
  await assert.rejects(getTransportCursor(file, 'telegram'), /automatic rollback is disabled/);
  const preview = await previewTransportRecovery(file);
  assert.equal(preview.primary_sha256, null);
  await restoreTransportRecovery(file, preview, { confirmed: true });
  assert.equal(await getTransportCursor(file, 'telegram'), '1');
  await writeFile(file, '{"version":1}', 'utf8');
  await assert.rejects(readTransportState(file), /Invalid transport state/);
  const malformedPreview = await previewTransportRecovery(file);
  await writeFile(`${file}.bak`, '{bad', 'utf8');
  await assert.rejects(restoreTransportRecovery(file, malformedPreview, { confirmed: true }), /backup is invalid/);
  assert.equal(await readFile(file, 'utf8'), '{"version":1}');
});
