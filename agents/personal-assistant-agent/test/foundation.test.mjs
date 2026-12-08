import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rename, rm, symlink, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import test from 'node:test';
import { createAgent } from '../src/agent.mjs';
import { CalendarError, createCalendar } from '../src/calendar.mjs';
import { createTelegramClient, createWhatsAppClient, pollOnce } from '../src/channels.mjs';
import { createCodexProvider } from '../src/model.mjs';
import { createScheduler, RejectedDelivery } from '../src/scheduler.mjs';
import { createStore } from '../src/storage.mjs';

const task = (title, fields = {}) => ({ op: 'task.create', title, due: null, priority: null, category: null, parent: null, repeat: null, ...fields });
const note = (title, body) => ({ op: 'note.create', title, body, category: 'synthetic', kind: 'note' });
const find = query => ({ op: 'note.search', query, archived: false });
const remind = (title, fields = {}) => ({ op: 'reminder.create', title, when: null, repeat: null, task: null, advance_days: null, ...fields });
const plan = (...actions) => ({ actions, message: null });
const telegram = { channel: 'telegram', ownerId: '12345' };
const whatsapp = { channel: 'whatsapp', ownerId: 'user:fixture' };
const confirm = preview => 'confirm ' + assertCode(preview);
const assertCode = preview => {
  const code = preview.match(/confirm ([a-f0-9]{8})/i)?.[1];
  assert.ok(code, preview);
  return code;
};
const unavailable = { async list() { throw new CalendarError('Google Calendar is not connected.', { disconnected: true }); } };
const json = (value, status = 200) => Response.json(value, { status });

async function scenario(t, { calendar = unavailable, start = '2027-01-30T03:00:00.000Z' } = {}) {
  const directory = await mkdtemp(path.join(tmpdir(), 'personal-assistant-test-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const store = createStore(directory);
  await store.init();
  let time = start;
  const clock = () => new Date(time);
  const routes = new Map();
  const provider = {
    route: async input => {
      const entry = routes.get(input.ownerRequest);
      assert.ok(entry, input.ownerRequest);
      return { skills: entry.skills, query: entry.query ?? null };
    },
    plan: async (skills, policy, input) => {
      const entry = routes.get(input.ownerRequest);
      for (const skill of skills) assert.match(policy, new RegExp('name: ' + skill));
      return typeof entry.output === 'function' ? entry.output(input) : entry.output;
    }
  };
  return {
    store, clock, directory, setTime: at => { time = at; },
    agent: () => createAgent({ store: createStore(directory), provider, calendar, clock }),
    register(message, skills, output, query) { routes.set(message, { skills, output, query }); },
    scheduler: send => createScheduler({ store, calendar, clock, send: Object.fromEntries(Object.entries(send).map(([channel, deliver]) => {
      const ownerId = channel === 'telegram' ? telegram.ownerId : whatsapp.ownerId;
      return [channel, { ownerId, send: text => deliver(ownerId, text) }];
    })) })
  };
}

test('natural-language scenario combines tasks, memory, reminders and conversational completion', async t => {
  const s = await scenario(t);
  const agent = s.agent();
  const request = 'I need to return the atlas tomorrow. Remind me one day before at 11 AM, and remember which shelf it came from.';
  s.register(request, ['tasks', 'reminders', 'memory'], plan(
    task('Return the atlas', { due: '2027-01-31', priority: 'high' }),
    remind('Return the atlas', { task: 'Return the atlas', when: '2027-01-30T11:00', advance_days: 1 }),
    note('Atlas shelf', 'The synthetic atlas came from the oak shelf.')
  ));
  assert.match(await agent.reply(request), /Added task[\s\S]*Scheduled reminder[\s\S]*Saved note/);
  s.register('Move the atlas deadline to February 2', ['tasks'], input => {
    const entry = input.recentRecords.find(record => record.id.startsWith('task-'));
    assert.ok(entry);
    return plan({ op: 'task.update', id: entry.id, title: null, priority: null, category: null, due: '2027-02-02', repeat: null });
  });
  assert.match(await agent.reply('Move the atlas deadline to February 2'), /Updated task/);
  const updated = await s.store.read();
  assert.equal(updated.reminders[0].nextAt, '2027-02-01T04:00:00.000Z');
  assert.equal(updated.tasks[0].priority, 'high');
  s.register('List my pending atlas tasks', ['tasks'], plan({ op: 'task.list', query: 'atlas', status: 'pending' }));
  assert.match(await agent.reply('List my pending atlas tasks'), /Return the atlas[\s\S]*pending/);
  s.register('Where did the atlas come from?', ['memory'], input => {
    assert.equal(input.records.notes.length, 1);
    assert.match(input.records.notes[0].excerpt, /oak shelf/);
    return plan(find('atlas shelf'));
  }, 'atlas shelf');
  s.register('What do I have to do today?', ['briefing'], plan({ op: 'briefing.show', kind: 'morning' }));
  assert.match(await agent.reply('What do I have to do today?'), /Return the atlas[\s\S]*Google Calendar is not connected/);
  s.register('I returned it', ['tasks'], input => {
    const entry = input.recentRecords.find(record => record.id.startsWith('task-'));
    assert.ok(entry);
    return plan({ op: 'task.complete', id: entry.id });
  });
  const restarted = s.agent();
  assert.match(await restarted.reply('I returned it'), /Completed task Return the atlas/);
  s.register('Recall my saved atlas location', ['memory'], input => {
    assert.deepEqual(input.recentRecords, []);
    assert.equal(input.records.notes.length, 1);
    return plan(find(input.records.notes[0].id));
  }, 'atlas shelf');
  assert.match(await restarted.reply('Recall my saved atlas location', whatsapp), /oak shelf/);
  const state = await s.store.read();
  assert.equal(state.tasks[0].status, 'completed');
  assert.equal(state.reminders[0].status, 'cancelled');
  assert.equal(state.notes[0].certainty, 'confirmed');
  assert.match(await restarted.reply('List my pending atlas tasks'), /No matching tasks/);
});

test('recurring tasks retain identity and accept checklist subtasks without replacing other records', async t => {
  const s = await scenario(t);
  const agent = s.agent();
  s.register('Plan a weekly reset and add clearing the desk to its checklist', ['tasks'], plan(
    task('Weekly reset', { due: '2027-01-30', repeat: '1 week', category: 'Home' }),
    task('Clear desk', { parent: 'Weekly reset' })
  ));
  s.register('I finished my weekly reset', ['tasks'], plan({ op: 'task.complete', id: 'Weekly reset' }));
  await agent.reply('Plan a weekly reset and add clearing the desk to its checklist');
  const before = await s.store.read();
  assert.match(await agent.reply('I finished my weekly reset'), /Next due 2027-02-06/);
  const after = await s.store.read();
  assert.equal(after.tasks[0].id, before.tasks[0].id);
  assert.equal(after.tasks[0].category, 'Home');
  assert.equal(after.tasks[1].parent, before.tasks[0].id);
  assert.deepEqual(after.tasks[1], before.tasks[1]);
});

test('identity and general questions stay scoped; invalid model output changes no records', async t => {
  const s = await scenario(t);
  s.register('Call yourself Maple', ['identity'], plan({ op: 'identity.set', title: 'Maple' }));
  s.register('What is your name?', ['identity'], plan({ op: 'identity.show' }));
  s.register('Use your original name', ['identity'], plan({ op: 'identity.reset' }));
  s.register('Call yourself Juniper', ['identity'], plan({ op: 'identity.set', title: 'Juniper' }));
  s.register('How can I prioritize errands?', [], { actions: [], message: 'Start with the earliest deadlines.' });
  assert.match(await s.agent().reply('Call yourself Maple'), /Maple/);
  assert.match(await s.agent().reply('What is your name?'), /Maple/);
  assert.match(await s.agent().reply('Call yourself Juniper'), /Juniper/);
  const renamed = await s.store.read();
  assert.equal(renamed.settings.destination, null);
  assert.match(await s.agent().reply('Use your original name'), /Personal Assistant/);
  const before = await s.store.read();
  assert.match(await s.agent().reply('How can I prioritize errands?'), /earliest deadlines/);
  s.register('unsupported interpreter output', ['memory'], plan({ op: 'task.cancel', id: 'something' }));
  assert.match(await s.agent().reply('unsupported interpreter output'), /could not interpret/);
  assert.match(await s.agent().reply('Remember my bank account number: FIXTURE'), /Keep passwords, tokens/);
  s.register('Repeat the synthetic placeholder', [], { actions: [], message: 'Password: SYNTHETIC' });
  assert.match(await s.agent().reply('Repeat the synthetic placeholder'), /could not interpret/);
  const failed = createAgent({ store: s.store, calendar: unavailable, provider: { async route() { throw new Error('provider down'); } } });
  assert.match(await failed.reply('Remember a synthetic idea'), /could not interpret/);
  assert.deepEqual(await s.store.read(), before);
});

test('confirmation is expiring, single-use and scoped to the conversation and current record version', async t => {
  const s = await scenario(t);
  const agent = s.agent();
  s.register('Remember my fixture label', ['memory'], plan(note('Fixture label', 'A synthetic label.')));
  s.register('Delete the fixture label', ['memory'], plan({ op: 'note.delete', id: 'Fixture label' }));
  s.register('Change the fixture label', ['memory'], plan({ op: 'note.update', id: 'Fixture label', title: null, body: 'Corrected label', category: null, kind: null }));
  await agent.reply('Remember my fixture label', telegram);
  const pending = await agent.reply('Delete the fixture label', telegram);
  assert.match(await agent.reply(confirm(pending), whatsapp), /no matching active confirmation/i);
  await agent.reply('Change the fixture label', whatsapp);
  assert.match(await agent.reply(confirm(pending), telegram), /record changed/i);
  s.register('Find the fixture label', ['memory'], plan(find('fixture label')));
  const interrupted = await agent.reply('Delete the fixture label', telegram);
  await agent.reply('Find the fixture label', telegram);
  assert.match(await agent.reply(confirm(interrupted), telegram), /no matching active confirmation/i);
  const revised = await agent.reply('Delete the fixture label', telegram);
  assert.match(await agent.reply(confirm(revised), telegram), /Deleted note/);
  assert.match(await agent.reply(confirm(revised), telegram), /no matching active confirmation/i);
  assert.equal((await s.store.read()).notes.length, 0);
  await agent.reply('Remember my fixture label', telegram);
  const expired = await agent.reply('Delete the fixture label', telegram);
  s.setTime('2027-01-30T03:11:00.000Z');
  assert.match(await agent.reply(confirm(expired), telegram), /no matching active confirmation/i);
  assert.equal((await s.store.read()).notes.length, 1);
  s.register('Archive the fixture label', ['memory'], plan({ op: 'note.archive', id: 'Fixture label' }));
  s.register('Find the active fixture label', ['memory'], plan(find('fixture label')));
  s.register('Find the archived fixture label', ['memory'], plan({ ...find('fixture label'), archived: true }));
  assert.match(await agent.reply('Archive the fixture label'), /Archived note/);
  assert.match(await s.agent().reply('Find the active fixture label'), /No matching notes/);
  assert.match(await s.agent().reply('Find the archived fixture label'), /A synthetic label/);
});

test('a slow cancellation preview cannot overtake a newer request in the same conversation', async t => {
  const s = await scenario(t);
  const agent = s.agent();
  s.register('Save a fixture note', ['memory'], plan(note('Fixture note', 'Synthetic content.')));
  await agent.reply('Save a fixture note');
  const entered = Promise.withResolvers();
  const release = Promise.withResolvers();
  s.register('Delete the fixture note', ['memory'], async () => {
    entered.resolve();
    await release.promise;
    return plan({ op: 'note.delete', id: 'Fixture note' });
  });
  s.register('Read the fixture note', ['memory'], plan(find('fixture note')));
  const pending = agent.reply('Delete the fixture note');
  await entered.promise;
  await agent.reply('Read the fixture note');
  release.resolve();
  assert.match(await pending, /A newer request replaced this preview/);
  assert.equal((await s.store.read()).notes.length, 1);
  assert.deepEqual((await s.store.read()).confirmations, {});
});

test('a trip date follow-up preserves bounded intent across restart and stays in its conversation', async t => {
  const s = await scenario(t);
  const request = 'I am travelling to Japan next month. Could you organize a checklist?';
  s.register(request, ['travel'], { message: 'What dates will you be in Japan? Include both travel dates.', actions: [] });
  const followUp = 'From February 12 to February 19.';
  s.register(followUp, ['travel'], input => {
    assert.equal(input.previous.request, request);
    return plan({ op: 'travel.create', title: 'Japan trip', destination: 'Japan', start: '2027-02-12', end: '2027-02-19' },
      { op: 'travel.prepare', id: 'Japan trip', steps: [] });
  });
  assert.match(await s.agent().reply(request, telegram), /What dates/);
  assert.match(await s.agent().reply(followUp, whatsapp), /could not interpret/);
  assert.match(await s.agent().reply(followUp, telegram), /Added trip[\s\S]*Added preparation tasks/);
  const state = await s.store.read();
  assert.equal(state.trips.length, 1);
  assert.equal(state.tasks.length, 4);
  assert.equal(state.conversations['telegram:12345'].clarification, null);
});

test('Google Calendar fixture paginates, detects conflicts and creates only after approval', async t => {
  let calls = 0;
  let insert = 0;
  let occupied = true;
  let timed = false;
  let saved;
  const fixtureEvent = { id: 'existing', summary: 'Current event', start: { date: '2027-01-31' },
    end: { date: '2027-02-01' }, status: 'confirmed' };
  const transparentEvent = { ...fixtureEvent, id: 'free', transparency: 'transparent' };
  const adjacent = { ...fixtureEvent, id: 'adjacent', summary: 'Adjacent day', start: { date: '2027-02-01' }, end: { date: '2027-02-02' } };
  const timedEvent = { ...fixtureEvent, id: 'timed', summary: 'Timed overlap', start: { dateTime: '2027-01-31T12:30:00Z' }, end: { dateTime: '2027-01-31T13:30:00Z' } };
  const calendar = createCalendar({
    readCredentials: () => ({ client_id: 'fixture', client_secret: 'fixture', refresh_token: 'fixture' }),
    async fetchImpl(input, options) {
      const url = new URL(input);
      if (url.hostname === 'oauth2.googleapis.com') {
        assert.equal(options.body.get('grant_type'), 'refresh_token');
        calls++;
        return json({ access_token: 'fixture-access', expires_in: 3600 });
      }
      assert.equal(options.headers.authorization, 'Bearer fixture-access');
      if (options.method === 'POST') {
        assert.equal(url.searchParams.get('sendUpdates'), 'none');
        const event = JSON.parse(options.body);
        assert.equal(event.attendees, undefined);
        saved = { ...event, status: 'confirmed' };
        insert++;
        return json(saved);
      }
      assert.equal(url.searchParams.get('timeZone'), 'Asia/Bangkok');
      if (url.searchParams.get('pageToken')) return json({ items: [...(occupied ? [fixtureEvent] : []), ...(timed ? [timedEvent] : []), ...(saved ? [saved] : [])] });
      return json({ items: [transparentEvent, adjacent], nextPageToken: 'fixture-page' });
    }
  });
  const s = await scenario(t, { calendar });
  const agent = s.agent();
  const create = { op: 'calendar.create', title: 'Fixture dinner', start: '2027-01-31T19:00', end: '2027-01-31T20:00' };
  s.register('Schedule dinner tomorrow at 7', ['calendar'], plan(create));
  s.register('Schedule a call tomorrow at 7', ['calendar'], plan({ ...create, title: 'Fixture call' }));
  s.register('Show tomorrow’s calendar', ['calendar'], plan({ op: 'calendar.list', start: '2027-01-31', end: '2027-02-01' }));
  assert.match(await agent.reply('Schedule dinner tomorrow at 7'), /conflicts[\s\S]*all day/);
  assert.equal(insert, 0);
  occupied = false;
  const preview = await agent.reply('Schedule dinner tomorrow at 7');
  timed = true;
  assert.match(await agent.reply(confirm(preview)), /conflicts[\s\S]*Timed overlap/);
  assert.equal(insert, 0);
  timed = false;
  const approval = await agent.reply('Schedule dinner tomorrow at 7');
  const otherApproval = await agent.reply('Schedule a call tomorrow at 7', telegram);
  assert.equal(insert, 0);
  const results = await Promise.all([agent.reply(confirm(approval)), s.agent().reply(confirm(otherApproval), telegram)]);
  assert.equal(results.filter(reply => /Created on Google Calendar/.test(reply)).length, 1);
  assert.equal(results.filter(reply => /Google Calendar conflicts/.test(reply)).length, 1);
  const tomorrow = await agent.reply('Show tomorrow’s calendar');
  assert.match(tomorrow, /Fixture (dinner|call)/);
  assert.doesNotMatch(tomorrow, /Adjacent day/);
  assert.equal(insert, 1);
  assert.equal(calls, 1);
});

test('private channel polling accepts only owner text, persists replay guards and deduplicates cross-channel mutations', async t => {
  const s = await scenario(t);
  const message = 'Add a synthetic parcel pickup';
  s.register(message, ['tasks'], plan(task('Collect the parcel')));
  const raw = (id, owner, type = 'private') => ({
    update_id: id, message: { message_id: id + 10, chat: { id: owner, type }, from: { id: owner }, text: message }
  });
  const replies = [];
  const tele = createTelegramClient({
    credential: 'fixture',
    async fetchImpl(url, options) {
      if (url.endsWith('/getUpdates')) {
        const voice = raw(4, 12345);
        const attachment = raw(5, 12345);
        delete voice.message.text;
        delete attachment.message.text;
        voice.message.voice = { file_id: 'synthetic-voice' };
        attachment.message.document = { file_id: 'synthetic-document' };
        attachment.message.caption = message;
        return json({ ok: true, result: [raw(1, 12345, 'group'), raw(2, 999), raw(3, 12345), voice, attachment] });
      }
      assert.match(url, /\/sendMessage$/);
      replies.push({ channel: 'telegram', ...JSON.parse(options.body) });
      return json({ ok: true, result: { message_id: 5, chat: { id: Number(telegram.ownerId) } } });
    }
  });
  const wa = createWhatsAppClient({
    credential: 'fixture',
    async fetchImpl(url, options) {
      if (!options.method) return json({ next_offset: '9223372036854775806', entry: [{ changes: [{ value: { messages: [
        { id: 'group', group_id: 'group', from: whatsapp.ownerId, type: 'text', text: { body: message } },
        { id: 'foreign', from: 'user:other', type: 'text', text: { body: message } },
        { id: 'voice', from: whatsapp.ownerId, type: 'audio', audio: { id: 'synthetic-voice', voice: true } },
        { id: 'document', from: whatsapp.ownerId, type: 'document', document: { id: 'synthetic-document', caption: message } },
        { id: 'valid', from: whatsapp.ownerId, type: 'text', text: { body: message } }
      ] } }] }] });
      assert.match(url, /\/messages$/);
      replies.push({ channel: 'whatsapp', ...JSON.parse(options.body) });
      return json({ messages: [{ id: 'receipt' }] });
    }
  });
  const poll = (origin, client) => pollOnce({ store: s.store, agent: s.agent(), channel: origin.channel, owner: origin.ownerId, client, clock: s.clock });
  await poll(telegram, tele);
  await poll(telegram, tele);
  await poll(whatsapp, wa);
  await poll(whatsapp, wa);
  assert.deepEqual(replies.map(item => item.channel), ['telegram', 'whatsapp']);
  assert.equal(replies[0].chat_id, telegram.ownerId);
  assert.equal(replies[1].to, whatsapp.ownerId);
  assert.match(replies[1].text.body, /same request/);
  const state = await s.store.read();
  assert.equal(state.tasks.length, 1);
  assert.equal(state.channels['telegram:12345'].cursor, 6);
  assert.equal(Object.keys(state.channels['telegram:12345'].claims).length, 1);
  assert.equal(state.channels['whatsapp:user:fixture'].cursor, '9223372036854775806');
  assert.equal(Object.keys(state.channels['whatsapp:user:fixture'].claims).length, 1);
});

test('one-time and end-of-month reminders survive restarts without duplicate Telegram sends', async t => {
  const s = await scenario(t);
  const agent = s.agent();
  s.register('Send reminders here', ['reminders'], plan({ op: 'delivery.here' }));
  s.register('Remind me to inspect the printer tomorrow and change the filter every month', ['reminders'], plan(
    remind('Inspect printer', { when: '2027-01-31T09:00' }),
    remind('Change filter', { when: '2027-01-31T09:00', repeat: '1 month' })
  ));
  await agent.reply(confirm(await agent.reply('Send reminders here', telegram)), telegram);
  await agent.reply('Remind me to inspect the printer tomorrow and change the filter every month', telegram);
  const sent = [];
  const client = createTelegramClient({
    credential: 'fixture',
    async fetchImpl(url, options) {
      assert.ok(url.endsWith('/sendMessage'));
      sent.push(JSON.parse(options.body));
      return json({ ok: true, result: { message_id: sent.length, chat: { id: Number(telegram.ownerId) } } });
    }
  });
  const send = { telegram: (owner, text) => client.send(owner, text, undefined, true) };
  s.setTime('2027-01-31T02:00:00.000Z');
  await Promise.all([s.scheduler(send).tick(), s.scheduler(send).tick()]);
  const restarted = s.scheduler(send);
  await restarted.recover();
  await restarted.tick();
  assert.equal(sent.length, 2);
  assert.ok(sent.every(item => item.chat_id === telegram.ownerId));
  s.setTime('2027-02-28T02:00:00.000Z');
  await restarted.tick();
  const state = await s.store.read();
  assert.equal(sent.length, 3);
  assert.match(sent[2].text, /Change filter/);
  assert.equal(state.reminders.find(record => record.repeat).nextAt, '2027-03-31T02:00:00.000Z');
});

test('a delivered alert can be snoozed once and a recurring task rearms its advance alert', async t => {
  const s = await scenario(t);
  const agent = s.agent();
  s.register('Send reminders here', ['reminders'], plan({ op: 'delivery.here' }));
  await agent.reply(confirm(await agent.reply('Send reminders here', telegram)), telegram);
  s.register('Set up fixture alerts', ['tasks', 'reminders'], plan(
    task('Weekly recycling', { due: '2027-02-01', repeat: '1 week' }),
    remind('Take out the recycling', { task: 'Weekly recycling', advance_days: 1 }),
    remind('Inspect printer', { when: '2027-01-31T08:00' })
  ));
  await agent.reply('Set up fixture alerts');
  const sent = [];
  const scheduler = s.scheduler({ telegram: async (_, text) => sent.push(text) });
  s.setTime('2027-01-31T01:00:00.000Z');
  await scheduler.tick();
  s.register('Snooze this for ten minutes', ['reminders'], ({ records }) => {
    if (!records.recentNotification) return { actions: [], message: 'Which reminder?' };
    assert.equal(records.recentNotification.title, 'Inspect printer');
    return plan({ op: 'reminder.move', id: records.recentNotification.id, when: '2027-01-31T08:10', snooze: true });
  });
  assert.match(await s.agent().reply('Snooze this for ten minutes', whatsapp), /Which reminder/);
  assert.match(await s.agent().reply('Snooze this for ten minutes', telegram), /Snoozed reminder Inspect printer/);
  s.setTime('2027-01-31T01:10:00.000Z');
  await Promise.all([scheduler.tick(), s.scheduler({ telegram: async (_, text) => sent.push(text) }).tick()]);
  assert.equal(sent.filter(text => /Inspect printer/.test(text)).length, 2);
  s.setTime('2027-01-31T02:00:00.000Z');
  await scheduler.tick();
  s.register('Recycling is done', ['tasks'], plan({ op: 'task.complete', id: 'Weekly recycling' }));
  assert.match(await agent.reply('Recycling is done'), /Next due 2027-02-08/);
  const reminder = (await s.store.read()).reminders.find(item => item.advanceDays === 1);
  assert.equal(reminder.nextAt, '2027-02-07T02:00:00.000Z');
  s.setTime(reminder.nextAt);
  await scheduler.tick();
  assert.equal(sent.filter(text => /Take out the recycling/.test(text)).length, 2);
  await agent.reply('Recycling is done');
  s.register('Cancel my recycling alert', ['reminders'], plan({ op: 'reminder.cancel', id: reminder.id }));
  const preview = await agent.reply('Cancel my recycling alert');
  assert.equal((await s.store.read()).reminders.find(item => item.id === reminder.id).status, 'pending');
  assert.match(await agent.reply(confirm(preview)), /Cancelled reminder/);
  s.setTime('2027-02-14T02:00:00.000Z');
  await scheduler.tick();
  assert.equal(sent.length, 4);
});

test('Telegram resets an idle offset and channel sends require valid receipts', async t => {
  const s = await scenario(t);
  let updateId = 500;
  let messageId = 10;
  const offsets = [];
  const client = createTelegramClient({ credential: 'fixture', async fetchImpl(url, options) {
    if (url.endsWith('/sendMessage')) return json({ ok: true, result: { message_id: 1, chat: { id: 999 } } });
    offsets.push(JSON.parse(options.body).offset);
    return json({ ok: true, result: [{ update_id: updateId, message: {
      message_id: messageId, from: { id: 12345 }, chat: { id: 12345, type: 'private' }, text: 'Status'
    } }] });
  } });
  const wa = createWhatsAppClient({ credential: 'fixture', fetchImpl: async () => json({}) });
  await assert.rejects(wa.send(whatsapp.ownerId, 'Synthetic alert'), /message receipt/);
  s.register('Status', ['identity'], plan({ op: 'identity.show' }));
  const poll = () => pollOnce({ store: s.store, agent: s.agent(), channel: 'telegram', owner: telegram.ownerId, client, clock: s.clock });
  await poll();
  await poll();
  s.setTime('2027-02-07T03:00:00.000Z');
  updateId = 40;
  messageId++;
  await poll();
  assert.deepEqual(offsets, [undefined, 501, undefined]);
  const state = (await s.store.read()).channels['telegram:12345'];
  assert.equal(state.cursor, 41);
  assert.deepEqual(Object.values(state.claims).map(claim => claim.status), ['unverified', 'unverified']);
});

test('delivery retries only explicit retryable rejections, preserving interrupted sends as uncertain', async t => {
  const s = await scenario(t);
  const agent = s.agent();
  s.register('Send reminders here', ['reminders'], plan({ op: 'delivery.here' }));
  s.register('Two alerts', ['reminders'], plan(
    remind('Rejected first attempt', { when: '2027-01-31T09:00' }),
    remind('Interrupted attempt', { when: '2027-01-31T09:01' })
  ));
  await agent.reply(confirm(await agent.reply('Send reminders here', telegram)), telegram);
  await agent.reply('Two alerts', telegram);
  const attempts = [];
  s.setTime('2027-01-31T02:00:00.000Z');
  const send = { telegram: async (owner, text) => {
    attempts.push(text);
    if (attempts.length === 1) throw new RejectedDelivery({ retrySeconds: 10 });
    if (/Interrupted/.test(text)) throw new Error('timeout');
  } };
  await s.scheduler(send).tick();
  s.setTime('2027-01-31T02:01:00.000Z');
  const restarted = s.scheduler(send);
  await restarted.recover();
  await restarted.tick();
  await restarted.tick();
  const jobs = Object.values((await s.store.read()).deliveries);
  assert.deepEqual(jobs.map(job => job.status), ['sent', 'uncertain']);
  assert.equal(attempts.length, 3);
  await s.store.change(state => { state.deliveries[jobs[0].key].status = 'sending'; });
  await s.scheduler(send).recover();
  assert.equal((await s.store.read()).deliveries[jobs[0].key].status, 'uncertain');
});

test('completion after a reminder claim suppresses delivery before submission', async t => {
  const s = await scenario(t);
  const agent = s.agent();
  s.register('Add a task and a reminder', ['tasks', 'reminders'], plan(task('Return fixture'),
    remind('Return fixture', { when: '2027-01-31T09:00', task: 'Return fixture' })));
  s.register('I returned the fixture', ['tasks'], plan({ op: 'task.complete', id: 'Return fixture' }));
  await agent.reply('Add a task and a reminder');
  await s.store.change(state => { state.settings.destination = telegram; });
  s.setTime('2027-01-31T02:00:00.000Z');
  const store = {
    ...s.store,
    async change(mutate) {
      const result = await s.store.change(mutate);
      if (result?.kind === 'reminder') assert.match(await agent.reply('I returned the fixture'), /Completed task/);
      return result;
    }
  };
  await createScheduler({ store, calendar: unavailable, clock: s.clock, send: { telegram: {
    ownerId: telegram.ownerId, send: async () => assert.fail('The completed task sent a reminder.')
  } } }).tick();
  const state = await s.store.read();
  assert.equal(state.reminders[0].status, 'cancelled');
  assert.equal(Object.values(state.deliveries)[0].status, 'skipped');
});

test('an alert retries after a failed connection and its acknowledgment survives restart', async t => {
  const s = await scenario(t);
  const agent = s.agent();
  s.register('Repeat this alert daily', ['reminders'], plan(remind('Synthetic alert', { when: '2027-01-31T09:00', repeat: '1 day' })));
  await agent.reply('Repeat this alert daily');
  await s.store.change(state => { state.settings.destination = telegram; });
  let attempts = 0;
  const client = createTelegramClient({ credential: 'synthetic-only', async fetchImpl() {
    if (++attempts === 1) throw new TypeError('fetch failed', { cause: { code: 'EAI_AGAIN' } });
    return json({ ok: true, result: { message_id: 17, chat: { id: +telegram.ownerId } } });
  } });
  const scheduler = () => s.scheduler({ telegram: (owner, text) => client.send(owner, text, undefined, true) });
  s.setTime('2027-01-31T02:00:00.000Z');
  await scheduler().tick();
  let state = await s.store.read();
  assert.equal(Object.values(state.deliveries)[0].status, 'retry');
  s.setTime('2027-01-31T02:01:00.000Z');
  const restarted = scheduler();
  await restarted.recover();
  await restarted.tick();
  assert.equal(attempts, 2);
  const reminder = state.reminders[0];
  s.register('I acknowledge the alert', ['reminders'], input => {
    assert.equal(input.records.recentNotification.id, reminder.id);
    return plan({ op: 'reminder.acknowledge', id: reminder.id });
  });
  assert.match(await agent.reply('I acknowledge the alert', telegram), /Acknowledged[\s\S]*next occurrence/);
  assert.match(await s.agent().reply('I acknowledge the alert', telegram), /already acknowledged/);
  state = await s.store.read();
  assert.equal(state.reminders[0].nextAt, reminder.nextAt);
  assert.equal(Object.values(state.deliveries)[0].acknowledgedAt, '2027-01-31T02:01:00.000Z');
});

test('completing a recurring task suppresses old one-shot alerts and preserves next-occurrence reminders', async t => {
  const s = await scenario(t);
  const agent = s.agent();
  s.register('Set up the weekly collection', ['tasks', 'reminders'], plan(
    task('Collect the sample', { due: '2027-01-31T18:00', repeat: '1 week' }),
    remind('Collect today', { when: '2027-01-31T10:00', task: 'Collect the sample' }),
    remind('Collect next week', { when: '2027-02-07T10:00', task: 'Collect the sample' }),
    remind('Collection advance alert', { when: '2027-01-31T09:00', task: 'Collect the sample', advance_days: 0 })
  ));
  await agent.reply('Set up the weekly collection');
  await s.store.change(state => { state.settings.destination = telegram; });
  s.setTime('2027-01-31T01:00:00.000Z');
  s.register('I finished this week’s collection', ['tasks'], plan({ op: 'task.complete', id: 'Collect the sample' }));
  assert.match(await agent.reply('I finished this week’s collection'), /Next due 2027-02-07 18:00/);
  const messages = [];
  const scheduler = s.scheduler({ telegram: async (_, text) => messages.push(text) });
  s.setTime('2027-01-31T03:00:00.000Z');
  await scheduler.tick();
  assert.deepEqual(messages, []);
  const state = await s.store.read();
  assert.deepEqual(state.reminders.map(({ status, nextAt }) => [status, nextAt]), [
    ['cancelled', '2027-01-31T03:00:00.000Z'], ['pending', '2027-02-07T03:00:00.000Z'], ['pending', '2027-02-07T02:00:00.000Z']
  ]);
});

test('scheduled briefing suppresses empty and repeated content', async t => {
  const s = await scenario(t);
  const agent = s.agent();
  s.register('Send reminders here', ['reminders'], plan({ op: 'delivery.here' }));
  s.register('Morning briefing at 8', ['briefing'], plan({ op: 'briefing.schedule', kind: 'morning', time: '08:00', weekday: null }));
  s.register('Add an urgent fixture task', ['tasks'], plan(task('Fixture priority', { priority: 'high' })));
  await agent.reply(confirm(await agent.reply('Send reminders here', telegram)), telegram);
  await agent.reply('Morning briefing at 8', telegram);
  const sent = [];
  const scheduler = s.scheduler({ telegram: async (owner, text) => sent.push(text) });
  await scheduler.tick();
  assert.equal(sent.length, 0);
  await agent.reply('Add an urgent fixture task');
  s.setTime('2027-01-31T01:00:00.000Z');
  await scheduler.tick();
  await scheduler.tick();
  s.setTime('2027-02-01T01:00:00.000Z');
  await scheduler.tick();
  s.setTime('2027-02-02T01:00:00.000Z');
  await scheduler.tick();
  assert.equal(sent.length, 1);
  assert.match(sent[0], /Daily briefing[\s\S]*Fixture priority/);
});

test('a calendar-only briefing catches up after a temporary failure and an owner mismatch', async t => {
  let reads = 0;
  const calendar = { async list() {
    if (++reads === 1) throw new CalendarError('Google Calendar could not be read.');
    return [{ title: 'Fixture appointment', allDay: true, start: '2027-01-30', end: '2027-01-31' }];
  } };
  const s = await scenario(t, { calendar });
  const agent = s.agent();
  s.register('Send reminders here', ['reminders'], plan({ op: 'delivery.here' }));
  await agent.reply(confirm(await agent.reply('Send reminders here', telegram)), telegram);
  s.register('Morning briefing at 8', ['briefing'], plan({ op: 'briefing.schedule', kind: 'morning', time: '08:00', weekday: null }));
  await agent.reply('Morning briefing at 8');
  let sends = 0;
  const wrongOwner = createScheduler({ store: s.store, calendar, clock: s.clock, send: { telegram: {
    ownerId: '999', send: async () => { sends++; }
  } } });
  await wrongOwner.tick();
  assert.equal(reads, 0);
  const scheduler = s.scheduler({ telegram: async (_, text) => { sends++; assert.match(text, /Fixture appointment/); } });
  await scheduler.tick();
  await scheduler.tick();
  assert.equal(reads, 1);
  assert.deepEqual((await s.store.read()).deliveries, {});
  s.setTime('2027-01-30T03:01:00.000Z');
  await scheduler.tick();
  await scheduler.tick();
  assert.equal(sends, 1);
  assert.equal(reads, 2);
});

test('cross-process writes serialize, failed mutations preserve records, and invalid storage is preserved', async t => {
  const s = await scenario(t);
  const storageURL = new URL('../src/storage.mjs', import.meta.url).href;
  const recordsURL = new URL('../src/records.mjs', import.meta.url).href;
  const run = promisify(execFile);
  const child = 'import { createStore } from ' + JSON.stringify(storageURL) + ';'
    + 'import { localAction } from ' + JSON.stringify(recordsURL) + ';'
    + 'const [directory, title] = process.argv.slice(1);'
    + 'await createStore(directory).change(state => localAction(state, '
    + '{ op: "task.create", title, due: null, priority: null, category: null, parent: null, repeat: null }, "2027-01-30T03:00:00.000Z"));';
  await Promise.all(Array.from({ length: 5 }, (_, index) => run(process.execPath,
    ['--input-type=module', '-e', child, s.directory, 'Fixture task ' + index])));
  const before = await s.store.read();
  assert.equal(before.tasks.length, 5);
  await assert.rejects(s.store.change(state => { state.tasks.length = 0; throw new Error('aborted'); }), /aborted/);
  assert.deepEqual(await s.store.read(), before);
  await writeFile(path.join(s.directory, 'state.json'), '{malformed');
  await assert.rejects(s.store.init(), /file has been preserved/);
});

test('storage preserves malformed records, detects missing initialized state, and ignores file symlinks', async t => {
  const s = await scenario(t);
  const file = path.join(s.directory, 'state.json');
  const original = await s.store.read();
  const malformed = JSON.stringify({ ...original, tasks: [null] });
  await writeFile(file, malformed, 'utf8');
  await assert.rejects(s.store.init(), /file has been preserved/);
  assert.equal(await readFile(file, 'utf8'), malformed);

  const backup = path.join(s.directory, 'fixture-backup');
  await writeFile(file, JSON.stringify(original), 'utf8');
  await rename(file, backup);
  await assert.rejects(s.store.init(), /missing from an initialized directory/);
  await assert.rejects(readFile(file), { code: 'ENOENT' });
  await symlink(backup, file);
  await assert.rejects(s.store.read(), { code: 'ELOOP' });
  await unlink(file);
  await rename(backup, file);
  await s.store.init();
  assert.deepEqual(await s.store.read(), original);
});

test('Codex provider passes bounded schemas and sends only selected skill instructions', async t => {
  const s = await scenario(t);
  const seen = [];
  const provider = createCodexProvider({ run: async input => {
    seen.push(input);
    return seen.length === 1 ? { skills: ['memory'], query: 'fixture' } : plan(note('Fixture', 'A synthetic note.'));
  } });
  const agent = createAgent({ store: s.store, provider, calendar: unavailable, clock: s.clock });
  assert.match(await agent.reply('Remember a fixture note'), /Saved note/);
  assert.match(seen[1].prompt, /name: memory/);
  assert.doesNotMatch(seen[1].prompt, /name: tasks/);
  assert.equal(seen[1].schema.properties.actions.maxItems, 8);
});
