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
