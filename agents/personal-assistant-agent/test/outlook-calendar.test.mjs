import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import { createAgent } from '../src/agent.mjs';
import { createSelectedCalendar, setCalendarProvider } from '../src/calendar-selection.mjs';
import { connectOutlookCalendar, createOutlookCalendar } from '../src/outlook-calendar.mjs';
import { createScheduler } from '../src/scheduler.mjs';
import { createStore } from '../src/storage.mjs';

const client = '11111111-1111-4111-8111-111111111111';
const grant = '22222222-2222-4222-8222-222222222222';
const otherGrant = '33333333-3333-4333-8333-333333333333';
const graph = 'https://graph.microsoft.com';
const collection = '/v1.0/me/calendar/events';
const view = '/v1.0/me/calendar/calendarView';
const destination = { channel: 'telegram', ownerId: '321' };
const start = '2027-02-01T01:00:00.000Z';
const zone = 'SE Asia Standard Time';
const timestamp = dateTime => ({ dateTime: dateTime + ':00.0000000', timeZone: zone });
const token = (extra = {}) => ({ access_token: 'outlook-fixture-access', expires_in: 3600, scope: 'Calendars.ReadWrite', ...extra });
const event = (id, subject, from, to, extra = {}) => ({ id, subject, type: 'singleInstance', start: timestamp(from), end: timestamp(to),
  isOrganizer: true, isCancelled: false, isOnlineMeeting: false, attendees: [], showAs: 'busy', ...extra });
const list = { op: 'calendar.list', start: '2027-02-02', end: '2027-02-05' };
const create = (title, at) => ({ op: 'calendar.create', title, start: at + 'T09:30', end: at + 'T10:30' });
const prep = id => ({ op: 'calendar.prepare_reminder', id, search_start: null, search_end: null, lead_minutes: 60 });
const confirm = preview => {
  const code = /confirm ([a-f0-9]{8})/u.exec(preview)?.[1];
  assert.ok(code, preview);
  return 'confirm ' + code;
};

async function syntheticStore(t) {
  const directory = await mkdtemp(path.join(tmpdir(), 'assistant-outlook-test-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const store = createStore(directory);
  await store.init();
  return store;
}

async function fixture(t, initial = []) {
  const store = await syntheticStore(t);
  const records = new Map(initial.map(item => [item.id, item]));
  const requests = [];
  const posts = [];
  const plans = new Map();
  let now = start;
  let credentials = { client_id: client, tenant: 'common', grant_id: grant, refresh_token: 'fixture-refresh' };
  let outcome;
  let redirectPage;
  let hold;
  let googleReads = 0;
  const googleRecords = new Map();
  const outlook = createOutlookCalendar({ readCredentials: () => credentials,
    rotateCredentials(previous, updated) {
      assert.equal(previous.grant_id, updated.grant_id);
      credentials = updated;
    },
    async fetchImpl(input, options) {
      const url = new URL(input);
      requests.push([url, options.method]);
      if (url.origin === 'https://login.microsoftonline.com') {
        assert.equal(options.body.get('grant_type'), 'refresh_token');
        assert.equal(options.body.get('client_secret'), null);
        return Response.json(token({ refresh_token: 'fixture-rotated' }));
      }
      assert.equal(url.origin, graph);
      assert.equal(options.redirect, 'error');
      assert.match(options.headers.prefer, /ImmutableId/);
      if (url.pathname === view) {
        assert.ok(url.searchParams.get('startDateTime').endsWith('Z'));
        if (hold) {
          const waiting = hold;
          hold = null;
          waiting.entered.resolve();
          await waiting.release.promise;
        }
        if (redirectPage) return Response.json({ value: [], '@odata.nextLink': redirectPage });
        return Response.json({ value: [...records.values()].filter(item => item.type !== 'seriesMaster') });
      }
      if (options.method === 'POST') {
        assert.equal(url.pathname, collection);
        const body = JSON.parse(options.body);
        assert.deepEqual(body.attendees, []);
        assert.equal(body.isReminderOn, false);
        assert.equal(body.start.timeZone, zone);
        posts.push(body);
        if (outcome === 'lost-before') throw new Error('Fixture did not accept the event');
        const id = 'graph+fixture/' + posts.length + '=';
        records.set(id, { ...body, id, type: body.recurrence ? 'seriesMaster' : 'singleInstance', isOrganizer: true, isOnlineMeeting: false });
        if (outcome === 'lost-after') throw new Error('Fixture lost the response');
        return Response.json({ id }, { status: 201 });
      }
      if (url.pathname === collection) {
        const filter = url.searchParams.get('$filter');
        assert.match(filter, /singleValueExtendedProperties/);
        const id = /ep\/value eq '([a-f0-9]{32})'/u.exec(filter)?.[1];
        return Response.json({ value: [...records.values()].filter(item => item.transactionId === id).map(({ id }) => ({ id })) });
      }
      const item = records.get(decodeURIComponent(url.pathname.slice(collection.length + 1)));
      return item ? Response.json(item) : Response.json({}, { status: 404 });
    } });
  const google = {
    async connection() { return 'google-fixture-account'; },
    async list() { googleReads++; return []; },
    async get(id, connection) {
      assert.equal(connection, 'google-fixture-account');
      assert.ok(googleRecords.has(id), 'An Outlook reference reached Google');
      return googleRecords.get(id);
    },
    async insert() { assert.fail('An Outlook approval reached Google'); }
  };
  const clock = () => new Date(now);
  const calendar = createSelectedCalendar({ store, google, outlook });
  const agent = createAgent({ store, calendar, clock, provider: {
    route: async () => ({ skills: ['calendar'], query: null }),
    plan: async (_skills, _policy, input) => ({ message: null, actions: [plans.get(input.ownerRequest)] })
  } });
  await setCalendarProvider(store, 'outlook');
  return {
    store, calendar, records, requests, posts, agent, clock, googleReads: () => googleReads, googleRecords,
    plan(message, action) { plans.set(message, action); return message; },
    time(at) { now = at; },
    outcome(mode) { outcome = mode; },
    replaceGrant() { credentials = { ...credentials, grant_id: otherGrant }; },
    page(url) { redirectPage = url; },
    holdView() {
      hold = { entered: Promise.withResolvers(), release: Promise.withResolvers() };
      return { entered: hold.entered.promise, release: hold.release.resolve };
    },
    scheduler(send) { return createScheduler({ store, calendar, clock, send: { telegram: { ownerId: destination.ownerId, send } } }); }
  };
}

test('Outlook desktop consent uses state, PKCE, public-client credentials and exact scopes', async () => {
  let handler;
  let saved;
  let challenge;
  const serverFactory = callback => {
    handler = callback;
    return Object.assign(new EventEmitter(), {
      listen(port, host, next) { assert.equal(port, 0); assert.equal(host, '127.0.0.1'); next(); },
      address: () => ({ port: 34567 }), closeAllConnections() {}, close() {}
    });
  };
  const deliver = url => {
    let status;
    handler({ method: 'GET', url: String(url) }, { writeHead(code) { status = code; return this; }, end() {} });
    return status;
  };
  const options = {
    clientId: client, tenant: 'consumers', serverFactory,
    async launch(value) {
      const url = new URL(value);
      assert.equal(url.origin + url.pathname, 'https://login.microsoftonline.com/consumers/oauth2/v2.0/authorize');
      assert.equal(url.searchParams.get('scope'), graph + '/Calendars.ReadWrite offline_access');
      assert.equal(url.searchParams.get('code_challenge_method'), 'S256');
      assert.equal(url.searchParams.get('redirect_uri'), 'http://localhost:34567/oauth');
      challenge = url.searchParams.get('code_challenge');
      const callback = new URL(url.searchParams.get('redirect_uri'));
      callback.search = new URLSearchParams({ state: 'wrong', code: 'fixture-code' });
      assert.equal(deliver(callback), 400);
      callback.searchParams.set('state', url.searchParams.get('state'));
      assert.equal(deliver(callback), 200);
    },
    saveCredentials(value) { saved = value; }
  };
  await connectOutlookCalendar({ ...options, async fetchImpl(url, request) {
    assert.equal(url, 'https://login.microsoftonline.com/consumers/oauth2/v2.0/token');
    assert.equal(request.body.get('client_secret'), null);
    assert.equal(request.body.get('code'), 'fixture-code');
    assert.equal(createHash('sha256').update(request.body.get('code_verifier')).digest('base64url'), challenge);
    return Response.json(token({ refresh_token: 'fixture-refresh' }));
  } });
  assert.deepEqual(Object.keys(saved).sort(), ['client_id', 'grant_id', 'refresh_token', 'tenant']);
  assert.equal(saved.tenant, 'consumers');
  saved = undefined;
  await assert.rejects(connectOutlookCalendar({ ...options,
    fetchImpl: async () => Response.json(token({ scope: 'Calendars.ReadWrite Mail.Read', refresh_token: 'fixture-refresh' })) }), /authorization is unavailable/);
  assert.equal(saved, undefined);
});

test('Outlook reads and slots share Bangkok boundaries and reject untrusted pagination', async t => {
  const f = await fixture(t, [
    event('busy+id/1=', 'Bangkok all-day', '2027-02-02T00:00', '2027-02-03T00:00', { isAllDay: true }),
    event('utc', 'UTC fixture', '2027-02-03T00:00', '2027-02-03T00:30', {
      start: { dateTime: '2027-02-03T02:00:00.0000000', timeZone: 'UTC' }, end: { dateTime: '2027-02-03T02:30:00', timeZone: 'UTC' }
    }),
    event('free', 'Free fixture', '2027-02-03T09:30', '2027-02-03T11:00', { showAs: 'free' })
  ]);
  const read = f.plan('List appointments', list);
  const found = await f.agent.reply(read);
  assert.match(found, /^Outlook Calendar[\s\S]*Bangkok all-day · 2027-02-02 \(all day\).*event:outlook\.[a-f0-9]{24}:busy\+id\/1=[\s\S]*UTC fixture · 2027-02-03 09:00/);
  const conflicting = f.plan('Try an event during the all-day booking', create('Fixture blocked', '2027-02-02'));
  assert.match(await f.agent.reply(conflicting), /Outlook Calendar conflicts[\s\S]*Bangkok all-day/);
  const slots = f.plan('Find an available hour', { op: 'calendar.slots', start: '2027-02-03', end: '2027-02-04',
    duration_minutes: 60, day_start: '09:00', day_end: '12:00' });
  assert.match(await f.agent.reply(slots), /09:30 to 2027-02-03 12:00/);
  f.page('https://unverified.example.invalid' + view);
  assert.match(await f.agent.reply(read), /unverified event list/);
  assert.equal(f.requests.some(([url]) => url.hostname === 'unverified.example.invalid'), false);
  assert.equal(f.googleReads(), 0);
});

test('Outlook creation requires approval and reconciles a lost receipt without repeating the write', async t => {
  const f = await fixture(t);
  const request = f.plan('Add a recurring sample review', { op: 'calendar.create_series', title: 'Fixture review', start: '2027-02-03T09:30',
    end: '2027-02-03T10:30', count: 3, repeat: '1 week' });
  const preview = await f.agent.reply(request);
  assert.match(preview, /no guests.*Outlook Calendar/);
  assert.equal(f.posts.length, 0);
  f.outcome('lost-after');
  const uncertain = await f.agent.reply(confirm(preview));
  const id = /Reference (cal-[a-f0-9]{20})/u.exec(uncertain)?.[1];
  assert.ok(id, uncertain);
  assert.equal(f.posts[0].recurrence.pattern.daysOfWeek[0], 'wednesday');
  const verify = f.plan('Verify the Outlook creation', { op: 'calendar.retry', id });
  assert.match(await f.agent.reply(confirm(await f.agent.reply(verify))), /Created on Outlook Calendar[\s\S]*event:outlook/);
  assert.equal(f.posts.length, 1);
  assert.equal((await f.store.read()).calendarWrites[id].status, 'completed');

  const missing = f.plan('Add a different sample event', create('Different fixture', '2027-02-04'));
  f.outcome('lost-before');
  const second = /Reference (cal-[a-f0-9]{20})/u.exec(await f.agent.reply(confirm(await f.agent.reply(missing))))?.[1];
  assert.ok(second);
  const retry = f.plan('Verify the missing Outlook creation', { op: 'calendar.retry', id: second });
  assert.match(await f.agent.reply(confirm(await f.agent.reply(retry))), /will keep the submission claim/);
  assert.match(await f.agent.reply(confirm(await f.agent.reply(missing))), /matching Outlook creation already needs review/);
  assert.equal(f.posts.length, 2);

  f.outcome('success');
  const fresh = f.plan('Add a final sample event', create('Verified fixture', '2027-02-05'));
  const saved = await f.agent.reply(confirm(await f.agent.reply(fresh)));
  assert.match(saved, /Created on Outlook Calendar[\s\S]*Verified fixture.*event:outlook\.[a-f0-9]{24}:graph\+fixture\/3=/);
  assert.equal(f.posts.length, 3);
  assert.equal(f.requests.at(-1)[1], 'GET');
});

test('provider and account changes invalidate Outlook references and approvals', async t => {
  const f = await fixture(t, [event('linked', 'Fixture event', '2027-02-03T11:00', '2027-02-03T12:00')]);
  const listing = f.plan('List appointments', list);
  const reference = /\[(event:outlook\.[^\]]+)\]/u.exec(await f.agent.reply(listing))?.[1];
  assert.ok(reference);
  const link = f.plan('Prepare for my event', prep(reference));
  const action = f.plan('Add a sample review', create('Fixture review', '2027-02-04'));
  const confirmOld = confirm(await f.agent.reply(action));
  await setCalendarProvider(f.store, 'google');
  assert.match(await f.agent.reply(confirmOld), /no matching active confirmation/);
  assert.match(await f.agent.reply(link), /another connection or an older listing/);
  assert.equal(f.posts.length, 0);
  await setCalendarProvider(f.store, 'outlook');
  const confirmOtherAccount = confirm(await f.agent.reply(action));
  f.replaceGrant();
  assert.match(await f.agent.reply(confirmOtherAccount), /provider or account changed/);
  assert.match(await f.agent.reply(link), /another connection or an older listing/);
  assert.equal(f.posts.length, 0);
  assert.match(await f.agent.reply(f.plan('Cancel the event', { op: 'calendar.cancel', id: 'Fixture event',
    search_start: null, search_end: null, scope: 'event' })), /Move or cancel this event in Outlook/);
});

test('switching away and back rejects a slow preview that was still reading the old selection', async t => {
  const f = await fixture(t);
  const request = f.plan('Add a sample review', create('Fixture review', '2027-02-04'));
  const hold = f.holdView();
  const reply = f.agent.reply(request);
  try {
    await hold.entered;
    await setCalendarProvider(f.store, 'none');
    await setCalendarProvider(f.store, 'outlook');
  } finally {
    hold.release();
  }
  assert.match(await reply, /selected calendar changed/);
  assert.deepEqual((await f.store.read()).confirmations, {});
  assert.equal(f.posts.length, 0);
});

test('a saved Google reminder retains its legacy connection and delivers after selecting Google again', async t => {
  const f = await fixture(t);
  const startsAt = '2027-02-03T04:00:00.000Z';
  const due = '2027-02-03T03:00:00.000Z';
  const id = 'google-event';
  f.googleRecords.set(id, { id, title: 'Legacy fixture', start: startsAt, end: '2027-02-03T05:00:00.000Z', allDay: false });
  await f.store.change(state => {
    state.settings.destination = destination;
    state.reminders.push({ id: 'rem-googlelegacy0000', title: 'Prepare for Legacy fixture', nextAt: due, anchor: due,
      status: 'pending', repeat: null, updatedAt: start, eventLink: { id, startsAt, title: 'Legacy fixture', leadMinutes: 60, connection: 'google-fixture-account' } });
  });
  const messages = [];
  const scheduler = f.scheduler(async text => messages.push(text));
  f.time(due);
  await scheduler.tick();
  assert.deepEqual(messages, []);
  await setCalendarProvider(f.store, 'google');
  await scheduler.tick();
  assert.equal(messages.length, 1);
  assert.match(messages[0], /Legacy fixture/);
});

test('a linked reminder follows an external Outlook move and pauses with neither selected', async t => {
  const item = event('linked', 'Fixture event', '2027-02-03T11:00', '2027-02-03T12:00');
  const f = await fixture(t, [item]);
  await f.store.change(state => { state.settings.destination = destination; });
  const link = f.plan('Prepare for the fixture event', prep('Fixture event'));
  assert.match(await f.agent.reply(confirm(await f.agent.reply(link))), /Scheduled preparation reminder/);
  const deliveries = [];
  const scheduler = f.scheduler(async text => deliveries.push(text));
  await setCalendarProvider(f.store, 'none');
  const count = f.requests.length;
  f.time('2027-02-03T03:00:00.000Z');
  await scheduler.tick();
  assert.equal(f.requests.length, count);
  assert.deepEqual(deliveries, []);
  assert.match(await f.agent.reply(f.plan('List appointments', list)), /No calendar provider is selected/);
  f.records.set(item.id, { ...item, start: timestamp('2027-02-04T11:00'), end: timestamp('2027-02-04T12:00') });
  await setCalendarProvider(f.store, 'outlook');
  await scheduler.tick();
  const [reminder] = (await f.store.read()).reminders;
  assert.equal(reminder.nextAt, '2027-02-04T03:00:00.000Z');
  f.time(reminder.nextAt);
  await scheduler.tick();
  await f.scheduler(async text => deliveries.push(text)).tick();
  assert.equal(deliveries.length, 1);
  assert.match(deliveries[0], /Event starts 2027-02-04 11:00/);
});

test('fresh CLI processes select Google, Outlook and neither with isolated fixtures', async t => {
  const store = await syntheticStore(t);
  const cwd = new URL('../', import.meta.url);
  const preload = 'data:text/javascript,' + encodeURIComponent(`
    import cp from 'node:child_process';
    import { syncBuiltinESMExports } from 'node:module';
    const mode=process.env.PA_TEST_PROVIDER;
    cp.execFileSync=(executable,args)=>{
      if(executable!=='/usr/bin/security') throw Error('Unexpected fixture executable');
      if(mode==='none') throw Error('No credential read expected');
      if(mode==='google' && args[4]==='google-calendar-oauth') return Buffer.from(JSON.stringify({client_id:'test',client_secret:'test',refresh_token:'test'})).toString('base64url');
      if(mode==='outlook' && args[4]==='outlook-calendar-oauth') return Buffer.from(JSON.stringify({client_id:${JSON.stringify(client)},tenant:'common',grant_id:${JSON.stringify(grant)},refresh_token:'test'})).toString('base64url');
      throw Error('Unknown fixture account');
    };
    syncBuiltinESMExports();
    globalThis.fetch=async input=>{
      const url=new URL(input);
      if(mode==='google' && url.hostname==='oauth2.googleapis.com') return Response.json({access_token:'test',expires_in:3600});
      if(mode==='google' && url.hostname==='www.googleapis.com') return Response.json({items:[]});
      if(mode==='outlook' && url.hostname==='login.microsoftonline.com') return Response.json({access_token:'test',expires_in:3600,scope:'Calendars.ReadWrite'});
      if(mode==='outlook' && url.hostname==='graph.microsoft.com') return Response.json({value:[]});
      throw Error('Unexpected fixture network call');
    };`);
  const run = (mode, ...args) => promisify(execFile)(process.execPath, ['--import', preload, 'personal-assistant.mjs', ...args], {
    cwd, env: { ...process.env, PA_TEST_PROVIDER: mode, PERSONAL_ASSISTANT_MEMORY_DIR: store.directory }
  }).then(result => result.stdout);
  assert.equal(JSON.parse(await run('google', 'status')).calendar_provider, 'google');
  assert.match(await run('google', 'chat', '--message', 'Show my daily plan'), /Primary Google Calendar · No events/);
  await run('none', 'calendar-use', 'none');
  assert.match(await run('none', 'chat', '--message', 'Show my daily plan'), /No calendar provider is selected[\s\S]*Local tasks/);
  await run('outlook', 'calendar-use', 'outlook');
  assert.equal(JSON.parse(await run('outlook', 'status')).calendar_provider, 'outlook');
  assert.match(await run('outlook', 'chat', '--message', 'Show my daily plan'), /Primary Outlook Calendar · No events/);
  assert.match(await run('none', 'chat', '--message', 'Show my daily plan'), /Outlook Calendar is not connected[\s\S]*Local reminders/);
});
