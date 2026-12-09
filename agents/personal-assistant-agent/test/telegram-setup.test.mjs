import assert from 'node:assert/strict';
import { test } from 'node:test';
import { runChannelSetup } from '../src/channel-setup.mjs';
import { channelLinkCode, createTelegramClient } from '../src/channels.mjs';

const token = '123456:synthetic-bot-token';
const owner = 123456789;
const now = 1796832000;
const update = (updateId, text, extra) => ({ update_id: updateId, message: { message_id: updateId, date: now,
  from: { id: owner, is_bot: false }, chat: { id: owner, type: 'private' }, text, ...extra } });
const ok = result => Response.json({ ok: true, result });

function fixture(respond, { webhook = { url: '' }, ...overrides } = {}) {
  const output = [];
  const saves = [];
  const calls = [];
  const options = {
    linkState: () => 'missing', readKey: () => token, saveBinding: binding => saves.push(binding),
    report: line => output.push(line), clock: () => now * 1000, wait: async () => {}, ...overrides,
    async fetchImpl(input, request) {
      const url = new URL(input);
      assert.equal(url.origin, 'https://api.telegram.org');
      assert.equal(request.redirect, 'error');
      const method = url.pathname.split('/').at(-1);
      assert.equal(url.pathname, `/bot${token}/${method}`);
      calls.push(method);
      if (method === 'getWebhookInfo') {
        assert.deepEqual(JSON.parse(request.body), {});
        return ok(webhook);
      }
      assert.equal(method, 'getUpdates');
      assert.deepEqual(JSON.parse(request.body), { timeout: 0 });
      await Promise.resolve();
      return respond(output.find(line => channelLinkCode.test(line)), calls.length - 1);
    }
  };
  return { output, saves, calls, options };
}

test('Telegram setup pairs the private sender without acknowledging or reconfiguring Telegram updates', async () => {
  const f = fixture((code, poll) => {
    assert.match(code, channelLinkCode);
    if (poll === 1) return ok([
      update(1, 'Link PA ' + '4'.repeat(32)),
      update(2, code, { date: now - 1 }),
      update(3, code, { date: now + 60 }),
      update(4, code, { chat: { type: 'group', id: owner } }),
      update(5, code, { chat: { type: 'private', id: owner + 1 } }),
      update(6, code, { forward_origin: { type: 'user' } }),
      update(7, code, { forward_date: now }),
      update(8, code, { from: { id: owner, is_bot: true } }),
      update(9, code, { via_bot: { id: owner + 1, is_bot: true } }),
      update(10, code, { business_connection_id: 'fixture' }),
      { update_id: 11, edited_message: update(11, code).message }
    ]);
    return ok([update(12, code)]);
  });
  await runChannelSetup('telegram', f.options);
  assert.deepEqual(f.calls, ['getWebhookInfo', 'getUpdates', 'getUpdates']);
  assert.deepEqual(f.saves, [{ owner: String(owner), credential: token }]);
  assert.match(f.output.at(-1), /Private Telegram link verified and saved/);
  assert.ok(f.output.every(line => !line.includes(token) && !line.includes(String(owner))));
});

test('Telegram setup preserves established links and stops at a webhook or polling conflict', async () => {
  const existing = fixture(() => assert.fail('Already linked'), { linkState: () => 'linked', readKey: () => assert.fail('Already linked') });
  await runChannelSetup('telegram', existing.options);
  assert.deepEqual(existing.calls, []);
  assert.deepEqual(existing.saves, []);

  const webhook = fixture(() => assert.fail('Do not poll with a webhook'), { webhook: { url: 'https://fixture.invalid/hook' } });
  await assert.rejects(runChannelSetup('telegram', webhook.options), /already has a webhook/);
  assert.deepEqual(webhook.calls, ['getWebhookInfo']);
  assert.deepEqual(webhook.saves, []);

  const conflict = fixture(() => new Response(token, { status: 409 }));
  await assert.rejects(runChannelSetup('telegram', conflict.options), error => {
    assert.match(error.message, /already has a poller/);
    assert.ok(!error.message.includes(token));
    return true;
  });
  assert.deepEqual(conflict.calls, ['getWebhookInfo', 'getUpdates']);
  assert.deepEqual(conflict.saves, []);
});

test('Telegram setup rejects conflicting sender claims and codes replayed from another attempt', async () => {
  const other = owner + 1;
  const conflicting = fixture(code => ok([update(1, code), update(2, code, {
    chat: { id: other, type: 'private' }, from: { id: other, is_bot: false }
  })]));
  await assert.rejects(runChannelSetup('telegram', conflicting.options), /conflicting sender identities/);
  assert.deepEqual(conflicting.saves, []);

  const expired = new AbortController();
  const previousCode = conflicting.output.find(line => channelLinkCode.test(line));
  const replay = fixture(() => ok([update(1, previousCode)]), { signal: expired.signal, wait: async () => expired.abort() });
  await assert.rejects(runChannelSetup('telegram', replay.options), /No matching private Telegram message/);
  assert.deepEqual(replay.saves, []);
});

test('Telegram runtime ignores pairing codes and keeps ordinary update cursors', async () => {
  const client = createTelegramClient({ credential: token, fetchImpl: async (_url, request) => {
    assert.deepEqual(JSON.parse(request.body), { offset: 5, timeout: 20, allowed_updates: ['message', 'callback_query'] });
    return ok([update(5, 'Link PA ' + 'd'.repeat(32)), update(6, 'Show my tasks')]);
  } });
  const batch = await client.poll(5);
  assert.equal(batch.cursor, 7);
  assert.deepEqual(batch.messages.map(message => message.text), ['Show my tasks']);
});
