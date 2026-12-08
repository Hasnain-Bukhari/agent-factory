import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import test from 'node:test';
import { createAgent } from '../src/agent.mjs';
import { CalendarError } from '../src/calendar.mjs';
import { createStore } from '../src/storage.mjs';
import { dateKey } from '../src/time.mjs';

const allowHandoff = 'Allow Interview Preparation schedule handoff';
const allowAdapter = 'Allow Interview Preparation schedule adapter';
const revoke = 'Revoke Interview Preparation schedule access';
const inspect = 'Show agent connections';
const show = 'Show Interview Preparation schedule';
const allowBlocks = 'Allow Interview Preparation schedule time blocks';
const check = 'Check Interview Preparation conflicts';
const telegram = { channel: 'telegram', ownerId: '12345' };
const whatsapp = { channel: 'whatsapp', ownerId: 'user:coordinationfixture' };
const at = '2027-02-01T03:00:00.000Z';
const envelope = { version: 1, source: 'interview-preparation', operation: 'schedule.read' };
const snapshot = { ...envelope, capturedAt: '2027-02-01T02:50:00Z', date: '2027-02-01', plannedMinutes: 45 };
const v2 = { ...envelope, version: 2 };
const exactSnapshot = { ...snapshot, ...v2, blocks: [{ start: '09:15', end: '10:00' }] };
const handoffBlocks = (overrides = {}) => 'Hand off Interview Preparation schedule blocks '
  + JSON.stringify({ ...exactSnapshot, ...overrides });
const codeFor = preview => {
  const code = preview.match(/confirm ([a-f0-9]{8})/)?.[1];
  assert.ok(code, preview);
  return code;
};
const referenceFor = reply => {
  const reference = reply.match(/\[(coord-[a-f0-9-]{36})\]/)?.[1];
  assert.ok(reference, reply);
  return reference;
};
const handoff = payload => 'Hand off Interview Preparation schedule ' + (typeof payload === 'string' ? payload : JSON.stringify(payload));

async function fixture(t) {
  const directory = await mkdtemp(path.join(tmpdir(), 'assistant-coordination-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const store = createStore(directory);
  await store.init();
  let currentTime = at;
  const restart = (coordinationAdapter, options) => createAgent({ store: createStore(directory), coordinationAdapter,
    clock: () => new Date(currentTime), ...options });
  return { directory, store, restart, move: time => { currentTime = time; } };
}

async function approve(agent, request) {
  return agent.reply('confirm ' + codeFor(await agent.reply(request)));
}

const receiptFor = (request, overrides = {}) => JSON.stringify({ ...envelope, requestId: request.requestId,
  status: 'complete', snapshot, ...overrides });

test('handoff access requires the immediate local confirmation and shows partial availability', async t => {
  const { store, restart, move } = await fixture(t);
  const agent = restart();
  assert.match(await agent.reply(inspect), /partial coverage[\s\S]*Interview Preparation · Approval is required[\s\S]*Fitness · No live connection/);
  assert.match(await agent.reply(show), /Approval is required/);
  assert.match(await agent.reply(handoff(snapshot)), /Approve Interview Preparation/);
  assert.match(await agent.reply(allowAdapter), /No Interview Preparation adapter is configured/);
  assert.match(await agent.reply(allowHandoff, telegram), /Use local chat/);
  const preview = await agent.reply(allowHandoff);
  assert.match(preview, /owner-provided handoff.*Bangkok schedule date and planned minutes/);
  const confirmation = 'confirm ' + codeFor(preview);
  assert.match(await agent.reply(confirmation, whatsapp), /no matching active confirmation/);
  await agent.reply(inspect);
  assert.match(await restart().reply(confirmation), /no matching active confirmation/);
  const decline = 'decline ' + codeFor(await agent.reply(allowHandoff));
  assert.match(await agent.reply(decline), /Declined/);
  const expired = 'confirm ' + codeFor(await agent.reply(allowHandoff));
  move('2027-02-01T03:10:00.000Z');
  assert.match(await agent.reply(expired), /no matching active confirmation/);
  assert.equal((await store.read()).coordination, undefined);

  assert.match(await approve(agent, allowHandoff), /approved for handoff/);
  const { permission } = (await store.read()).coordination;
  assert.deepEqual([permission.source, permission.operation, permission.fields],
    [envelope.source, envelope.operation, ['date', 'plannedMinutes']]);
  assert.match(await restart().reply(inspect), /Waiting for an owner handoff\. No live connection/);
  assert.match(await restart().reply(handoff(snapshot), whatsapp), /Use local chat/);
  assert.match(await restart().reply(show, telegram), /Use local chat/);
  assert.match(await restart().reply(show), /Waiting for an owner handoff/);
});

test('handoffs reject extra fields, invalid or stale data and replay without replacing a newer snapshot', async t => {
  const { store, restart, move } = await fixture(t);
  const agent = restart();
  await approve(agent, allowHandoff);
  const invalid = [
    'x'.repeat(513), '{', { ...snapshot, details: 'SYNTHETIC_UNTRUSTED_CONTENT' },
    { ...snapshot, version: 2 }, { ...snapshot, source: 'knowledge-agent' }, { ...snapshot, operation: 'schedule.update' },
    { ...snapshot, date: '2027-02-30' }, { ...snapshot, date: '2027-02-08' },
    { ...snapshot, capturedAt: '2027-02-01T10:00:00+07:00' }, { ...snapshot, capturedAt: '2027-02-01T02:50:60Z' },
    { ...snapshot, capturedAt: '2027-02-01T03:00:00.001Z' }, { ...snapshot, capturedAt: '2027-01-32T03:00:00.000Z' },
    { ...snapshot, plannedMinutes: -1 }, { ...snapshot, plannedMinutes: 10.1 }, { ...snapshot, plannedMinutes: 1441 }
  ];
  for (const item of invalid) {
    assert.match(await agent.reply(handoff(item)), /handoff is invalid/, JSON.stringify(item));
  }
  assert.match(await agent.reply(handoff({ ...snapshot, capturedAt: '2027-01-31T02:59:59.999Z' })), /handoff is stale/);
  assert.equal((await store.read()).coordination.handoff, undefined);

  const saved = referenceFor(await agent.reply(handoff(snapshot)));
  const tomorrow = await agent.reply(show + ' 2027-02-02');
  assert.match(tomorrow, /no schedule for the requested date/);
  assert.doesNotMatch(tomorrow, /45 planned minutes/);
  assert.match(await agent.reply(show + ' 2027-02-30'), /valid Bangkok date/);
  assert.match(await agent.reply(handoff({ ...snapshot, plannedMinutes: 0 })), /capture time newer/);
  assert.equal(referenceFor(await agent.reply(handoff(snapshot))), saved);
  const zeroMinutes = { ...snapshot, capturedAt: '2027-02-01T03:00:00.000Z', plannedMinutes: 0 };
  const newer = referenceFor(await agent.reply(handoff(zeroMinutes)));
  assert.notEqual(newer, saved);
  assert.match(await agent.reply(handoff(snapshot)), /capture time newer/);
  assert.match(await restart().reply(show), /0 planned minutes.*owner handoff, no live connection/);
  assert.doesNotMatch(JSON.stringify(await store.read()), /SYNTHETIC_UNTRUSTED_CONTENT/);
  move('2027-02-02T03:00:00.001Z');
  assert.match(await restart().reply(show), /source data is stale/);
  assert.doesNotMatch(await restart().reply(show), /0 planned minutes/);
});

test('fresh CLI processes can approve, inspect and revoke the owner handoff without an interpreter', async t => {
  const { directory, store } = await fixture(t);
  const run = promisify(execFile);
  const cliPath = fileURLToPath(new URL('../personal-assistant.mjs', import.meta.url));
  const cli = async (...args) => (await run(process.execPath, [cliPath, ...args], {
    env: { ...process.env, PERSONAL_ASSISTANT_MEMORY_DIR: directory }
  })).stdout.trim();
  const chat = message => cli('chat', '--message', message);
  const approval = await chat(allowHandoff);
  assert.match(await chat('confirm ' + codeFor(approval)), /approved for handoff/);
  const capturedAt = new Date();
  const reference = referenceFor(await chat(handoff({ ...snapshot, date: dateKey(capturedAt), capturedAt: capturedAt.toISOString() })));
  const reply = await chat(show);
  assert.equal(referenceFor(reply), reference);
  assert.match(reply, /45 planned minutes.*owner handoff/);
  const status = async () => JSON.parse(await cli('status')).agent_connections;
  assert.deepEqual((await status()).sources[0], { source: envelope.source, status: 'available', mode: 'handoff', reference });
  assert.match(await chat('confirm ' + codeFor(await chat(revoke))), /access revoked/);
  assert.equal((await store.read()).coordination.handoff, undefined);
  assert.match(await chat(show), /Access was revoked/);
  assert.deepEqual((await status()).sources[0], { source: envelope.source, status: 'revoked', mode: null, reference: null });
});

test('approved read-only adapter exchanges only fixed metadata and validates its correlated receipt', async t => {
  const { store, restart } = await fixture(t);
  const requests = [];
  let respond = receiptFor;
  const adapter = { readSchedule(request, { signal }) {
    requests.push(request);
    assert.equal(signal.aborted, false);
    return respond(request);
  } };
  const agent = restart(adapter);
  assert.match(await agent.reply(show), /Approval is required/);
  assert.equal(requests.length, 0);
  assert.match(await approve(agent, allowHandoff), /approved for handoff/);
  assert.match(await agent.reply(show), /Waiting for an owner handoff/);
  assert.equal(requests.length, 0);
  await approve(agent, revoke);
  assert.match(await approve(agent, allowAdapter), /approved for adapter/);
  assert.match(await agent.reply(inspect), /partial coverage[\s\S]*approved adapter can be checked on request[\s\S]*Knowledge · No live connection/);
  assert.equal(requests.length, 0);
  const reply = await agent.reply(show);
  const reference = referenceFor(reply);
  assert.match(reply, /45 planned minutes.*adapter receipt/);
  assert.deepEqual(requests[0], { ...envelope, requestId: reference, fields: ['date', 'plannedMinutes'] });
  assert.match(await agent.reply(show + ' 2027-02-02'), /no schedule for the requested date/);
  assert.deepEqual({ ...requests[1], requestId: reference }, requests[0]);
  assert.match(await restart().reply(show), /source is unavailable/);
  const invalid = [
    request => receiptFor(request, { requestId: reference }),
    request => receiptFor(request, { source: 'finance-os' }),
    request => receiptFor(request, { status: 'unavailable' }),
    request => receiptFor(request, { notes: 'SYNTHETIC_UNTRUSTED_CONTENT' }),
    request => receiptFor(request, { snapshot: { ...snapshot, operation: 'schedule.update' } }),
    () => 'x'.repeat(1025)
  ];
  for (respond of invalid) assert.match(await agent.reply(show), /source data could not be validated/);
  respond = request => receiptFor(request, { snapshot: { ...snapshot, capturedAt: '2027-01-30T02:50:00Z' } });
  assert.match(await agent.reply(show), /source data is stale/);
  respond = request => receiptFor(request, { status: 'unavailable', snapshot: null });
  assert.match(await agent.reply(show), /source is unavailable/);
  respond = () => { throw new Error('SYNTHETIC_UNTRUSTED_CONTENT'); };
  assert.doesNotMatch(await agent.reply(show), /SYNTHETIC_UNTRUSTED_CONTENT/);
  assert.equal((await store.read()).coordination.handoff, undefined);
});

test('revocation and reapproval during a read withhold its late result and a timeout aborts the adapter', async t => {
  const { restart } = await fixture(t);
  const started = Promise.withResolvers();
  const release = Promise.withResolvers();
  const adapter = { async readSchedule(request) {
    started.resolve();
    await release.promise;
    return receiptFor(request);
  } };
  const agent = restart(adapter);
  await approve(agent, allowAdapter);
  const pending = agent.reply(show);
  await started.promise;
  await approve(restart(adapter), revoke);
  await approve(restart(adapter), allowAdapter);
  release.resolve();
  assert.match(await pending, /Permission changed during the read/);
  let signal;
  const hanging = restart({ readSchedule(_request, options) {
    signal = options.signal;
    return new Promise(() => {});
  } });
  assert.match(await hanging.reply(show), /source is unavailable/);
  assert.equal(signal.aborted, true);
});

test('exact time blocks need separate local approval and preserve the aggregate grant and saved snapshot', async t => {
  const { restart, store, move } = await fixture(t);
  let calendarReads = 0;
  const agent = restart(undefined, { calendar: { connection: async () => 'fixture', async list() { calendarReads++; return []; } } });
  assert.match(await agent.reply(check), /Approval is required/);
  assert.match(await agent.reply(allowBlocks), /Approve Interview Preparation schedule handoff or adapter access first/);
  await approve(agent, allowHandoff);
  const aggregate = referenceFor(await agent.reply(handoff(snapshot)));
  const { permission } = (await store.read()).coordination;
  assert.match(await agent.reply(check), /Exact time blocks need separate approval.*duration only/);
  assert.match(await agent.reply(handoffBlocks()), /Approve Interview Preparation schedule time blocks first/);
  assert.match(await agent.reply(allowBlocks, telegram), /Use local chat/);
  const preview = await agent.reply(allowBlocks);
  assert.match(preview, /exact Bangkok start and end times.*one date/);
  const token = codeFor(preview);
  assert.match(await agent.reply('confirm ' + token, whatsapp), /no matching active confirmation/);
  assert.match(await agent.reply('confirm ' + token), /time-block access approved/);
  assert.match(await agent.reply(check), /Coverage is incomplete.*No complete set of exact time blocks/);

  for (const invalid of [
    { version: 1 }, { blocks: undefined }, { blocks: [], plannedMinutes: 1 },
    { blocks: [{ start: '09:xx', end: '10:00' }] }, { blocks: [{ start: '09:15\n', end: '10:00' }] },
    { blocks: [{ start: '09:15', end: '10:00', title: 'Fixture private label' }] },
    { blocks: [{ start: '10:00', end: '09:15' }] }, { blocks: [{ start: '23:30', end: '00:00' }] },
    { blocks: [{ start: '09:15', end: '09:45' }, { start: '09:30', end: '09:45' }] },
    { blocks: Array.from({ length: 17 }, (_, i) => ({ start: '09:' + String(i).padStart(2, '0'),
      end: '09:' + String(i + 1).padStart(2, '0') })), plannedMinutes: 17 }
  ]) {
    assert.match(await agent.reply(handoffBlocks(invalid)), /handoff is invalid/, JSON.stringify(invalid));
  }
  assert.match(await agent.reply(handoffBlocks({ capturedAt: '2027-01-31T02:59:00Z' })), /handoff is stale/);
  assert.equal((await store.read()).coordination.blockHandoff, undefined);
  const blocksReference = referenceFor(await agent.reply(handoffBlocks()));
  assert.equal(referenceFor(await agent.reply(handoffBlocks({ blocks: [{ end: '10:00', start: '09:15' }] }))), blocksReference);
  assert.match(await agent.reply(handoffBlocks({ blocks: [{ start: '09:30', end: '10:15' }] })), /capture time newer/);
  assert.equal(referenceFor(await restart().reply(show)), aggregate);
  assert.deepEqual((await store.read()).coordination.permission, permission);
  assert.match(await agent.reply(check + ' on 2027-02-02'), /no schedule for the requested date/);
  assert.match(await agent.reply(check + ' 2027-02-30'), /valid Bangkok date/);
  move('2027-02-02T03:00:00.000Z');
  assert.match(await agent.reply(check), /source data is stale/);
  assert.equal(calendarReads, 0);
  assert.match(await approve(agent, revoke), /access revoked/);
  const { coordination } = await store.read();
  for (const key of ['handoff', 'blockHandoff', 'blockPermission']) assert.equal(coordination[key], undefined);
  assert.match(await agent.reply(check), /Access was revoked/);
});

test('exact adapter receipts require consent, date and version correlation and complete fresh coverage', async t => {
  const { restart } = await fixture(t);
  const requests = [];
  const complete = (request, overrides = {}) => JSON.stringify({ ...v2, requestId: request.requestId,
    status: 'complete', snapshot: exactSnapshot, ...overrides });
  let respond = complete;
  const adapter = { readSchedule(request) { requests.push(request); return respond(request); } };
  const calendar = { connection: async () => 'fixture', list: async () => [] };
  const agent = restart(adapter, { calendar });
  await approve(agent, allowAdapter);
  assert.match(await agent.reply(check), /need separate approval/);
  assert.equal(requests.length, 0);
  await approve(agent, allowBlocks);
  const found = await agent.reply(check);
  assert.match(found, /No overlaps.*primary Google Calendar/);
  assert.deepEqual(requests[0], { ...v2, requestId: referenceFor(found), fields: ['date', 'plannedMinutes', 'blocks'], date: snapshot.date });
  respond = receiptFor;
  assert.match(await agent.reply(show), /45 planned minutes.*adapter receipt/);
  assert.deepEqual(requests[1].fields, ['date', 'plannedMinutes']);
  assert.match(await agent.reply(check), /could not be validated/);
  for (const [override, expected] of [
    [{ requestId: requests[0].requestId }, /could not be validated/],
    [{ snapshot: { ...exactSnapshot, date: '2027-02-02' } }, /no schedule for the requested date/],
    [{ snapshot: { ...exactSnapshot, capturedAt: '2027-01-30T02:50:00Z' } }, /source data is stale/],
    [{ status: 'partial', snapshot: null }, /Coverage is incomplete/],
    [{ status: 'unavailable', snapshot: null }, /source is unavailable/],
    [{ snapshot: { ...exactSnapshot, plannedMinutes: 0, blocks: [] } }, /zero time blocks/]
  ]) {
    respond = request => complete(request, override);
    assert.match(await agent.reply(check), expected);
  }
  respond = request => {
    request.requestId = 'changed-by-adapter';
    return complete(request);
  };
  assert.match(await agent.reply(check), /could not be validated/);
  const started = Promise.withResolvers();
  const release = Promise.withResolvers();
  respond = async request => {
    started.resolve();
    await release.promise;
    return complete(request);
  };
  const pending = agent.reply(check);
  await started.promise;
  try {
    await approve(agent, revoke);
    await approve(agent, allowAdapter);
    await approve(agent, allowBlocks);
  } finally {
    release.resolve();
  }
  assert.match(await pending, /Permission changed during the read/);
});

test('conflict checks withhold stale or revoked sources and report incomplete Calendar reads', async t => {
  const { restart, move } = await fixture(t);
  let connection = 'fixture';
  let list = async () => { throw new CalendarError('Google Calendar returned an incomplete event list.'); };
  const calendar = { connection: async () => connection, list: (...args) => list(...args) };
  const agent = restart(undefined, { calendar });
  await approve(agent, allowHandoff);
  await approve(agent, allowBlocks);
  await agent.reply(handoffBlocks());
  const unavailable = await agent.reply(check);
  assert.match(unavailable, /Incomplete[\s\S]*Calendar · Unavailable.*incomplete event list/);
  assert.doesNotMatch(unavailable, /No overlaps|09:15/);
  list = async () => { connection = 'another-calendar'; return []; };
  assert.match(await agent.reply(check), /Calendar connection changed during the check/);
  list = async () => { move('2027-02-02T03:00:00.000Z'); return []; };
  assert.match(await agent.reply(check), /source data is stale/);
  move(at);
  list = async () => {
    assert.match(await restart().reply(handoffBlocks({ capturedAt: '2027-02-01T02:51:00Z' })), /Saved/);
    return [];
  };
  assert.match(await agent.reply(check), /saved time blocks changed during the check/);
  list = async () => {
    assert.match(await approve(restart(), revoke), /access revoked/);
    return [];
  };
  const revoked = await agent.reply(check);
  assert.match(revoked, /Permission changed during the read/);
  assert.doesNotMatch(revoked, /No overlaps|09:15|coord-|planned minutes/);
});
