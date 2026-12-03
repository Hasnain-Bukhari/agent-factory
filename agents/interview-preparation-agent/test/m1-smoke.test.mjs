import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { createInterviewPreparationAgent } from '../src/agent.mjs';
import { createChannelBoundary } from '../src/channel.mjs';
import { createCodexProvider } from '../src/model.mjs';
import { DEFAULT_AGENT_NAME } from '../src/profile.mjs';
import { normalizeTelegramUpdate } from '../src/telegram.mjs';
import { normalizeWhatsAppBatch } from '../src/whatsapp.mjs';

const agentDir = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

function envelope(channel, messageId, text, idempotencyKey = null) {
  const owner = channel === 'telegram' ? '42' : 'user:owner';
  return {
    channel,
    messageId,
    senderId: owner,
    conversationId: owner,
    conversationType: 'private',
    text,
    idempotencyKey
  };
}

test('M1 standalone foundation works across local, restart, failure, and optional channel modes', async t => {
  const memoryDir = await mkdtemp(path.join(os.tmpdir(), 'interview-preparation-m1-smoke-'));
  t.after(() => rm(memoryDir, { recursive: true, force: true }));
  const modelCalls = [];
  const provider = {
    async answerGeneralQuestion(request) {
      modelCalls.push(structuredClone(request));
      return 'Clarify requirements, state assumptions, then compare trade-offs.';
    }
  };

  // Local and no-channel operation.
  const agent = await createInterviewPreparationAgent({ agentDir, memoryDir, provider });
  assert.equal((await agent.getProfile()).agent_name, DEFAULT_AGENT_NAME);
  const profileFile = path.join(memoryDir, 'profile.json');
  const beforeQuestion = await readFile(profileFile, 'utf8');
  assert.equal(
    await agent.reply('How should I start a system design answer?'),
    'Clarify requirements, state assumptions, then compare trade-offs.'
  );
  assert.equal(await readFile(profileFile, 'utf8'), beforeQuestion);
  assert.equal(modelCalls.length, 1);

  // Conversational rename, persistence across restart, and reset.
  assert.equal(await agent.reply('Set your name to Interview Coach.'), 'My name is now Interview Coach.');
  const restarted = await createInterviewPreparationAgent({ agentDir, memoryDir, provider });
  assert.equal(await restarted.reply('Who are you?'), 'I’m Interview Coach, your interview-preparation companion.');
  assert.equal(await restarted.reply('Reset your name.'), `My name is now ${DEFAULT_AGENT_NAME}.`);

  // Telegram-only and WhatsApp-only origin routing.
  const telegramReplies = [];
  const whatsappReplies = [];
  const telegram = createChannelBoundary({
    channel: 'telegram',
    ownerId: '42',
    memoryDir,
    agent: restarted,
    async sendReply(reply) { telegramReplies.push(structuredClone(reply)); }
  });
  const whatsapp = createChannelBoundary({
    channel: 'whatsapp',
    ownerId: 'user:owner',
    memoryDir,
    agent: restarted,
    async sendReply(reply) { whatsappReplies.push(structuredClone(reply)); }
  });
  assert.equal((await telegram(envelope('telegram', 't-1', 'How do I communicate trade-offs?'))).status, 'processed');
  assert.equal((await whatsapp(envelope('whatsapp', 'w-1', 'How do I clarify requirements?'))).status, 'processed');
  assert.equal(telegramReplies[0].channel, 'telegram');
  assert.equal(telegramReplies[0].conversationId, '42');
  assert.equal(whatsappReplies[0].channel, 'whatsapp');
  assert.equal(whatsappReplies[0].conversationId, 'user:owner');

  // Dual-channel replay and explicit logical-request idempotency.
  assert.deepEqual(await telegram(envelope('telegram', 't-1', 'replay')), { accepted: false, reason: 'replay' });
  assert.equal((await telegram(envelope('telegram', 't-2', 'shared request', 'shared-1'))).status, 'processed');
  assert.deepEqual(
    await whatsapp(envelope('whatsapp', 'w-2', 'shared request', 'shared-1')),
    { accepted: false, reason: 'duplicate_logical_request' }
  );

  // Provider failure and invalid output cannot produce a false-success reply.
  const invalidProvider = createCodexProvider({ agentDir, async runner() { return '{"response":"","unexpected":true}'; } });
  const failingAgent = await createInterviewPreparationAgent({ agentDir, memoryDir, provider: invalidProvider });
  const failureReplies = [];
  const failureBoundary = createChannelBoundary({
    channel: 'telegram',
    ownerId: '42',
    memoryDir,
    agent: failingAgent,
    async sendReply(reply) { failureReplies.push(structuredClone(reply)); }
  });
  assert.deepEqual(
    await failureBoundary(envelope('telegram', 't-failure', 'Give me guidance')),
    { accepted: true, status: 'failed_reply_sent' }
  );
  assert.match(failureReplies[0].text, /Nothing was reported as completed/);
  assert.deepEqual(
    await failureBoundary(envelope('telegram', 't-failure', 'retry')),
    { accepted: false, reason: 'replay' }
  );
});

test('concurrent explicit cross-channel keys allow only one real identity mutation, including after restart', async t => {
  const memoryDir = await mkdtemp(path.join(os.tmpdir(), 'interview-preparation-m7-channels-'));
  t.after(() => rm(memoryDir, { recursive: true, force: true }));
  const provider = { async answerGeneralQuestion() { return 'Synthetic answer.'; } };
  const agent = await createInterviewPreparationAgent({ agentDir, memoryDir, provider });
  let calls = 0;
  const domain = { async reply(message) { calls++; return agent.reply(message); } };
  const telegramReplies = [], whatsappReplies = [];
  const telegram = createChannelBoundary({ channel: 'telegram', ownerId: '42', memoryDir, agent: domain, async sendReply(reply) { telegramReplies.push(reply); } });
  const whatsapp = createChannelBoundary({ channel: 'whatsapp', ownerId: 'user:owner', memoryDir, agent: domain, async sendReply(reply) { whatsappReplies.push(reply); } });
  const message = '[request:synthetic-shared] Call yourself Synthetic Coach.';
  const telegramMessage = normalizeTelegramUpdate({ update_id: 701, message: { text: message, from: { id: 42 }, chat: { id: 42, type: 'private' } } });
  const whatsappMessage = normalizeWhatsAppBatch({ entry: [{ changes: [{ value: { messages: [{ id: 'synthetic-w1', from: 'user:owner', type: 'text', text: { body: message } }] } }] }] }).messages[0];
  const results = await Promise.all([
    telegram(telegramMessage),
    whatsapp(whatsappMessage)
  ]);
  assert.equal(results.filter(item => item.status === 'processed').length, 1);
  assert.equal(results.filter(item => item.reason === 'duplicate_logical_request').length, 1);
  assert.equal(calls, 1);
  assert.equal(telegramReplies.length + whatsappReplies.length, 1);
  const restarted = await createInterviewPreparationAgent({ agentDir, memoryDir, provider });
  assert.equal((await restarted.getProfile()).agent_name, 'Synthetic Coach');
  const restartedBoundary = createChannelBoundary({ channel: 'telegram', ownerId: '42', memoryDir, agent: restarted, async sendReply() { assert.fail('A duplicate must not send a second reply.'); } });
  assert.equal((await restartedBoundary(envelope('telegram', 'synthetic-t2', message))).reason, 'duplicate_logical_request');
});

test('concurrent identical cross-channel renames deduplicate without an owner key', async t => {
  const memoryDir = await mkdtemp(path.join(os.tmpdir(), 'interview-preparation-auto-identity-'));
  t.after(() => rm(memoryDir, { recursive: true, force: true }));
  const agent = await createInterviewPreparationAgent({ agentDir, memoryDir,
    provider: { async answerGeneralQuestion() { return 'Synthetic answer.'; } } });
  let mutations = 0;
  const domain = { async reply(message) { mutations++; return agent.reply(message); } };
  const replies = [];
  const telegram = createChannelBoundary({ channel: 'telegram', ownerId: '42', memoryDir, agent: domain,
    async sendReply(reply) { replies.push(reply); } });
  const whatsapp = createChannelBoundary({ channel: 'whatsapp', ownerId: 'user:owner', memoryDir, agent: domain,
    async sendReply(reply) { replies.push(reply); } });
  const results = await Promise.all([
    telegram(envelope('telegram', 'auto-t1', 'Call yourself Synthetic Coach.')),
    whatsapp(envelope('whatsapp', 'auto-w1', 'Set your name to Synthetic Coach.'))
  ]);
  assert.equal(results.filter(item => item.status === 'processed').length, 1);
  assert.equal(results.filter(item => item.reason === 'duplicate_logical_request').length, 1);
  assert.equal(mutations, 1);
  assert.equal(replies.length, 1);
  assert.equal((await agent.getProfile()).agent_name, 'Synthetic Coach');
});
