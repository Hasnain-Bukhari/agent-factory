import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { getSecret, saveNonSecretSetting } from '../src/channel-runtime.mjs';
import { createTelegramClient, normalizeTelegramUpdate, pollTelegramOnce } from '../src/telegram.mjs';
import { getTransportCursor, transportStateFile } from '../src/transport.mjs';
import { createWhatsAppClient, normalizeWhatsAppBatch, pollWhatsAppOnce } from '../src/whatsapp.mjs';

async function memoryFixture(t) {
  const memoryDir = await mkdtemp(path.join(os.tmpdir(), 'interview-preparation-adapters-'));
  t.after(() => rm(memoryDir, { recursive: true, force: true }));
  return memoryDir;
}

test('Keychain helpers use the agent-specific service and separate account names', () => {
  const calls = [];
  const run = (binary, args) => {
    calls.push({ binary, args: [...args] });
    return 'stored-value\n';
  };
  assert.equal(getSecret('telegram-bot-token', { run }), 'stored-value');
  saveNonSecretSetting('telegram-owner-id', '42', { run });
  saveNonSecretSetting('whatsapp-creator-id', 'user:owner', { run });
  assert.ok(calls.every(call => call.binary === '/usr/bin/security'));
  assert.ok(calls.every(call => call.args.includes('interview-preparation-agent')));
  assert.deepEqual(calls.map(call => call.args[call.args.indexOf('-a') + 1]), [
    'telegram-bot-token', 'telegram-owner-id', 'whatsapp-creator-id'
  ]);
});

test('Telegram client uses official polling and send methods without leaking into other chats', async () => {
  const requests = [];
  const client = createTelegramClient({
    token: '123456:abcdefghijklmnopqrstuvwxyz_ABC',
    async fetchImpl(url, options) {
      requests.push({ url: String(url), body: JSON.parse(options.body) });
      if (String(url).endsWith('/getUpdates')) return new Response('{"ok":true,"result":[]}');
      return new Response('{"ok":true,"result":{"message_id":1}}');
    }
  });
  await client.getUpdates({ offset: '12', timeout: 0 });
  await client.sendText({ conversationId: '42', text: 'reply' });
  assert.match(requests[0].url, /\/getUpdates$/);
  assert.deepEqual(requests[0].body, { offset: 12, timeout: 0, allowed_updates: ['message'] });
  assert.match(requests[1].url, /\/sendMessage$/);
  assert.deepEqual(requests[1].body, { chat_id: '42', text: 'reply' });
});

test('Telegram normalization and polling enforce private owner routing and persist cursor', async t => {
  const memoryDir = await memoryFixture(t);
  const calls = [], replies = [];
  const updates = [
    { update_id: 4, message: { text: 'group', from: { id: 42 }, chat: { id: -1, type: 'group' } } },
    { update_id: 5, message: { text: 'intrusion', from: { id: 7 }, chat: { id: 7, type: 'private' } } },
    { update_id: 6, message: { text: 'owner', from: { id: 42 }, chat: { id: 42, type: 'private' } } }
  ];
  assert.equal(normalizeTelegramUpdate(updates[0]), null);
  const client = {
    async getUpdates() { return updates; },
    async sendText(reply) { replies.push(structuredClone(reply)); }
  };
  await pollTelegramOnce({
    client,
    ownerId: '42',
    memoryDir,
    agent: { async reply(text) { calls.push(text); return `answer:${text}`; } }
  });
  assert.deepEqual(calls, ['owner']);
  assert.deepEqual(replies, [{ channel: 'telegram', conversationId: '42', replyTo: '6', text: 'answer:owner' }]);
  assert.equal(await getTransportCursor(transportStateFile(memoryDir), 'telegram'), '7');
});

test('WhatsApp batch parsing preserves oversized offsets and filters unsupported messages', () => {
  const parsed = normalizeWhatsAppBatch({
    next_offset: '90071992547409930003',
    entry: [{ changes: [{ value: { messages: [
      { id: 'w1', from: 'user:owner', type: 'text', text: { body: 'hello' } },
      { id: 'w2', from: 'user:owner', type: 'image' }
    ] } }] }]
  });
  assert.equal(parsed.nextOffset, '90071992547409930003');
  assert.equal(parsed.messages.length, 1);
  assert.equal(parsed.messages[0].senderId, 'user:owner');
});

test('live adapter normalization does not fabricate a shared cross-channel idempotency key', () => {
  const telegram = normalizeTelegramUpdate({ update_id: 6, message: { text: 'Synthetic request', from: { id: 42 }, chat: { id: 42, type: 'private' } } });
  const whatsapp = normalizeWhatsAppBatch({ entry: [{ changes: [{ value: { messages: [
    { id: 'synthetic-w', from: 'user:owner', type: 'text', text: { body: 'Synthetic request' } }
  ] } }] }] }).messages[0];
  assert.equal(telegram.idempotencyKey, undefined);
  assert.equal(whatsapp.idempotencyKey, undefined);
});

test('WhatsApp client isolates bearer authentication and sends replies to the configured creator', async () => {
  const requests = [];
  const client = createWhatsAppClient({
    apiKey: 'synthetic-personal-agent-key',
    apiBase: 'https://example.test/agent/v1',
    async fetchImpl(url, options = {}) {
      requests.push({ url: String(url), options });
      if (String(url).includes('/updates')) return new Response('{"next_offset":90071992547409930004,"entry":[]}');
      return new Response('{}');
    }
  });
  const batch = await client.getUpdates({ offset: '90071992547409930003', timeout: 0 });
  assert.equal(batch.nextOffset, '90071992547409930004');
  await client.sendText({ conversationId: 'user:owner', replyTo: 'w1', text: 'reply' });
  assert.equal(requests[0].options.headers.authorization, 'Bearer synthetic-personal-agent-key');
  assert.match(requests[0].url, /offset=90071992547409930003/);
  assert.deepEqual(JSON.parse(requests[1].options.body), {
    messaging_product: 'whatsapp',
    to: 'user:owner',
    type: 'text',
    text: { body: 'reply' },
    context: { message_id: 'w1' }
  });
});

test('WhatsApp polling rejects a different creator before interpretation and keeps the exact cursor', async t => {
  const memoryDir = await memoryFixture(t);
  const calls = [], replies = [];
  const client = {
    async getUpdates() {
      return {
        nextOffset: '90071992547409930005',
        messages: [
          { channel: 'whatsapp', messageId: 'w1', senderId: 'user:intruder', conversationId: 'user:intruder', conversationType: 'private', text: 'intrusion' },
          { channel: 'whatsapp', messageId: 'w2', senderId: 'user:owner', conversationId: 'user:owner', conversationType: 'private', text: 'owner' }
        ]
      };
    },
    async sendText(reply) { replies.push(structuredClone(reply)); }
  };
  await pollWhatsAppOnce({
    client,
    creatorId: 'user:owner',
    memoryDir,
    agent: { async reply(text) { calls.push(text); return `answer:${text}`; } }
  });
  assert.deepEqual(calls, ['owner']);
  assert.equal(replies.length, 1);
  assert.equal(replies[0].conversationId, 'user:owner');
  assert.equal(await getTransportCursor(transportStateFile(memoryDir), 'whatsapp'), '90071992547409930005');
});

test('adapter failures do not advance cursors or report false success', async t => {
  const memoryDir = await memoryFixture(t);
  await assert.rejects(pollTelegramOnce({
    client: { async getUpdates() { throw new Error('poll failed'); } },
    ownerId: '42',
    memoryDir,
    agent: { async reply() { return 'unused'; } }
  }), /poll failed/);
  assert.equal(await getTransportCursor(transportStateFile(memoryDir), 'telegram'), null);
});
