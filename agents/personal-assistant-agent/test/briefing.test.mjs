import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import test from 'node:test';
import { createAgent } from '../src/agent.mjs';
import { CalendarError } from '../src/calendar.mjs';
import { GmailError } from '../src/gmail.mjs';
import { createCodexProvider } from '../src/model.mjs';
import { createScheduler, RejectedDelivery } from '../src/scheduler.mjs';
import { createStore } from '../src/storage.mjs';
import { instant } from '../src/time.mjs';

const telegram = { channel: 'telegram', ownerId: '54321' };
const whatsapp = { channel: 'whatsapp', ownerId: 'user:briefingfixture' };
const at = value => instant(value);
const emptyCalendar = { async list() { return []; } };
const disconnectedCalendar = { async list() { throw new CalendarError('Google Calendar is not connected.', { disconnected: true }); } };
const briefing = kind => ({ op: 'briefing.show', kind });
const schedule = (kind, time, weekday = null) => ({ op: 'briefing.schedule', kind, time, weekday });
const settings = { op: 'briefing.settings' };
const task = (id, title, due, fields) => ({ id, title, due, status: 'pending', priority: 'normal', ...fields });
const event = (title, start) => ({ title, start, end: '2027-02-03', allDay: true });
const conversation = (recipient, send) => ({ [recipient.channel]: { ownerId: recipient.ownerId, send } });

async function fixture(t, { calendar = disconnectedCalendar, gmail } = {}) {
  const directory = await mkdtemp(path.join(tmpdir(), 'personal-assistant-briefing-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const store = createStore(directory);
  await store.init();
  let time = at('2027-02-01T00:07');
  const clock = () => new Date(time);
  const actions = new Map();
  const provider = createCodexProvider({ run: async ({ prompt, schema }) => {
    const input = JSON.parse(prompt.slice(prompt.lastIndexOf('\n') + 1));
    const action = actions.get(input.ownerRequest);
    assert.ok(action, input.ownerRequest);
    const skill = action.op.startsWith('delivery.') ? 'reminders' : 'briefing';
    if (schema.properties.skills) return { skills: [skill], query: null };
    if (skill === 'briefing') {
      assert.match(prompt, /name: briefing/);
      assert.ok(schema.properties.actions.items.anyOf.some(option =>
        option.properties.op.enum.includes(action.op) && option.additionalProperties === false));
    }
    return { actions: [action], message: null };
  } });
  const agent = createAgent({ store, provider, clock, calendar, gmail });
  const say = (request, action, origin) => {
    actions.set(request, action);
    return agent.reply(request, origin);
  };
  const sent = [];
  const send = conversation(telegram, async text => { sent.push(text); });
  async function approve(preview, origin) {
    const code = preview.match(/confirm ([a-f0-9]{8})/i)?.[1];
    assert.ok(code, preview);
    return agent.reply('confirm ' + code, origin);
  }
  return {
    store, directory, sent, say,
    move: local => { time = at(local); },
    setTime: value => { time = value; },
    scheduler: (channels = send) => createScheduler({ store: createStore(directory), calendar, gmail, clock, send: channels }),
    async setWeekly(request, time, weekday = null) {
      return approve(await say(request, schedule('weekly', time, weekday)));
    },
    async selectDestination() {
      await approve(await say('Send scheduled notifications here', { op: 'delivery.here' }, telegram), telegram);
    }
  };
}

const mailbox = ({ importantPartial = false, unansweredUnavailable = false } = {}) => ({
  async connection() { return 'fixture-mailbox'; },
  async getThread(id, connection) {
    assert.equal(id, 'expectedfixture');
    assert.equal(connection, 'fixture-mailbox');
    return { messages: [{ id: 'lastsentfixture', labels: ['SENT'] }] };
  },
  async search(query, connection) {
    assert.equal(connection, 'fixture-mailbox');
    assert.match(query, /newer_than:30d/);
    const important = query.includes('is:important');
    if (!important && unansweredUnavailable) throw new Error('unavailable');
    return {
      partial: important && importantPartial,
      threads: [{ id: 'threadfixture', messages: [{
        id: 'messagefixture', subject: 'Private synthetic subject', from: 'Reader <reader@example.test>',
        body: 'Private synthetic excerpt', labels: ['INBOX', 'IMPORTANT'], at: at('2027-01-31T15:00')
      }] }]
    };
  }
});

test('on-demand briefings use Bangkok windows, task history, local obligations and bounded Gmail counts', async t => {
  const windows = [];
  const s = await fixture(t, { gmail: mailbox({ importantPartial: true, unansweredUnavailable: true }),
    calendar: { async list(window) {
      windows.push(window);
      if (windows.length === 1) return [event('Today Calendar fixture', '2027-02-01')];
      const tomorrow = event('Tomorrow Calendar fixture', '2027-02-02');
      return windows.length === 2 ? [tomorrow] : [
        { title: 'Already ended fixture', start: at('2027-02-01T00:01'), end: at('2027-02-01T00:05'), allDay: false }, tomorrow
      ];
    } } });
  await s.store.change(state => {
    state.tasks.push(
      task('task-priority', 'Undated priority', null, { priority: 'high' }),
      task('task-yesterday', 'Midnight already passed', '2027-01-31'),
      task('task-timed', 'Timed deadline passed', '2027-02-01T00:06'),
      task('task-current', 'Due this minute', '2027-02-01T00:07'),
      task('task-today', 'Date-only deadline today', '2027-02-01'),
      task('task-tomorrow', 'Prepare the packet', '2027-02-02'),
      task('task-link', 'Review renewal instructions', null, { preparation: { obligation: 'adm-renewal' } }),
      task('task-week-end', 'Last date of the review', '2027-02-07'),
      task('task-next-week', 'Outside the review', '2027-02-08'),
      task('task-finished', 'Finished after midnight', null, { status: 'completed', updatedAt: at('2027-02-01T00:00') }),
      task('task-previous', 'Finished before midnight', null, { status: 'completed', updatedAt: at('2027-01-31T23:59') }),
      task('task-recurring', 'Repeated check', '2027-03-01', { repeat: { unit: 'month', interval: 1 } })
    );
    state.history.push({ action: 'task.complete', id: 'task-recurring', at: at('2027-02-01T00:02'), outcome: 'completed' });
    state.obligations.push(
      { id: 'adm-renewal', status: 'active', title: 'Passport renewal', due: '2027-02-02', reference: 'Private fixture folder' },
      { id: 'adm-overdue', status: 'active', title: 'Late permit', due: '2027-01-31' },
      { id: 'adm-finished', status: 'completed', title: 'Completed renewal', due: '2027-02-02' }
    );
    state.reminders.push({ id: 'rem-preparation', status: 'pending', title: 'Check the appointment materials', nextAt: at('2027-02-02T09:00') });
    state.emailTracks.fixture = { id: 'reply-fixture', connection: 'fixture-mailbox', thread: 'expectedfixture', message: 'lastsentfixture',
      contact: 'followup@example.test', due: at('2027-01-31T16:00') };
  });
  const morning = await s.say('Give me today’s briefing', briefing('morning'));
  assert.match(morning, /Daily briefing · 2027-02-01 \(Bangkok\)[\s\S]*Today Calendar fixture[\s\S]*Undated priority/);
  assert.match(morning, /Administrative deadlines and renewals[\s\S]*Passport renewal/);
  const evening = await s.say('Give me the evening briefing', briefing('evening'), whatsapp);
  assert.match(evening, /Pending work[\s\S]*Completed today[\s\S]*Repeated check · 00:02 · recurring occurrence[\s\S]*Finished after midnight · 00:00/);
  assert.match(evening, /Google Calendar tomorrow[\s\S]*Tomorrow Calendar fixture/);
  assert.match(evening, /Preparation tasks for tomorrow[\s\S]*Prepare the packet[\s\S]*Review renewal instructions[\s\S]*Passport renewal[\s\S]*Check the appointment materials/);
  assert.equal(evening.match(/Prepare the packet/g).length, 1);
  assert.match(evening, /Gmail coverage is partial[\s\S]*unanswered inbox view is unavailable[\s\S]*1 important inbox thread\b[\s\S]*1 expected reply due/);
  assert.doesNotMatch(evening, /Finished before midnight|Completed renewal|Private fixture folder|Private synthetic|@example\.test|threadfixture|expectedfixture/);
  const weekly = await s.say('Give me the weekly briefing', briefing('weekly'));
  assert.match(weekly, /Weekly briefing · 2027-02-01 to 2027-02-07 \(Bangkok\)/);
  assert.match(weekly, /Upcoming task deadlines[\s\S]*Date-only deadline today[\s\S]*Due this minute[\s\S]*Last date of the review/);
  assert.match(weekly, /Upcoming renewals and administrative deadlines[\s\S]*Passport renewal[\s\S]*Overdue tasks[\s\S]*Midnight already passed[\s\S]*Timed deadline passed[\s\S]*Late permit/);
  assert.match(weekly, /Upcoming Google Calendar events[\s\S]*Tomorrow Calendar fixture/);
  assert.doesNotMatch(weekly, /Outside the review|Completed renewal|Private fixture folder|Already ended fixture|Gmail/);
  const monthly = await s.say('What am I forgetting this month?', briefing('monthly'));
  assert.match(monthly, /Monthly priorities · 2027-02-01 to 2027-02-28[\s\S]*Outside the review[\s\S]*Undated priority/);
  assert.deepEqual(windows, [
    { from: '2027-01-31T17:00:00.000Z', to: '2027-02-01T17:00:00.000Z' },
    { from: '2027-02-01T17:00:00.000Z', to: '2027-02-02T17:00:00.000Z' },
    { from: '2027-01-31T17:00:00.000Z', to: '2027-02-07T17:00:00.000Z' },
    { from: '2027-01-31T17:00:00.000Z', to: '2027-02-28T17:00:00.000Z' }
  ]);
  const state = await s.store.read();
  assert.deepEqual(state.settings.briefingSchedules, {});
  assert.deepEqual(state.deliveries, {});
});

test('sources distinguish complete empty, disconnected, failed and truncated coverage', async t => {
  const disconnected = await fixture(t);
  const absent = await disconnected.say('Evening briefing', briefing('evening'));
  assert.match(absent, /Calendar is not connected[\s\S]*Gmail is not connected/);
  const empty = await fixture(t, { calendar: emptyCalendar, gmail: {
    async connection() { return 'fixture-mailbox'; }, async search() { return { threads: [], partial: false }; }
  } });
  const noItems = await empty.say('Evening briefing', briefing('evening'));
  assert.match(noItems, /Calendar has no events tomorrow[\s\S]*Gmail has no matching items verified[\s\S]*No work or preparation items found/);
  assert.doesNotMatch(noItems, /partial|unavailable|not connected/);
  const bounded = await fixture(t, { calendar: { async list() {
    return Array.from({ length: 7 }, (_, index) => event('Calendar fixture ' + index, '2027-02-01'));
  } } });
  const limited = await bounded.say('Morning briefing', briefing('morning'));
  assert.match(limited, /Google Calendar coverage is partial\. Showing 6 of 7 events/);
  assert.doesNotMatch(limited, /Calendar fixture 6/);
  const failed = await fixture(t, { calendar: { async list() { throw new Error('private diagnostic'); } }, gmail: {
    async connection() { throw new GmailError('Gmail could not be read.'); }
  } });
  const unavailable = await failed.say('Evening briefing', briefing('evening'));
  assert.match(unavailable, /Google Calendar could not be read[\s\S]*Gmail could not be read/);
  assert.doesNotMatch(unavailable, /private diagnostic|has no events/);
});

test('schedules opt in independently and use the selected owner among two channels', async t => {
  const s = await fixture(t);
  s.move('2027-02-01T08:00');
  await s.store.change(state => state.tasks.push(task('task-weekly', 'Fixture deadline', '2027-02-01')));
  await s.scheduler().tick();
  assert.deepEqual((await s.store.read()).deliveries, {});
  assert.match(await s.say('Morning at eight', schedule('morning', '08:00')), /Select a private delivery conversation/);
  assert.match(await s.say('Evening at eight', schedule('evening', '08:00')), /Evening briefing scheduled/);
  assert.match(await s.say('Weekly at eight', schedule('weekly', '08:00')), /Set your private scheduled notification destination/);
  await s.selectDestination();
  assert.match(await s.setWeekly('Weekly at eight', '08:00'), /Monday at 08:00/);
  assert.match(await s.setWeekly('Change weekly to Fridays', '09:00', 'friday'), /Friday at 09:00/);
  assert.match(await s.setWeekly('Change weekly to eight thirty', '08:30'), /Friday at 08:30/);
  assert.match(await s.setWeekly('Move weekly to Mondays', '08:00', 'monday'), /Monday at 08:00/);
  const initial = await s.store.read();
  assert.match(await s.say('Invalid briefing kind', schedule('annual', '09:00')), /could not interpret/);
  assert.match(await s.say('Invalid briefing time', schedule('evening', '24:00')), /Choose a valid briefing time/);
  assert.match(await s.say('Invalid weekday for morning', schedule('morning', '09:00', 'monday')), /Choose a weekday when setting a weekly briefing/);
  assert.deepEqual((await s.store.read()).settings.briefingSchedules, initial.settings.briefingSchedules);
  const other = [];
  const scheduler = s.scheduler({
    ...conversation(telegram, async text => s.sent.push(text)),
    ...conversation(whatsapp, async text => other.push(text))
  });
  const view = await s.say('List briefing schedules', settings, whatsapp);
  assert.match(view, /Morning briefing · 08:00[\s\S]*Evening briefing · 08:00[\s\S]*Weekly briefing · Monday at 08:00[\s\S]*Telegram/);
  await s.scheduler(conversation({ ...telegram, ownerId: '55555' }, async text => other.push(text))).tick();
  assert.deepEqual((await s.store.read()).deliveries, {});
  await Promise.all([scheduler.tick(), s.scheduler().tick()]);
  await scheduler.tick();
  assert.deepEqual(s.sent.map(text => text.split(' · ')[0]).sort(), ['Daily briefing', 'Evening briefing', 'Weekly briefing']);
  assert.deepEqual(other, []);
  const deliveries = Object.keys((await s.store.read()).deliveries);
  assert.deepEqual(deliveries.sort(), ['briefing:2027-02-01', 'briefing:evening:2027-02-01', 'briefing:weekly:2027-02-01']);
});

test('legacy morning settings and rejected deliveries migrate without resetting the old claim', async t => {
  const s = await fixture(t);
  s.move('2027-02-01T08:01');
  await s.store.change(state => {
    delete state.settings.briefingSchedules;
    state.settings.briefingTime = '08:00';
    state.settings.destination = telegram;
    const key = 'briefing:2027-02-01';
    const fingerprint = createHash('sha256').update('Priorities and deadlines\n- Legacy priority · high · pending [task-legacy]').digest('hex');
    state.tasks.push(task('task-legacy', 'Legacy priority', null, { priority: 'high' }));
    state.deliveries[key] = { kind: 'briefing', key, subject: '2027-02-01', status: 'retry', attempts: 1, briefingTime: '08:00',
      recipient: telegram, text: 'Legacy morning payload', fingerprint, createdAt: at('2027-02-01T08:00'), retryAt: at('2027-02-01T08:01') };
  });
  assert.match(await s.say('List legacy schedules', settings), /Morning briefing · 08:00[\s\S]*Evening briefing · off/);
  await s.say('Evening at six', schedule('evening', '18:00'));
  const restarted = s.scheduler();
  await restarted.recover();
  await restarted.tick();
  await restarted.tick();
  s.move('2027-02-02T08:00');
  await restarted.tick();
  assert.deepEqual(s.sent, ['Legacy morning payload']);
  const state = await s.store.read();
  assert.equal(state.settings.briefingTime, undefined);
  assert.deepEqual(state.settings.briefingSchedules.morning, { time: '08:00', weekday: null, revision: null });
  assert.equal(state.deliveries['briefing:2027-02-01'].attempts, 2);
  assert.equal(state.deliveries['briefing:2027-02-02'].status, 'skipped');
  const { stdout } = await promisify(execFile)(process.execPath, ['personal-assistant.mjs', 'status'], {
    cwd: new URL('../', import.meta.url), env: { ...process.env, PERSONAL_ASSISTANT_MEMORY_DIR: s.directory }
  });
  const status = JSON.parse(stdout);
  assert.equal(status.briefing_time, '08:00');
  assert.deepEqual(status.briefing_schedules.evening, { time: '18:00', weekday: null });
  assert.equal(status.recent_deliveries[0].briefing_kind, 'morning');
});

test('weekly and late-evening delivery respect weekday, four-hour and Bangkok midnight boundaries', async t => {
  const s = await fixture(t);
  await s.selectDestination();
  await s.setWeekly('Weekly on Saturday at noon', '12:00', 'saturday');
  await s.say('Evening at eleven fifteen', schedule('evening', '23:15'));
  await s.store.change(state => state.tasks.push(task('task-overdue', 'Catch-up fixture', '2027-01-01')));
  const scheduler = s.scheduler();
  s.move('2027-02-05T12:00');
  await scheduler.tick();
  s.move('2027-02-06T11:59');
  await scheduler.tick();
  assert.equal(s.sent.length, 0);
  s.move('2027-02-06T16:00');
  await scheduler.tick();
  assert.match(s.sent[0], /Weekly briefing · 2027-02-06 to 2027-02-12/);
  s.move('2027-02-07T00:00');
  await scheduler.tick();
  s.setTime('2027-02-13T09:00:00.001Z');
  await scheduler.tick();
  assert.equal(s.sent.length, 1);
  assert.deepEqual(Object.keys((await s.store.read()).deliveries), ['briefing:weekly:2027-02-06']);
  s.move('2027-02-13T23:59');
  await s.scheduler().tick();
  assert.match(s.sent[1], /Evening briefing · 2027-02-13/);
});

test('stopping a briefing invalidates in-flight data and retries without stopping another kind', async t => {
  const reading = Promise.withResolvers();
  const release = Promise.withResolvers();
  let calendarReads = 0;
  const s = await fixture(t, { calendar: { async list() {
    if (++calendarReads === 1) { reading.resolve(); await release.promise; }
    return [];
  } } });
  await s.selectDestination();
  await s.say('Evening at six', schedule('evening', '18:00'));
  await s.setWeekly('Weekly at six', '18:00', 'monday');
  await s.store.change(state => state.tasks.push(task('task-overdue', 'Independent fixture', '2027-01-31')));
  s.move('2027-02-01T18:00');
  const first = s.scheduler().tick();
  await reading.promise;
  try {
    assert.match(await s.say('Stop evening', schedule('evening', null)), /turned off/);
    await s.say('Restart evening at six', schedule('evening', '18:00'));
  } finally {
    release.resolve();
  }
  await first;
  assert.equal(s.sent.length, 1);
  assert.match(s.sent[0], /Weekly briefing/);
  assert.equal((await s.store.read()).deliveries['briefing:evening:2027-02-01'], undefined);
  await s.scheduler(conversation(telegram, async text => {
    assert.match(text, /Evening briefing/);
    throw new RejectedDelivery({ retrySeconds: 10 });
  })).tick();
  assert.equal((await s.store.read()).deliveries['briefing:evening:2027-02-01'].status, 'retry');
  await s.say('Stop evening again', schedule('evening', null));
  s.move('2027-02-01T18:01');
  const restarted = s.scheduler();
  await restarted.recover();
  await restarted.tick();
  assert.equal(s.sent.length, 1);
  const stopped = (await s.store.read()).deliveries['briefing:evening:2027-02-01'];
  assert.equal(stopped.status, 'skipped');
  assert.equal(stopped.briefingOutcome, 'inactive');
  assert.match(await s.say('List schedules after stopping', settings), /Evening briefing · off[\s\S]*Weekly briefing · Monday at 18:00/);
  await s.say('Enable evening for the next day', schedule('evening', '18:00'));
  s.move('2027-02-02T18:00');
  await restarted.tick();
  assert.match(s.sent[1], /Evening briefing[\s\S]*Independent fixture/);
});

test('explicitly rejected briefings retry once across restart and uncertain delivery stays suppressed', async t => {
  const s = await fixture(t, { gmail: mailbox() });
  await s.selectDestination();
  await s.say('Evening at six', schedule('evening', '18:00'));
  s.move('2027-02-01T18:00');
  let rejected;
  await s.scheduler(conversation(telegram, async text => {
    rejected = text;
    throw new RejectedDelivery({ retrySeconds: 10 });
  })).tick();
  assert.match(rejected, /Gmail · 1 important inbox thread\b/);
  assert.doesNotMatch(rejected, /Private synthetic|reader@example/);
  const restarted = s.scheduler();
  await restarted.recover();
  await restarted.tick();
  assert.equal(s.sent.length, 0);
  s.move('2027-02-01T18:01');
  await restarted.tick();
  await restarted.tick();
  assert.deepEqual(s.sent, [rejected]);
  assert.equal((await s.store.read()).deliveries['briefing:evening:2027-02-01'].attempts, 2);
  await s.store.change(state => state.tasks.push(task('task-extra', 'New fixture task', null)));
  s.move('2027-02-02T18:00');
  let uncertain = 0;
  await s.scheduler(conversation(telegram, async () => { uncertain++; throw new Error('no receipt'); })).tick();
  const afterUncertain = s.scheduler();
  await afterUncertain.recover();
  await afterUncertain.tick();
  s.move('2027-02-03T18:00');
  await afterUncertain.tick();
  assert.equal(uncertain, 1);
  assert.equal(s.sent.length, 1);
  const jobs = (await s.store.read()).deliveries;
  assert.equal(jobs['briefing:evening:2027-02-02'].status, 'uncertain');
  assert.equal(jobs['briefing:evening:2027-02-03'].status, 'skipped');
  assert.equal(jobs['briefing:evening:2027-02-02'].text, undefined);
});

test('weekly suppression skips empty and unchanged occurrences and delivers changed deadlines', async t => {
  const s = await fixture(t);
  await s.selectDestination();
  await s.setWeekly('Weekly at eight', '08:00');
  const scheduler = s.scheduler();
  s.move('2027-02-01T08:00');
  await scheduler.tick();
  await s.store.change(state => state.tasks.push(task('task-overdue', 'Ongoing fixture', '2027-01-31')));
  s.move('2027-02-08T08:00');
  await scheduler.tick();
  s.move('2027-02-15T08:00');
  await scheduler.tick();
  await s.store.change(state => state.obligations.push({ id: 'adm-next', title: 'Renewal fixture', due: '2027-02-23', status: 'active' }));
  s.move('2027-02-22T08:00');
  await scheduler.tick();
  assert.equal(s.sent.length, 2);
  assert.match(s.sent[1], /Renewal fixture/);
  assert.deepEqual(Object.values((await s.store.read()).deliveries).map(job => job.status), ['skipped', 'sent', 'skipped', 'sent']);
});

test('an evening briefing waits for a transient Gmail-only result and respects cutoff after a source read', async t => {
  let attempts = 0;
  const s = await fixture(t, { calendar: emptyCalendar, gmail: { ...mailbox(),
    async connection() {
      if (++attempts === 1) throw new GmailError('Gmail could not be read.');
      return 'fixture-mailbox';
    }
  } });
  await s.selectDestination();
  await s.say('Evening at six', schedule('evening', '18:00'));
  s.move('2027-02-01T18:00');
  const scheduler = s.scheduler();
  await scheduler.tick();
  await scheduler.tick();
  assert.equal(attempts, 1);
  assert.deepEqual((await s.store.read()).deliveries, {});
  s.move('2027-02-01T18:01');
  await scheduler.tick();
  assert.equal(attempts, 2);
  assert.match(s.sent[0], /Gmail · 1 important inbox thread\b/);

  const started = Promise.withResolvers();
  const ended = Promise.withResolvers();
  const late = await fixture(t, { calendar: { async list() { started.resolve(); return ended.promise; } } });
  await late.selectDestination();
  await late.say('Evening at eleven thirty', schedule('evening', '23:30'));
  late.move('2027-02-01T23:59');
  const pending = late.scheduler().tick();
  await started.promise;
  late.move('2027-02-02T00:00');
  ended.resolve([event('Late read fixture', '2027-02-02')]);
  await pending;
  assert.equal(late.sent.length, 0);
  assert.deepEqual((await late.store.read()).deliveries, {});
});
