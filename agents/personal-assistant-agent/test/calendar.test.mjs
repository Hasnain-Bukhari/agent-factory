import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createAgent } from '../src/agent.mjs';
import { createCalendar } from '../src/calendar.mjs';
import { createScheduler, RejectedDelivery } from '../src/scheduler.mjs';
import { createStore } from '../src/storage.mjs';

const telegram = { channel: 'telegram', ownerId: '321' };
const whatsapp = { channel: 'whatsapp', ownerId: 'user:fixture' };
const time = (day, hhmm) => ({ dateTime: '2027-02-' + day + 'T' + hhmm + ':00+07:00', timeZone: 'Asia/Bangkok' });
const event = (id, summary, day, begin, end, extra = {}) => ({
  id, summary, start: time(day, begin), end: time(day, end), status: 'confirmed', etag: '"v1"',
  organizer: { self: true }, eventType: 'default', iCalUID: id + '@example.invalid', description: 'Keep this fixture detail', ...extra
});
const target = id => ({ id, search_start: null, search_end: null });
const update = (id, changes) => ({ op: 'calendar.update', ...target(id), scope: 'event',
  title: null, start: null, end: null, repeat: null, count: null, ...changes });
const cancel = (id, scope = 'event') => ({ op: 'calendar.cancel', ...target(id), scope });
const list = { op: 'calendar.list', start: '2027-02-02', end: '2027-02-28' };
const confirmation = preview => {
  const code = /confirm ([0-9a-f]{8})/.exec(preview);
  assert.ok(code, preview);
  return 'confirm ' + code[1];
};
const retryId = reply => {
  const id = /Reference (cal-[0-9a-f]{20})/.exec(reply);
  assert.ok(id, reply);
  return id[1];
};

async function fixture(t, initial = []) {
  const directory = await mkdtemp(path.join(tmpdir(), 'assistant-calendar-fixture-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const store = createStore(directory);
  await store.init();
  let at = '2027-02-01T03:00:00.000Z';
  const clock = () => new Date(at);
  const records = new Map(initial.map(item => [item.id, structuredClone(item)]));
  let revision = 1;
  let failBefore = false;
  let failAfter = false;
  let stale = false;
  let down = false;
  let connection = 'synthetic-consent-1';
  let afterRead;
  const writes = [];
  const json = (body, status = 200) => new Response(JSON.stringify(body), { status });
  const calendar = createCalendar({
    readCredentials: () => ({ client_id: 'fixture-client', client_secret: 'synthetic', refresh_token: connection }),
    async fetchImpl(input, options) {
      const url = new URL(input);
      if (url.hostname === 'oauth2.googleapis.com') return json({ access_token: 'synthetic-access', expires_in: 3600 });
      assert.match(url.pathname, /^\/calendar\/v3\/calendars\/primary\/events(?:\/|$)/);
      if (down) return json({}, 503);
      const id = url.pathname.split('/')[6];
      const current = records.get(id);
      if (options.method === 'GET') {
        if (id) {
          const response = current ? json(current) : json({}, 404);
          const callback = afterRead;
          afterRead = undefined;
          callback?.(current);
          return response;
        }
        const uid = url.searchParams.get('iCalUID');
        return json({ items: [...records.values()].filter(item => uid ? item.iCalUID === uid : !item.recurrence) });
      }
      assert.equal(url.searchParams.get('sendUpdates'), 'none');
      const body = options.body && JSON.parse(options.body);
      assert.equal(body?.attendees, undefined);
      writes.push({ method: options.method, id: id ?? body.id, body, etag: options.headers['if-match'] });
      if (failBefore) { failBefore = false; throw new Error('Fixture interruption before write'); }
      let saved;
      if (options.method === 'POST') {
        assert.equal(id, undefined);
        if (records.has(body.id)) return json({}, 409);
        saved = { ...body, status: 'confirmed', etag: '"v' + ++revision + '"', organizer: { self: true },
          eventType: 'default', iCalUID: body.id + '@example.invalid' };
      } else {
        if (!current) return json({}, 404);
        if (stale) {
          stale = false;
          current.etag = '"v' + ++revision + '"';
          current.description = 'Changed elsewhere just before the conditional write';
        }
        if (current.etag !== options.headers['if-match']) return json({}, 412);
        if (options.method === 'DELETE') saved = { id, status: 'cancelled', iCalUID: current.iCalUID, recurringEventId: current.recurringEventId };
        else {
          assert.equal(options.method, 'PATCH');
          saved = { ...current, ...body, etag: '"v' + ++revision + '"' };
        }
      }
      records.set(saved.id, saved);
      if (failAfter) { failAfter = false; throw new Error('Fixture interruption after write'); }
      return options.method === 'DELETE' ? new Response(null, { status: 204 }) : json(saved);
    }
  });
  const requests = new Map();
  const planning = new Map();
  const agent = () => createAgent({
    store: createStore(directory), calendar, clock,
    provider: {
      async route() { return { skills: ['calendar'], query: null }; },
      async plan(_, policy, input) {
        assert.match(policy, /name: calendar/);
        assert.ok(requests.has(input.ownerRequest), input.ownerRequest);
        const hold = planning.get(input.ownerRequest);
        if (hold) {
          planning.delete(input.ownerRequest);
          hold.entered.resolve();
          await hold.resume.promise;
        }
        return { actions: [requests.get(input.ownerRequest)], message: null };
      }
    }
  });
  return { agent, store, records, writes,
    afterNextRead: callback => { afterRead = callback; },
    register: (message, action) => { requests.set(message, action); return message; },
    holdPlan(message) {
      const entered = Promise.withResolvers();
      const resume = Promise.withResolvers();
      planning.set(message, { entered, resume });
      return { entered: entered.promise, resume: resume.resolve };
    },
    setTime: value => { at = value; }, interrupt: applied => { if (applied) failAfter = true; else failBefore = true; },
    staleWrite: () => { stale = true; }, setDown: value => { down = value; },
    changeConsent: () => { connection = 'synthetic-consent-2'; },
    scheduler: send => createScheduler({ store: createStore(directory), calendar, clock, send: {
      telegram: { ownerId: telegram.ownerId, send }
    } })
  };
}

test('calendar edits resolve exact stable targets and require current same-conversation approval', async t => {
  const f = await fixture(t, [event('first', 'Fixture check-in', '03', '10:00', '11:00'),
    event('second', 'Fixture check-in', '04', '10:00', '11:00')]);
  const agent = f.agent();
  const ambiguous = f.register('Rename the check-in', update('Fixture check-in', { title: 'Renamed fixture' }));
  assert.match(await agent.reply(ambiguous), /Which calendar event\?[\s\S]+1\. Fixture check-in[\s\S]+2\. Fixture check-in/);
  assert.match(await agent.reply('2'), /Fixture check-in[\s\S]*event:second[\s\S]*title to Renamed fixture/);
  const request = f.register('Rename the first check-in', update('event:first', { title: 'Renamed fixture' }));
  const listing = f.register('Show the fixture calendar', list);
  let preview = await agent.reply(request, telegram);
  assert.match(preview, /Fixture check-in[\s\S]*event:first[\s\S]*title to Renamed fixture/);
  assert.match(await agent.reply(confirmation(preview), whatsapp), /no matching active confirmation/);
  await agent.reply(listing, telegram);
  assert.match(await agent.reply(confirmation(preview), telegram), /no matching active confirmation/);

  preview = await agent.reply(request, telegram);
  f.records.get('first').etag = '"updated-externally"';
  assert.match(await agent.reply(confirmation(preview), telegram), /changed after preview/);
  assert.equal(f.writes.length, 0);
  preview = await agent.reply(request, telegram);
  f.staleWrite();
  assert.match(await agent.reply(confirmation(preview), telegram), /rejected the write because the event changed/);
  assert.equal(f.writes[0].etag, '"updated-externally"');
  assert.equal(f.records.get('first').summary, 'Fixture check-in');

  preview = await agent.reply(request, telegram);
  assert.match(await agent.reply(confirmation(preview), telegram), /Updated on Google Calendar[\s\S]*Renamed fixture/);
  assert.match(await agent.reply(confirmation(preview), telegram), /no matching active confirmation/);
  assert.equal(f.records.get('first').description, 'Changed elsewhere just before the conditional write');
  assert.equal(f.records.get('second').summary, 'Fixture check-in');
});

test('a newer request in the same conversation supersedes pending and in-flight Calendar previews', async t => {
  const f = await fixture(t, [event('solo', 'Fixture review', '03', '10:00', '11:00')]);
  const request = f.register('Cancel the fixture review', cancel('event:solo'));
  const listing = f.register('Show the fixture calendar', list);
  const agent = f.agent();
  const pending = await agent.reply(request, telegram);
  await f.agent().reply('x'.repeat(4001), telegram);
  assert.match(await agent.reply(confirmation(pending), telegram), /no matching active confirmation/);

  const hold = f.holdPlan(request);
  const older = agent.reply(request, telegram);
  try {
    await hold.entered;
    assert.match(await f.agent().reply(listing, telegram), /Fixture review/);
  } finally {
    hold.resume();
  }
  const stale = await older;
  assert.match(stale, /A newer request replaced this preview/);
  assert.doesNotMatch(stale, /confirm [a-f0-9]{8}/i);
  assert.equal((await f.store.read()).confirmations['telegram:' + telegram.ownerId], undefined);
  assert.deepEqual(f.writes, []);

  const fresh = await f.agent().reply(request, telegram);
  await agent.reply(listing, whatsapp);
  assert.match(await agent.reply(confirmation(fresh), telegram), /Cancelled on Google Calendar/);
  assert.deepEqual(f.writes.map(entry => entry.method), ['DELETE']);
});

test('a date-only move preserves the time and duration and updates the linked reminder after verification', async t => {
  const f = await fixture(t, [event('appointment', 'Fixture appointment', '02', '23:15', '23:59', {
    end: time('03', '00:30')
  })]);
  const agent = f.agent();
  await f.store.change(state => { state.settings.destination = telegram; });
  const prep = f.register('Remind me an hour before the appointment', {
    op: 'calendar.prepare_reminder', ...target('event:appointment'), lead_minutes: 60
  });
  assert.match(await agent.reply(prep), /Scheduled preparation reminder/);
  const old = (await f.store.read()).reminders[0];
  const move = f.register('Move tomorrow’s appointment to Friday and adjust its reminder.', update('', {
    search_start: '2027-02-02', search_end: '2027-02-03', start: '2027-02-05'
  }));
  const second = event('second', 'Fixture second appointment', '02', '10:00', '11:30');
  f.records.set(second.id, second);
  assert.match(await agent.reply(move), /Which calendar event\?[\s\S]*1\. Fixture second appointment[\s\S]*2\. Fixture appointment/);
  f.records.delete(second.id);
  const preview = await agent.reply(move);
  assert.match(preview, /2027-02-05 23:15 to 2027-02-06 00:30[\s\S]*linked to this event will follow/);
  assert.deepEqual((await f.store.read()).reminders[0], old);

  f.interrupt(true);
  const uncertain = await agent.reply(confirmation(preview));
  assert.match(uncertain, /did not confirm/);
  assert.deepEqual((await f.store.read()).reminders[0], old);
  const retry = f.register('Verify the interrupted move', { op: 'calendar.retry', id: retryId(uncertain) });
  const restarted = f.agent();
  assert.match(await restarted.reply(confirmation(await restarted.reply(retry))), /Updated on Google Calendar/);
  assert.equal(f.writes.length, 1);
  assert.equal(f.records.get('appointment').start.dateTime, '2027-02-05T16:15:00.000Z');
  assert.equal(f.records.get('appointment').end.dateTime, '2027-02-05T17:30:00.000Z');
  const moved = (await f.store.read()).reminders[0];
  assert.equal(moved.id, old.id);
  assert.equal(moved.nextAt, '2027-02-05T15:15:00.000Z');

  const messages = [];
  const scheduler = f.scheduler(async text => messages.push(text));
  f.setTime(old.nextAt);
  await scheduler.tick();
  assert.deepEqual(messages, []);
  f.setTime(moved.nextAt);
  await scheduler.tick();
  assert.equal(messages.length, 1);
  assert.match(messages[0], /Event starts 2027-02-05 23:15/);
});

test('calendar moves recheck timed and all-day overlaps and disallow guest or special event writes', async t => {
  const f = await fixture(t, [
    event('solo', 'Fixture session', '03', '10:00', '11:00'),
    event('guest', 'Fixture with guest', '03', '12:00', '13:00', { attendees: [{ self: false }] }),
    event('special', 'Fixture focus', '03', '13:00', '14:00', { eventType: 'focusTime' }),
    event('other', 'Fixture invitation', '03', '14:00', '15:00', { organizer: { self: false } }),
    event('all-day', 'Fixture all-day', '03', '00:00', '01:00', { start: { date: '2027-02-05' }, end: { date: '2027-02-06' } })
  ]);
  const agent = f.agent();
  for (const id of ['guest', 'special', 'other']) {
    assert.match(await agent.reply(f.register('Cancel ' + id, cancel('event:' + id))), /personally organized events with no guests/);
  }
  const colliding = f.register('Move to the all-day conflict', update('event:solo', { start: '2027-02-05T09:00', end: '2027-02-05T10:00' }));
  assert.match(await agent.reply(colliding), /conflicts[\s\S]*Fixture all-day/);
  const request = f.register('Move the private session', update('event:solo', { start: '2027-02-03T10:30', end: '2027-02-03T11:30' }));
  const preview = await agent.reply(request);
  f.records.set('new-conflict', event('new-conflict', 'Fixture late conflict', '03', '11:00', '12:00'));
  assert.match(await agent.reply(confirmation(preview)), /rechecked|checked again before the write/);
  assert.equal(f.writes.length, 0);
  f.records.delete('new-conflict');
  assert.match(await agent.reply(confirmation(await agent.reply(request))), /Updated on Google Calendar/);
  assert.equal(f.records.get('solo').start.dateTime, '2027-02-03T03:30:00.000Z');
  const allDay = f.register('Move the all-day event', update('event:all-day', { start: '2027-02-06', end: '2027-02-07' }));
  assert.match(await agent.reply(confirmation(await agent.reply(allDay))), /Updated on Google Calendar[\s\S]*2027-02-06 \(all day\)/);
});

test('calendar writes recover after a lost update or cancellation reply without repeating the write', async t => {
  const f = await fixture(t, [event('solo', 'Fixture before edit', '03', '10:00', '11:00')]);
  const first = f.agent();
  const request = f.register('Rename the fixture event', update('event:solo', { title: 'Fixture after edit' }));
  f.interrupt(true);
  const failed = await first.reply(confirmation(await first.reply(request, telegram)), telegram);
  assert.doesNotMatch(failed, /Updated on Google Calendar/);
  const key = retryId(failed);
  assert.equal((await f.store.read()).calendarWrites[key].attempted, true);
  const second = f.agent();
  const retry = f.register('Retry update ' + key, { op: 'calendar.retry', id: key });
  assert.match(await second.reply(retry, whatsapp), /no matching retryable Calendar action/);
  const preview = await second.reply(retry, telegram);
  assert.equal(f.writes.length, 1);
  assert.match(await second.reply(confirmation(preview), telegram), /Updated on Google Calendar/);
  assert.equal(f.writes.length, 1);
  assert.equal((await f.store.read()).calendarWrites[key].status, 'completed');

  const removal = f.register('Cancel the edited fixture', cancel('event:solo'));
  f.interrupt(true);
  const cancelled = await second.reply(confirmation(await second.reply(removal, telegram)), telegram);
  const deleteKey = retryId(cancelled);
  const retryDelete = f.register('Retry cancellation ' + deleteKey, { op: 'calendar.retry', id: deleteKey });
  const restarted = f.agent();
  assert.match(await restarted.reply(confirmation(await restarted.reply(retryDelete, telegram)), telegram), /Google Calendar confirms cancellation/);
  assert.deepEqual(f.writes.map(entry => entry.method), ['PATCH', 'DELETE']);
});

test('an interrupted insert can resume with a fresh approval and keeps the same Google ID', async t => {
  const f = await fixture(t);
  const agent = f.agent();
  const request = f.register('Create the fixture lunch', { op: 'calendar.create', title: 'Fixture lunch',
    start: '2027-02-03T12:00', end: '2027-02-03T13:00' });
  f.interrupt(false);
  const failure = await agent.reply(confirmation(await agent.reply(request)));
  const key = retryId(failure);
  const retry = f.register('Retry the fixture lunch ' + key, { op: 'calendar.retry', id: key });
  const later = f.agent();
  const retryPreview = await later.reply(retry);
  assert.equal(f.writes.length, 1);
  f.setTime('2027-02-01T03:11:00.000Z');
  assert.match(await later.reply(confirmation(retryPreview)), /no matching active confirmation/);
  assert.equal(f.writes.length, 1);
  assert.match(await later.reply(confirmation(await later.reply(retry))), /Created on Google Calendar/);
  assert.equal(f.writes[0].id, f.writes[1].id);
  assert.equal(f.records.size, 1);
});

test('calendar approvals and retries stay with the connection that produced the preview', async t => {
  const f = await fixture(t, [event('solo', 'Fixture appointment', '03', '10:00', '11:00')]);
  const agent = f.agent();
  const request = f.register('Cancel the connected fixture', cancel('event:solo'));
  const preview = await agent.reply(request);
  f.changeConsent();
  const reply = await agent.reply(confirmation(preview));
  assert.match(reply, /connection changed/);
  assert.equal(f.writes.length, 0);
  assert.equal(f.records.get('solo').status, 'confirmed');
});

test('recurring events check each occurrence and distinguish series changes from a single exception', async t => {
  const parent = event('series-master', 'Fixture rehearsal', '08', '10:00', '11:00', { recurrence: ['RRULE:COUNT=3;FREQ=WEEKLY'] });
  const instance = event('series-master_20270215T030000Z', 'Fixture rehearsal', '15', '10:00', '11:00', {
    iCalUID: parent.iCalUID, recurringEventId: parent.id, originalStartTime: time('15', '10:00')
  });
  const { id: instanceId } = instance;
  const f = await fixture(t, [parent, instance, event('busy', 'Fixture following week', '10', '10:00', '11:00')]);
  const agent = f.agent();
  const creation = f.register('Create the weekly review', { op: 'calendar.create_series', title: 'Fixture review',
    start: '2027-02-03T10:00', end: '2027-02-03T11:00', repeat: '1 week', count: 3 });
  assert.match(await agent.reply(creation), /conflicts[\s\S]*Fixture following week/);
  f.records.delete('busy');
  assert.match(await agent.reply(confirmation(await agent.reply(creation))), /Created on Google Calendar/);
  assert.deepEqual(f.writes[0].body.recurrence, ['RRULE:FREQ=WEEKLY;INTERVAL=1;COUNT=3']);
  const withoutScope = f.register('Cancel one ambiguous recurring fixture', cancel('event:' + instanceId));
  assert.match(await agent.reply(withoutScope), /one occurrence or the entire recurring series/);
  const occurrence = f.register('Change only the February 15 rehearsal', update('event:' + instanceId, { scope: 'occurrence', title: 'Fixture exception' }));
  assert.match(await agent.reply(confirmation(await agent.reply(occurrence))), /Updated on Google Calendar/);
  assert.equal(f.records.get(parent.id).summary, 'Fixture rehearsal');
  assert.equal(f.records.get(instanceId).summary, 'Fixture exception');

  const seriesEdit = f.register('Rename the entire rehearsal series', update('series:' + parent.id, { scope: 'series', title: 'Fixture whole series' }));
  assert.match(await agent.reply(confirmation(await agent.reply(seriesEdit))), /Updated on Google Calendar/);
  assert.equal(f.records.get(parent.id).summary, 'Fixture whole series');
  const seriesCancel = f.register('Cancel the entire rehearsal series', cancel('series:' + parent.id, 'series'));
  const preview = await agent.reply(seriesCancel);
  assert.match(preview, /entire series \(past and future\)/);
  f.records.get(instanceId).attendees = [{ self: false }];
  f.records.get(instanceId).etag = '"guest-invited"';
  assert.match(await agent.reply(confirmation(preview)), /occurrence with guests/);
  assert.equal(f.writes.filter(write => write.method === 'DELETE').length, 0);
  f.records.get(instanceId).attendees = [];
  const one = f.register('Cancel only the February 15 rehearsal', cancel('event:' + instanceId, 'occurrence'));
  assert.match(await agent.reply(confirmation(await agent.reply(one))), /Cancelled on Google Calendar/);
  assert.equal(f.records.get(parent.id).status, 'confirmed');
  assert.match(await agent.reply(confirmation(await agent.reply(seriesCancel))), /Cancelled on Google Calendar/);
  assert.equal(f.records.get(parent.id).status, 'cancelled');
});

test('slot suggestions honor busy events, Bangkok hours, duration and API availability', async t => {
  const f = await fixture(t, [
    event('busy', 'Fixture early appointment', '03', '09:00', '10:00'),
    event('transparent', 'Fixture free note', '03', '10:00', '11:00', { transparency: 'transparent' }),
    event('declined', 'Fixture declined invitation', '03', '10:15', '11:00', { attendees: [{ self: true, responseStatus: 'declined' }] }),
    event('long', 'Fixture later appointment', '03', '11:00', '12:30'),
    event('all-day', 'Fixture following day', '04', '00:00', '01:00', { start: { date: '2027-02-04' }, end: { date: '2027-02-05' } })
  ]);
  const agent = f.agent();
  const request = f.register('Suggest time for a 45 minute fixture', { op: 'calendar.slots', start: '2027-02-03', end: '2027-02-05',
    duration_minutes: 45, day_start: '09:00', day_end: '13:00' });
  const suggestions = await agent.reply(request);
  assert.match(suggestions, /2027-02-03 10:00 to 2027-02-03 11:00 · suggested 2027-02-03 10:00 to 2027-02-03 10:45/);
  assert.doesNotMatch(suggestions, /12:30|2027-02-04/);
  f.setDown(true);
  assert.match(await agent.reply(request), /could not be read/);
  assert.equal(f.writes.length, 0);
});

test('whole-series retiming checks the new rule and rejects exceptions added after preview', async t => {
  const parent = event('series-master', 'Fixture review', '05', '10:00', '11:00', { recurrence: ['RRULE:COUNT=3;FREQ=WEEKLY'] });
  const f = await fixture(t, [parent]);
  const agent = f.agent();
  const request = f.register('Move the full fixture review to 2 PM every day for three meetings', update('series:' + parent.id, {
    scope: 'series', start: '2027-02-05T14:00', end: '2027-02-05T15:00', repeat: '1 day', count: 3
  }));
  const preview = await agent.reply(request);
  const conflict = event('third-day-conflict', 'Fixture blocked third date', '07', '14:30', '15:30');
  f.records.set(conflict.id, conflict);
  assert.match(await agent.reply(confirmation(preview)), /conflicts[\s\S]*Fixture blocked third date/);
  f.records.delete(conflict.id);
  const anotherPreview = await agent.reply(request);
  const exception = { id: 'cancelled-exception', status: 'cancelled', iCalUID: parent.iCalUID, recurringEventId: parent.id };
  f.records.set(exception.id, exception);
  assert.match(await agent.reply(confirmation(anotherPreview)), /changed after preview/);
  assert.equal(f.writes.length, 0);
  assert.match(await agent.reply(request), /series with no exceptions/);
  f.records.delete(exception.id);
  assert.match(await agent.reply(confirmation(await agent.reply(request))), /Updated on Google Calendar/);
  assert.equal(f.records.get(parent.id).start.dateTime, '2027-02-05T07:00:00.000Z');
  assert.deepEqual(f.records.get(parent.id).recurrence, ['RRULE:FREQ=DAILY;INTERVAL=1;COUNT=3']);
});

test('event preparation uses fresh dates, survives restart and suppresses cancellation and duplicate delivery', async t => {
  const f = await fixture(t, [event('move', 'Fixture workshop', '03', '11:00', '12:00'),
    event('close', 'Fixture appointment', '03', '11:00', '12:00')]);
  await f.store.change(state => { state.settings.destination = { ...telegram }; });
  const agent = f.agent();
  const prep = id => ({ op: 'calendar.prepare_reminder', ...target('event:' + id), lead_minutes: 60 });
  const a = f.register('Remind me an hour before the fixture workshop', prep('move'));
  const b = f.register('Remind me an hour before the fixture appointment', prep('close'));
  f.afterNextRead(record => { record.summary = 'Fixture revised workshop'; });
  assert.match(await agent.reply(a), /event changed while I was checking/);
  assert.equal((await f.store.read()).reminders.length, 0);
  assert.match(await agent.reply(a), /Scheduled preparation reminder/);
  assert.match(await agent.reply(b), /Scheduled preparation reminder/);
  const messages = [];
  const scheduler = f.scheduler(async value => messages.push(value));
  await scheduler.tick();
  f.records.get('move').start = time('03', '12:00');
  f.records.get('move').end = time('03', '13:00');
  f.records.get('close').status = 'cancelled';
  f.setTime('2027-02-03T03:00:00.000Z');
  await scheduler.tick();
  assert.deepEqual(messages, []);
  assert.deepEqual((await f.store.read()).reminders.map(item => item.status), ['pending', 'cancelled']);

  f.setTime('2027-02-03T04:00:00.000Z');
  f.setDown(true);
  await scheduler.tick();
  assert.deepEqual(messages, []);
  f.setDown(false);
  const restarted = f.scheduler(async value => messages.push(value));
  await restarted.recover();
  await Promise.all([restarted.tick(), f.scheduler(async value => messages.push(value)).tick()]);
  assert.equal(messages.length, 1);
  assert.match(messages[0], /Fixture revised workshop[\s\S]*2027-02-03 12:00/);
  f.setTime('2027-02-03T04:01:10.000Z');
  await restarted.tick();
  assert.equal(messages.length, 1);
});

test('a missing Calendar event suppresses delivery and stops polling after the grace period', async t => {
  const f = await fixture(t, [event('missing-later', 'Missing fixture appointment', '03', '11:00', '12:00')]);
  await f.store.change(state => { state.settings.destination = telegram; });
  const agent = f.agent();
  const prep = f.register('Prepare for the fixture appointment', {
    op: 'calendar.prepare_reminder', ...target('event:missing-later'), lead_minutes: 60
  });
  assert.match(await agent.reply(prep), /Scheduled preparation reminder/);
  f.records.delete('missing-later');
  const scheduler = f.scheduler(async () => assert.fail('An unverified Calendar event sent a reminder.'));
  f.setTime('2027-02-03T03:00:00.000Z');
  await scheduler.tick();
  assert.equal((await f.store.read()).reminders[0].status, 'pending');
  f.setTime('2027-02-04T04:00:00.000Z');
  await scheduler.tick();
  const state = await f.store.read();
  assert.equal(state.reminders[0].status, 'cancelled');
  assert.deepEqual(state.deliveries, {});
});

test('a calendar-linked notification retry checks cancellation before sending again', async t => {
  const f = await fixture(t, [event('close', 'Fixture appointment', '03', '11:00', '12:00')]);
  await f.store.change(state => { state.settings.destination = { ...telegram }; });
  const agent = f.agent();
  const request = f.register('Prepare for the fixture appointment', { op: 'calendar.prepare_reminder', ...target('event:close'), lead_minutes: 60 });
  assert.match(await agent.reply(request), /Scheduled preparation reminder/);
  let sends = 0;
  const scheduler = f.scheduler(async () => {
    sends++;
    throw new RejectedDelivery({ retrySeconds: 10 });
  });
  f.setTime('2027-02-03T03:00:00.000Z');
  await scheduler.tick();
  assert.equal(sends, 1);
  assert.equal(Object.values((await f.store.read()).deliveries)[0].status, 'retry');
  f.setTime('2027-02-03T03:00:10.000Z');
  f.records.get('close').status = 'cancelled';
  await scheduler.tick();
  assert.equal(sends, 1);
  assert.equal(Object.values((await f.store.read()).deliveries)[0].status, 'skipped');
});
