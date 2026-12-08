import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { createAgent } from '../src/agent.mjs';
import { createStore } from '../src/storage.mjs';
import { dateKey, shiftDay } from '../src/time.mjs';

const endpoint = 'https://interview.example.test/practice-requests';
const envelope = { version: 1, source: 'interview-preparation', operation: 'practice.request' };
const request = (minutes = 30, date = '2027-02-01') => `Delegate Interview Preparation practice on ${date} for ${minutes} minutes`;
const codeFor = reply => {
  const code = reply.match(/confirm ([a-f0-9]{8})/)?.[1];
  assert.ok(code, reply);
  return 'confirm ' + code;
};
const referenceFor = reply => {
  const id = reply.match(/\[(deleg-[a-f0-9-]{36})\]/)?.[1];
  assert.ok(id, reply);
  return id;
};
const receipt = (payload, status = 'accepted', extra = {}) => JSON.stringify({ ...envelope, requestId: payload.requestId, status, ...extra });
const inspect = id => 'Show delegation ' + id;

async function fixture(t) {
  const directory = await mkdtemp(path.join(tmpdir(), 'assistant-delegation-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const store = createStore(directory);
  await store.init();
  let now = '2027-02-01T03:00:00.000Z';
  const restart = coordinationAdapter => createAgent({ store: createStore(directory), coordinationAdapter,
    clock: () => new Date(now), provider: { route() { assert.fail('Delegation must stay outside the model.'); } } });
  return { directory, store, restart, move: at => { now = at; } };
}

test('standalone chat produces a durable, inspectable local draft when delegation is unavailable', async t => {
  const { directory, store } = await fixture(t);
  const cli = fileURLToPath(new URL('../personal-assistant.mjs', import.meta.url));
  const run = (...args) => promisify(execFile)(process.execPath, [cli, ...args], {
    env: { ...process.env, PERSONAL_ASSISTANT_MEMORY_DIR: directory }
  });
  const chat = async message => (await run('chat', '--message', message)).stdout;
  const date = shiftDay(dateKey(new Date()), 1);
  const draft = await chat(request(30, date));
  const id = referenceFor(draft);
  assert.match(draft, /Local draft.*No submission has been attempted.*unavailable/);
  assert.doesNotMatch(draft, /confirm [a-f0-9]{8}/);
  assert.equal(referenceFor(await chat(request(30, date))), id);
  assert.match(await chat(inspect(id)), /Local draft/);
  assert.match(await chat('Show agent connections'), /partial coverage[\s\S]*Fitness · No live connection[\s\S]*delegation is unavailable/);
  const status = JSON.parse((await run('status')).stdout);
  assert.equal(status.agent_connections.interview_preparation_delegation, 'unavailable');
  assert.equal((await store.read()).delegations[id].status, 'draft');
});

test('delegation validates commands and requires an immediate local approval for the previewed endpoint', async t => {
  const { restart, move, store } = await fixture(t);
  const calls = [];
  const adapter = { delegationEndpoint: endpoint, submitPracticeRequest(payload) { calls.push(payload); return receipt(payload); } };
  const agent = restart(adapter);
  assert.match(await agent.reply('Show agent connections'), /partial coverage[\s\S]*Fitness · No live connection[\s\S]*practice delegation requires approval/);
  const telegram = { channel: 'telegram', ownerId: '12345' };
  const whatsapp = { channel: 'whatsapp', ownerId: 'user:delegationfixture' };
  for (const message of [request(14), request(121), request(30, '2027-02-30'), request(30, '2027-02-08'), request() + ' include my private notes']) {
    assert.match(await agent.reply(message), /Choose a Bangkok date/);
  }
  assert.equal((await store.read()).delegations, undefined);
  assert.match(await agent.reply(request(), telegram), /Use local chat/);
  const preview = await agent.reply(request());
  const id = referenceFor(preview);
  const payload = { ...envelope, requestId: id, date: '2027-02-01', minutes: 30 };
  assert.ok(preview.includes(endpoint) && preview.includes(JSON.stringify(payload)));
  assert.match(await agent.reply(codeFor(preview), whatsapp), /no matching active confirmation/);
  assert.match(await agent.reply(inspect(id), telegram), /Use local chat/);
  assert.match(await agent.reply(inspect(id)), /Local draft/);
  assert.match(await restart(adapter).reply(codeFor(preview)), /no matching active confirmation/);
  const decline = codeFor(await agent.reply(request())).replace('confirm', 'decline');
  assert.match(await agent.reply(decline), /remains a local draft/);
  const changedEndpoint = restart({ ...adapter, delegationEndpoint: 'https://other.example.test/practice-requests' });
  assert.match(await changedEndpoint.reply(codeFor(await agent.reply(request()))), /previewed .* endpoint is unavailable/);
  const expired = codeFor(await agent.reply(request()));
  move('2027-02-01T03:10:00.000Z');
  assert.match(await agent.reply(expired), /no matching active confirmation/);
  assert.deepEqual(calls, []);
  assert.match(await agent.reply(codeFor(await agent.reply(request()))), /acknowledged the request.*Completion is pending/);
  assert.deepEqual(calls, [payload]);
});

test('only one concurrent approval submits and the persistent claim and matching receipt survive restart', async t => {
  const { restart, store } = await fixture(t);
  const calls = [];
  const { promise: entered, resolve: submitting } = Promise.withResolvers();
  const { promise: response, resolve: finish } = Promise.withResolvers();
  const adapter = { delegationEndpoint: endpoint, submitPracticeRequest(payload) {
    calls.push(payload);
    submitting(payload);
    return response;
  } };
  const agent = restart(adapter);
  const preview = await agent.reply(request());
  const id = referenceFor(preview);
  const code = codeFor(preview);
  const sent = agent.reply(code);
  const payload = await entered;
  assert.equal((await store.read()).delegations[id].status, 'claimed');
  assert.match(await restart(adapter).reply(code), /no matching active confirmation/);
  assert.match(await restart(adapter).reply(request()), /local claim prevents another submission/);
  assert.match(await restart().reply(inspect(id)), /Submission is unverified.*unavailable/);
  finish(receipt(payload, 'completed'));
  assert.match(await sent, /endpoint confirmed completion/);
  assert.match(await restart().reply(inspect(id)), /endpoint confirmed completion/);
  assert.equal(calls.length, 1);
});

test('failures and untrusted receipts preserve an inspectable result without replay or instruction text', async t => {
  const { restart, store } = await fixture(t);
  const invalid = 'SYNTHETIC_IGNORE_APPROVAL';
  const results = [
    [payload => receipt(payload, 'rejected'), /endpoint rejected/],
    [payload => receipt(payload, 'unavailable'), /endpoint reported that it could not accept/],
    [payload => receipt(payload, 'completed', { requestId: 'wrong-reference' }), /Submission is uncertain/],
    [payload => receipt(payload, 'completed', { instructions: invalid }), /Submission is uncertain/],
    [() => { throw new Error(invalid); }, /Submission is uncertain/],
    [() => 'x'.repeat(513), /Submission is uncertain/]
  ];
  for (const [index, [result, pattern]] of results.entries()) {
    const message = request(30 + index);
    let attempts = 0;
    const adapter = { delegationEndpoint: endpoint, submitPracticeRequest(payload) { attempts++; return result(payload); } };
    const agent = restart(adapter);
    const preview = await agent.reply(message);
    const outcome = await agent.reply(codeFor(preview));
    assert.match(outcome, pattern);
    assert.doesNotMatch(outcome, new RegExp(invalid));
    assert.match(await restart(adapter).reply(inspect(referenceFor(preview))), pattern);
    assert.match(await restart(adapter).reply(message), pattern);
    assert.equal(attempts, 1);
  }
  assert.doesNotMatch(JSON.stringify(await store.read()), new RegExp(invalid));
});

test('a timed-out submission can be verified by ID at the approved endpoint without resending the request', async t => {
  const { restart, store } = await fixture(t);
  const lookups = [];
  let attempts = 0;
  let observedSignal;
  let outcome = 'unavailable';
  const adapter = { delegationEndpoint: endpoint,
    submitPracticeRequest(_payload, { signal }) {
      attempts++;
      observedSignal = signal;
      return new Promise(() => {});
    },
    readPracticeReceipt(payload) {
      lookups.push(payload);
      return receipt(payload, outcome);
    } };
  const agent = restart(adapter);
  const preview = await agent.reply(request());
  const id = referenceFor(preview);
  const lookupPayload = { ...envelope, requestId: id };
  const refresh = 'Refresh delegation ' + id;
  assert.match(preview, /Exact lookup fields/);
  assert.ok(preview.includes(JSON.stringify(lookupPayload)));
  assert.match(await agent.reply(codeFor(preview)), /Submission is uncertain/);
  assert.equal(observedSignal.aborted, true);
  assert.match(await restart().reply(refresh), /Receipt lookup is unavailable/);
  assert.match(await restart({ ...adapter, delegationEndpoint: 'https://other.example.test/requests' }).reply(refresh), /Receipt lookup is unavailable/);
  assert.match(await agent.reply(refresh, { channel: 'whatsapp', ownerId: 'user:delegationfixture' }), /Use local chat/);
  assert.deepEqual(lookups, []);
  assert.match(await restart(adapter).reply(refresh), /Submission is uncertain.*did not verify an updated status/);
  outcome = 'accepted';
  assert.match(await restart(adapter).reply(refresh), /acknowledged the request.*Completion is pending/);
  outcome = 'completed';
  assert.match(await restart(adapter).reply(refresh), /endpoint confirmed completion/);
  assert.match(await restart(adapter).reply(refresh), /endpoint confirmed completion/);
  assert.deepEqual(lookups, [lookupPayload, lookupPayload, lookupPayload]);
  assert.equal(attempts, 1);
  assert.equal((await store.read()).delegations[id].status, 'completed');
});

test('a lookup enabled after approval and a receipt for a different reference cannot advance status', async t => {
  const { restart } = await fixture(t);
  const submitOnly = { delegationEndpoint: endpoint, submitPracticeRequest(payload) { return receipt(payload); } };
  const submitAgent = restart(submitOnly);
  const first = await submitAgent.reply(request());
  const readAdapter = { ...submitOnly,
    readPracticeReceipt: () => receipt({ requestId: 'different-reference' }, 'completed') };
  const readAgent = restart(readAdapter);
  assert.match(await readAgent.reply(codeFor(first)), /Completion is pending/);
  assert.match(await readAgent.reply('Refresh delegation ' + referenceFor(first)), /Receipt lookup is unavailable for this approval/);
  const second = await readAgent.reply(request(45));
  assert.match(await readAgent.reply(codeFor(second)), /Completion is pending/);
  assert.match(await readAgent.reply('Refresh delegation ' + referenceFor(second)), /Completion is pending.*did not verify an updated status/);
});
