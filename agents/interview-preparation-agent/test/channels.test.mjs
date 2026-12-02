import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createChannelBoundary } from '../src/channel.mjs';
import {
  getTransportCursor,
  readTransportState,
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
