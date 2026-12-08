import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import test from 'node:test';
import { createAgent } from '../src/agent.mjs';
import { CalendarError } from '../src/calendar.mjs';
import { createScheduler } from '../src/scheduler.mjs';
import { createStore } from '../src/storage.mjs';

const plan = 'Show my daily plan';
const allow = 'Allow Interview Preparation schedule handoff';
const allowBlocks = 'Allow Interview Preparation schedule time blocks';
const conflicts = 'Check Interview Preparation conflicts';
const revoke = 'Revoke Interview Preparation schedule access';
const telegram = { channel: 'telegram', ownerId: '12345' };
const whatsapp = { channel: 'whatsapp', ownerId: 'user:planfixture' };
const now = '2027-01-31T17:07:00.000Z';
const envelope = { version: 1, source: 'interview-preparation', operation: 'schedule.read' };
const snapshot = { ...envelope, date: '2027-02-01', plannedMinutes: 45, capturedAt: '2027-01-31T16:50:00Z' };
const handoff = (fields = {}) => 'Hand off Interview Preparation schedule ' + JSON.stringify({ ...snapshot, ...fields });
const handoffBlocks = (fields = {}) => 'Hand off Interview Preparation schedule blocks '
  + JSON.stringify({ ...snapshot, version: 2, blocks: [{ start: '09:15', end: '10:00' }], ...fields });
const task = (id, title, due, fields = {}) => ({ id, title, due, priority: 'normal', status: 'pending', ...fields });

async function fixture(t) {
  const directory = await mkdtemp(path.join(tmpdir(), 'assistant-daily-plan-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const store = createStore(directory);
  await store.init();
  return { directory, store };
}

function confirmation(reply) {
  const code = reply.match(/confirm ([a-f0-9]{8})/)?.[1];
  assert.ok(code, reply);
  return 'confirm ' + code;
}

const approve = async (chat, request) => chat(confirmation(await chat(request)));

test('the normal CLI consolidates the Bangkok day using the primary Calendar adapter and a local handoff', async t => {
  const { directory, store } = await fixture(t);
  const preload = 'data:text/javascript,' + encodeURIComponent(`
    import assert from 'node:assert/strict';
    import child from 'node:child_process';
    import { syncBuiltinESMExports } from 'node:module';
    const NativeDate = Date;
    Date = class extends NativeDate {
      constructor(...args) { super(...(args.length ? args : [${JSON.stringify(now)}])); }
      static now() { return NativeDate.parse(${JSON.stringify(now)}); }
    };
    child.execFileSync = (command, args) => {
      assert.equal(command, '/usr/bin/security');
      assert.equal(args[4], 'google-calendar-oauth');
      return Buffer.from(JSON.stringify({ refresh_token: 'fixture-refresh', client_id: 'fixture-client',
        client_secret: 'fixture-secret' })).toString('base64url');
    };
    syncBuiltinESMExports();
    globalThis.fetch = async (value, options) => {
      const url = new URL(value);
      if (url.href === 'https://oauth2.googleapis.com/token') {
        return Response.json({ access_token: 'fixture-access', expires_in: 3600 });
      }
      assert.equal(url.origin + url.pathname, 'https://www.googleapis.com/calendar/v3/calendars/primary/events');
      assert.equal(url.searchParams.get('timeZone'), 'Asia/Bangkok');
      assert.equal(url.searchParams.get('singleEvents'), 'true');
      assert.equal(options.method, 'GET');
      return Response.json({ items: [
        { id: 'all-day', summary: 'Foundation day', start: { date: '2027-02-01' }, end: { date: '2027-02-02' } },
        { id: 'review', summary: 'Synthetic review', recurringEventId: 'series',
          start: { dateTime: '2027-02-01T02:00:00Z' }, end: { dateTime: '2027-02-01T02:30:00Z' } },
        { id: 'previous', summary: 'Yesterday item', start: { date: '2027-01-31' }, end: { date: '2027-02-01' } },
        { id: 'ends-at-start', start: { dateTime: '2027-02-02T09:00:00+07:00' }, end: { dateTime: '2027-02-02T09:30:00+07:00' } },
        { id: 'starts-at-end', start: { dateTime: '2027-02-02T03:15:00Z' }, end: { dateTime: '2027-02-02T04:00:00Z' } },
        { id: 'free-day', transparency: 'transparent', start: { date: '2027-02-02' }, end: { date: '2027-02-03' } },
        { id: 'declined-invite', attendees: [{ self: true, responseStatus: 'declined' }],
          start: { dateTime: '2027-02-02T09:00:00+07:00' }, end: { dateTime: '2027-02-02T10:30:00+07:00' } },
        { id: 'cancelled-day', status: 'cancelled', start: { date: '2027-02-02' }, end: { date: '2027-02-03' } },
        { id: 'late-event', summary: 'Spans Bangkok midnight',
          start: { dateTime: '2027-02-02T23:45:00+07:00' }, end: { dateTime: '2027-02-03T00:15:00+07:00' } }
      ] });
    };
  `);
  const chat = async message => (await promisify(execFile)(process.execPath,
    ['--import', preload, 'personal-assistant.mjs', 'chat', '--message', message], {
      cwd: new URL('../', import.meta.url), env: { ...process.env, PERSONAL_ASSISTANT_MEMORY_DIR: directory }
    })).stdout.trim();
  await store.change(state => {
    state.tasks.push(task('task-fixture', 'File sample form', '2027-01-31'),
      task('task-tomorrow', 'Tomorrow task', '2027-02-02'), task('task-today', 'Review sample papers', '2027-02-01'));
    state.reminders.push({ id: 'rem-fixture', status: 'pending', title: 'Read checklist', nextAt: '2027-02-01T02:00:00Z' });
    state.obligations.push({ id: 'adm-fixture', status: 'active', title: 'Permit renewal', due: '2027-02-01', reference: 'Private folder' });
    state.trips.push({ id: 'trip-fixture', title: 'Sample trip', status: 'active', start: '2027-01-31', end: '2027-02-01', items: [
      { id: 'leg-fixture', title: 'Sample train', status: 'booked', start: '2027-02-01T10:00', reference: 'Private train label' },
      { id: 'leg-before', title: 'Trip segment ending at midnight', status: 'booked', start: '2027-01-31T22:00', end: '2027-02-01T00:00' }
    ] });
  });
  assert.match(await approve(chat, allow), /approved for handoff/);
  const saved = await chat(handoff());
  const reference = saved.match(/\[(coord-[a-f0-9-]+)\]/)?.[1];
  assert.ok(reference, saved);
  const view = await chat(plan);
  assert.match(view, /Daily plan · 2027-02-01 \(Bangkok\)[\s\S]*Primary Google Calendar · 2 items/);
  assert.match(view, /Foundation day · 2027-02-01 \(all day\)[\s\S]*Synthetic review · 2027-02-01 09:00/);
  assert.match(view, /File sample form.*overdue/);
  assert.match(view, /Review sample papers[\s\S]*Read checklist[\s\S]*Permit renewal[\s\S]*Sample train.*booked/);
  assert.ok(view.includes(reference));
  assert.match(view, /45 planned minutes.*owner handoff, no live connection, captured 2027-01-31T16:50:00Z/);
  assert.match(view, /Ask “Check Interview Preparation conflicts”/);
  assert.match(view, /Suggestion\nConsider prioritizing “File sample form”\./);
  assert.doesNotMatch(view, /Yesterday item|Tomorrow task|Private folder|Private train label|Trip segment ending at midnight/);
  const before = await store.read();
  assert.equal(await chat('What’s my plan for today?'), view);
  assert.deepEqual(await store.read(), before);
  assert.deepEqual(before.deliveries, {});
  assert.deepEqual(before.conversations, {});

  assert.match(await chat(conflicts), /Exact time blocks need separate approval/);
  assert.match(await approve(chat, allowBlocks), /time-block access approved/);
  assert.match(await chat(handoffBlocks()), /Saved an owner-provided Interview Preparation time-block schedule/);
  const exactBefore = await store.read();
  const overlap = await chat(conflicts);
  assert.match(overlap, /2 overlaps with busy events[\s\S]*09:15–10:00 preparation · Foundation day[\s\S]*09:15–10:00 preparation · Synthetic review/);
  assert.doesNotMatch(overlap, /Yesterday item/);
  assert.deepEqual(await store.read(), { ...exactBefore, emailTurns: {}, researchTurns: {} });
  await chat(handoffBlocks({ date: '2027-02-02', capturedAt: '2027-01-31T17:00:00Z', blocks: [{ start: '09:30', end: '10:15' }] }));
  assert.match(await chat(conflicts + ' on 2027-02-02'), /No overlaps between the approved time blocks and busy events/);
  await chat(handoffBlocks({ date: '2027-02-02', capturedAt: '2027-01-31T17:01:00Z',
    plannedMinutes: 30, blocks: [{ start: '23:30', end: '24:00' }] }));
  assert.match(await chat(conflicts + ' 2027-02-02'), /1 overlap with busy events[\s\S]*23:30–24:00 preparation · Spans Bangkok midnight/);
});

test('the plan distinguishes unavailable, bounded, empty, stale, wrong-date, and revoked sources', async t => {
  const { store } = await fixture(t);
  let instant = now;
  let calendarItems;
  const calendar = { async list(window) {
    assert.deepEqual(window, { from: '2027-01-31T17:00:00.000Z', to: '2027-02-01T17:00:00.000Z' });
    if (!calendarItems) throw new CalendarError('Google Calendar could not be read.', { status: 401 });
    return calendarItems;
  } };
  const agent = createAgent({ store, calendar, clock: () => new Date(instant) });
  const chat = message => agent.reply(message);
  const absent = await chat(plan);
  assert.match(absent, /Primary Google Calendar · Unavailable[\s\S]*No pending reminders[\s\S]*Approval is required/);
  assert.doesNotMatch(absent, /No events found|planned minutes|Suggestion/);
  await approve(chat, allow);
  calendarItems = [];
  const empty = await chat(plan);
  assert.match(empty, /No events found for today[\s\S]*No tasks due[\s\S]*Waiting for an owner handoff/);

  await chat(handoff({ date: '2027-02-02', capturedAt: '2027-01-31T02:58:00Z' }));
  const wrongDate = await chat(plan);
  assert.match(wrongDate, /no schedule for the requested date/);
  assert.doesNotMatch(wrongDate, /planned minutes/);
  await chat(handoff({ plannedMinutes: 0, capturedAt: '2027-01-31T02:59:00Z' }));
  assert.match(await chat(plan), /0 planned minutes.*owner handoff/);

  instant = '2027-02-01T03:00:00.000Z';
  calendarItems = Array.from({ length: 7 }, (_, index) => ({
    title: 'Event ' + index, start: '2027-02-01', end: '2027-02-02', allDay: true
  }));
  await store.change(state => {
    state.tasks.push(...Array.from({ length: 7 }, (_, index) => task('task-' + index, 'Priority ' + index, null, { priority: 'high' })));
    state.reminders.push({ id: 'rem-expired', title: 'Expired linked alert', status: 'pending', nextAt: now, adminLink: { cutoff: now } });
  });
  const partial = await chat(plan);
  assert.match(partial, /Primary Google Calendar · Partial coverage\. Showing 6 of 7/);
  assert.match(partial, /Local tasks · Partial coverage\. Showing 6 of 7[\s\S]*source data is stale/);
  assert.doesNotMatch(partial, /Event 6|Priority 6|Expired linked alert|planned minutes/);
  assert.match(await approve(chat, revoke), /access revoked/);
  const revoked = await chat(plan);
  assert.match(revoked, /Access was revoked/);
  assert.doesNotMatch(revoked, /coord-|planned minutes/);
});

test('daily plan values stay out of private messages, the model, and scheduled briefings', async t => {
  const { store } = await fixture(t);
  let reads = 0;
  const coordinationAdapter = { readSchedule(request) {
    reads++;
    return JSON.stringify({ ...envelope, requestId: request.requestId, status: 'complete', snapshot });
  } };
  const calendar = { async list() { return []; } };
  const clock = () => new Date(now);
  const modelInputs = [];
  const provider = {
    route(input) { modelInputs.push(input); return { skills: ['briefing'], query: null }; },
    plan(_skills, _instructions, input) { modelInputs.push(input); return { actions: [{ op: 'briefing.show', kind: 'morning' }], message: null }; }
  };
  const agent = createAgent({ store, calendar, clock, provider, coordinationAdapter });
  const chat = message => agent.reply(message);
  await approve(chat, 'Allow Interview Preparation schedule adapter');
  const local = await chat(plan);
  assert.match(local, /45 planned minutes.*adapter receipt/);
  assert.equal(reads, 1);
  for (const origin of [telegram, whatsapp]) {
    const text = await agent.reply(plan, origin);
    assert.match(text, /Interview Preparation schedule · Check coverage in local chat/);
    assert.doesNotMatch(text, /planned minutes|coord-|captured|adapter receipt/);
  }
  assert.equal(reads, 1);
  assert.deepEqual(modelInputs, []);

  await approve(chat, revoke);
  await approve(chat, allow);
  await chat(handoff());
  await approve(chat, allowBlocks);
  await chat(handoffBlocks());
  for (const origin of [telegram, whatsapp]) {
    assert.match(await agent.reply(conflicts, origin), /Use local chat/);
    assert.match(await agent.reply(handoffBlocks(), origin), /Use local chat/);
  }
  const handoffPlan = await chat(plan);
  assert.match(handoffPlan, /45 planned minutes.*owner handoff/);
  assert.doesNotMatch(await agent.reply(plan, telegram), /planned minutes|coord-|captured|owner handoff/);
  await store.change(state => {
    state.tasks.push(task('task-priority', 'Scheduled fixture task', '2027-02-01'));
    state.settings.briefingSchedules.morning = { time: '00:05', weekday: null, revision: 'fixture' };
    state.settings.destination = telegram;
  });
  assert.doesNotMatch(await chat('Give me today’s briefing'), /Interview Preparation|planned minutes|coord-/);
  assert.equal(modelInputs.length, 2);
  assert.doesNotMatch(JSON.stringify(modelInputs), /plannedMinutes|coord-|capturedAt|interview-preparation|09:15/);
  const sent = [];
  const scheduler = createScheduler({ store, calendar, clock, send: {
    telegram: { ownerId: telegram.ownerId, send: async text => sent.push(text) }
  } });
  await scheduler.tick();
  assert.equal(sent.length, 1);
  assert.match(sent[0], /Scheduled fixture task/);
  assert.doesNotMatch(sent[0], /Interview Preparation|planned minutes|coord-|Daily plan|Suggestion|09:15/);
});

test('a conversational tomorrow plan uses the requested date and reports unavailable agent progress', async t => {
  const { store } = await fixture(t);
  await store.change(state => {
    state.tasks.push(task('task-tomorrow', 'Prepare sample packet', '2027-02-02'));
    state.tasks.push(task('task-after', 'Later sample packet', '2027-02-03'));
  });
  const agent = createAgent({ store, clock: () => new Date(now), calendar: { async list(window) {
    assert.deepEqual(window, { from: '2027-02-01T17:00:00.000Z', to: '2027-02-02T17:00:00.000Z' });
    return [];
  } }, provider: {
    route: async () => ({ skills: ['briefing'], query: null }),
    plan: async () => ({ message: null, actions: [{ op: 'briefing.plan', date: '2027-02-02' }] })
  } });
  const response = await agent.reply('Check my Knowledge Agent and Interview Preparation Agent progress and help organize tomorrow.');
  assert.match(response, /Daily plan · 2027-02-02[\s\S]*Prepare sample packet[\s\S]*Approval is required[\s\S]*Knowledge Agent progress · No authorized/);
  assert.doesNotMatch(response, /Later sample packet/);
  assert.equal((await store.read()).tasks.length, 2);
});

test('daily planning interrupts a pending approval and honors revocation during the Calendar read', async t => {
  const { store } = await fixture(t);
  const started = Promise.withResolvers();
  const release = Promise.withResolvers();
  let delayCalendar = false;
  const agent = createAgent({ store, clock: () => new Date(now), calendar: { async list() {
    if (delayCalendar) {
      started.resolve();
      await release.promise;
    }
    return [];
  } } });
  const chat = message => agent.reply(message);
  const oldConfirmation = confirmation(await chat(allow));
  await chat(plan);
  assert.match(await chat(oldConfirmation), /no matching active confirmation/);
  await approve(chat, allow);
  await chat(handoff());
  delayCalendar = true;
  const pending = chat(plan);
  await started.promise;
  try {
    assert.match(await approve(chat, revoke), /access revoked/);
  } finally {
    release.resolve();
  }
  const view = await pending;
  assert.match(view, /Access was revoked/);
  assert.doesNotMatch(view, /planned minutes|coord-|captured/);
});
