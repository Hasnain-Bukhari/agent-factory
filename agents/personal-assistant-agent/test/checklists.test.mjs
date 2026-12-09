import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createAgent } from '../src/agent.mjs';
import { createTelegramClient, createWhatsAppClient, pollOnce } from '../src/channels.mjs';
import { createScheduler } from '../src/scheduler.mjs';
import { createStore } from '../src/storage.mjs';

const telegram = { channel: 'telegram', ownerId: '12345' };
const whatsapp = { channel: 'whatsapp', ownerId: 'user:checklists' };
const trip = title => ({ op: 'travel.create', title, destination: null, start: null, end: null });
const task = (title, parent = null) => ({ op: 'task.create', title, parent, due: null, repeat: null, priority: null, category: null });
const make = (titles, parent = null) => ({ op: 'checklist.create', titles, parent });
const edit = (kind, fields = {}) => ({ op: 'checklist.' + kind, checklist: null, parent: null, ...fields });
const lists = state => Object.fromEntries(state.checklists.map(list => [list.title, list]));
const code = text => text.match(/confirm [a-f0-9]{8}/)?.[0];
const clock = () => new Date('2027-02-01T02:00:00Z');

async function scenario(t) {
  const dir = await mkdtemp(path.join(tmpdir(), 'assistant-checklists-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const store = createStore(dir);
  await store.init();
  const commands = new Map();
  const provider = {
    route(input) {
      const command = commands.get(input.ownerRequest);
      assert.ok(command, input.ownerRequest);
      return { skills: [...new Set(command.map(({ op }) => ({
        travel: 'travel', task: 'tasks', record: 'tasks', checklist: 'checklists', note: 'memory', reminder: 'reminders'
      })[op.split('.')[0]]))], query: null };
    },
    plan(skills, guide, input) {
      if (skills.includes('checklists')) {
        assert.match(guide, /name: checklists/);
        assert.ok(input.checklistContext);
      }
      return { message: null, actions: commands.get(input.ownerRequest) };
    }
  };
  return { store, commands, agent: () => createAgent({ store: createStore(dir), provider, clock }),
    reply(message, actions, origin) {
      if (actions) commands.set(message, [actions].flat());
      return this.agent().reply(message, origin);
    } };
}

const remove = (target, kind = 'either', descendants = false) => ({
  op: 'record.delete', target, kind, descendants, parent: null
});

test('task and checklist deletion resolves a shared title without cancelling the wrong record', async t => {
  const s = await scenario(t);
  const title = 'Cedar Ridge Packing Checklist';
  await s.reply('Create separate records', [task(title), task('Paper tickets', title), make([title], 'standalone')]);
  const before = await s.store.read();
  const choice = await s.reply('Delete the record', remove(title), whatsapp);
  assert.match(choice, /1\. Checklist · Standalone.*\n2\. Task · Cedar Ridge/u);
  const preview = await s.reply('1', null, whatsapp);
  assert.match(preview, /Removed checklist · Standalone/);
  assert.equal(code(preview), undefined);
  const after = await s.store.read();
  assert.equal(after.checklists[0].status, 'removed');
  assert.deepEqual(after.tasks, before.tasks);
  assert.match(await s.reply('Delete that named checklist again', remove(title, 'checklist'), whatsapp), /already deleted/);

  const taskResult = await s.reply('Delete only the task', remove(title, 'task'), whatsapp);
  assert.match(taskResult, /Removed task · Cedar Ridge/);
  assert.equal(code(taskResult), undefined);
  assert.equal((await s.store.read()).tasks[0].status, 'removed');
  assert.equal((await s.store.read()).tasks[1].status, 'pending');
  assert.doesNotMatch(await s.reply('List my tasks', { op: 'task.list', query: null, status: 'all' }), /Cedar Ridge Packing Checklist/);
  assert.match(await s.reply('List my deleted tasks', { op: 'task.list', query: null, status: 'removed' }), /Cedar Ridge Packing Checklist/);
  assert.match(await s.reply('Restore the old task', { op: 'task.restore', id: title }), /Restored task/);
  assert.equal((await s.store.read()).tasks[0].id, before.tasks[0].id);
});

test('legacy checklist deletion covers its task tree, rechecks membership, and supports undo', async t => {
  const s = await scenario(t);
  await s.reply('Create legacy tree', [task('Legacy packing'), task('Tickets', 'Legacy packing'), task('Print them', 'Tickets'), task('Pay bill')]);
  const before = await s.store.read();
  const [root, tickets, print, bill] = before.tasks;
  const fixtureReminder = { id: 'rem-deletion-fixture', title: 'Print tickets', task: print.id, status: 'pending',
    nextAt: '2027-02-02T02:00:00Z' };
  await s.store.change(state => state.reminders.push(fixtureReminder));
  const stale = await s.reply('Delete legacy packing', remove(root.title, 'checklist'));
  assert.match(stale, /Remove legacy checklist[\s\S]*2 subtasks/);
  await s.reply('Add a child separately', task('Find boarding pass', root.title), whatsapp);
  assert.match(await s.reply(code(stale)), /changed after the preview/);
  assert.ok((await s.store.read()).tasks.every(record => record.status === 'pending'));
  const fresh = await s.reply('Delete legacy packing', remove(root.title, 'checklist'));
  assert.match(fresh, /3 subtasks[\s\S]*1 linked reminder/);
  assert.match(await s.reply(code(fresh)), /Removed legacy checklist/);
  const removed = await s.store.read();
  assert.ok(removed.tasks.filter(record => record.id !== bill.id).every(record => record.status === 'removed'));
  assert.deepEqual(removed.tasks.find(record => record.id === bill.id), bill);
  assert.equal(removed.tasks.find(record => record.id === tickets.id).parent, root.id);
  assert.equal(removed.reminders[0].status, 'cancelled');
  assert.match(await s.reply('Undo the delete', { op: 'checklist.undo' }), /Undid the last task change/);
  assert.ok((await s.store.read()).tasks.every(record => record.status === 'pending'));
  assert.deepEqual((await s.store.read()).reminders[0], fixtureReminder);
});

test('three named lists share a trip and short follow-ups persist with stable items and progress', async t => {
  const s = await scenario(t);
  await s.reply('Create a return trip', trip('Return Trip'));
  await s.reply('Create three checklists', make(['Packing', 'Before Trip', 'On-the-way']));
  await s.reply('Add these to Packing', edit('item_add', { checklist: 'packing', items: ['Passport', 'Charger', 'Headphones'] }));
  await s.reply('Add those same items again', edit('item_add', { items: ['passport', 'Charger', 'Headphones'] }));
  await s.reply('Add those same items again', null);
  const before = await s.store.read();
  assert.ok(before.checklists.every(list => list.parent === before.trips[0].id));
  assert.equal(lists(before).Packing.items.length, 3);
  const charger = lists(before).Packing.items[1];
  assert.match(await s.reply('Mark passport done', edit('item_state', { items: ['PaSSport'], done: true })), /1\/3 completed/);
  assert.match(await s.reply('Uncheck passport', edit('item_state', { items: ['Passport'], done: false })), /0\/3 completed/);
  assert.match(await s.reply('Remove headphones', edit('item_remove', { items: ['Headphones'], all: false })), /Removed Headphones/);
  assert.match(await s.reply('Remove these two', edit('item_remove', { items: ['Passport', 'Charger'], all: false })), /0\/0 completed/);
  await s.reply('Undo', { op: 'checklist.undo' });
  await s.reply('Move the charger', edit('item_move', { item: 'Charger', destination: 'before trip', destination_parent: null }));
  await s.reply('Rename On the Way', edit('rename', { checklist: 'on the way', title: 'Airport' }));
  const removal = await s.reply('Delete Airport', edit('delete', { checklist: 'Airport' }));
  assert.equal(code(removal), undefined);
  assert.match(removal, /Removed checklist/);
  assert.equal(lists(await s.store.read()).Airport.status, 'removed');
  await s.reply('Restore Airport', edit('restore', { checklist: 'Airport', destination: null }));
  assert.match(await s.reply('Show my trip', { op: 'travel.show', id: null, history: false }), /✈️ Return Trip[\s\S]*📋 Airport — 0\/0[\s\S]*Overall 0\/2 completed/);
  const after = await s.store.read();
  assert.deepEqual(lists(after)['Before Trip'].items, [charger]);
  assert.equal(lists(after).Airport.id, lists(before)['On-the-way'].id);
  assert.equal(after.tasks.length, 0);
});

test('section operations persist scoped items and undo a reversible section removal', async t => {
  const s = await scenario(t);
  await s.reply('Create Packing', make(['Packing']));
  await s.reply('Add clothes', edit('section_create', { title: 'Clothes' }));
  await s.reply('Add several items', edit('item_add', { items: ['3 T-shirts', 'Socks'] }));
  await s.reply('Add gear', edit('section_create', { title: 'Gear' }));
  await s.reply('Add charger', edit('item_add', { items: ['Charger'] }));
  await s.reply('Change shirt count', edit('item_edit', { item: 'T-shirts', title: '5 T-shirts' }));
  await s.reply('Move socks to Gear', edit('item_move', { item: 'Socks', destination: null, destination_parent: null, destination_section: 'Gear' }));
  await s.reply('Complete the gear section', edit('section_state', { section: 'Gear', done: true }));
  const before = lists(await s.store.read()).Packing;
  assert.deepEqual(before.items.map(({ title, section, done }) => [title, before.sections.find(entry => entry.id === section).title, done]),
    [['5 T-shirts', 'Clothes', false], ['Socks', 'Gear', true], ['Charger', 'Gear', true]]);
  const deletion = await s.reply('Remove Gear', edit('section_remove', { section: 'Gear' }));
  assert.match(deletion, /Removed section[\s\S]*2 items removed/);
  assert.equal(code(deletion), undefined);
  await s.reply('Undo', { op: 'checklist.undo' });
  assert.deepEqual(lists(await s.store.read()).Packing, before);
  const clothes = await s.reply('Show clothes only', edit('show', { section: 'Clothes' }));
  assert.match(clothes, /Clothes — 0\/1[\s\S]*5 T-shirts/);
  assert.doesNotMatch(clothes, /Gear|Charger/u);
});

test('an ambiguous name asks once and explicit targets win over channel-local context', async t => {
  const s = await scenario(t);
  await s.reply('Set up Elm', [trip('Elm'), make(['Packing']), edit('item_add', { items: ['First'] })], telegram);
  await s.reply('Set up Pine', [trip('Pine'), make(['Packing']), edit('item_add', { items: ['Second'] })], whatsapp);
  await s.reply('Add to my current packing', edit('item_add', { items: ['Cord'] }), telegram);
  await s.reply('Add to Pine instead', edit('item_add', { checklist: 'Packing', parent: 'Pine', items: ['Other cord'] }), telegram);
  const ambiguous = await s.reply('Open Packing', edit('show', { checklist: 'Packing' }));
  assert.match(ambiguous, /1\. Elm → Packing[\s\S]*2\. Pine → Packing/);
  assert.match(await s.reply('2'), /Pine → Packing[\s\S]*Second/);
  const before = await s.store.read();
  const elm = before.checklists.find(list => list.parent === before.trips[0].id);
  const pine = before.checklists.find(list => list.parent === before.trips[1].id);
  assert.deepEqual(elm.items.map(item => item.title), ['First', 'Cord']);
  assert.deepEqual(pine.items.map(item => item.title), ['Second', 'Other cord']);
  assert.match(await s.reply('Clear missing', edit('item_remove', { parent: 'Elm', checklist: 'Unknown', items: ['First'], all: false })), /couldn’t find a checklist/);
  assert.deepEqual((await s.store.read()).checklists, before.checklists);
});

test('adopt task trees and move lists while retaining source tasks and standalone order', async t => {
  const s = await scenario(t);
  await s.reply('Create legacy and personal activity', [task('Legacy List'), task('Paint', 'Legacy List'),
    task('Brush', 'Legacy List'), task('Home Maintenance')]);
  const { tasks: original } = await s.store.read();
  assert.match(await s.reply('Audit', { op: 'checklist.audit' }), /Task with subtasks · Legacy List/);
  await s.reply('Adopt Legacy List', { op: 'checklist.adopt', source: 'Legacy List', title: 'Supplies', parent: 'Home Maintenance' });
  await s.reply('Move supplies', edit('move', { checklist: 'Supplies', destination: 'standalone' }));
  await s.reply('Brush first', edit('item_order', { items: ['Brush'], position: 'first' }));
  await s.reply('Use the label Roller', edit('item_edit', { item: 'Brush', title: 'Roller' }));
  let current = await s.store.read();
  assert.equal(lists(current).Supplies.parent, null);
  assert.equal(current.tasks[2].title, 'Roller');
  await s.reply('Mark roller done', edit('item_state', { items: ['Roller'], done: true }));
  await s.reply('Make roller pending', edit('item_state', { items: ['Roller'], done: false }));
  await s.reply('Remove roller from the list', edit('item_remove', { items: ['Roller'], all: false }));
  current = await s.store.read();
  assert.deepEqual(lists(current).Supplies.items.map(item => item.task), [original[1].id]);
  assert.equal(current.tasks[2].status, 'pending');
  assert.deepEqual(current.tasks.map(({ id, parent }) => ({ id, parent })), original.map(({ id, parent }) => ({ id, parent })));
});

test('same-store restart migrates explicit preparation only and stale deletion or undo cannot overwrite changes', async t => {
  const s = await scenario(t);
  await s.reply('New trip', trip('Trip'));
  await s.store.change(state => {
    delete state.checklistLegacyImported;
    state.tasks.push({ id: 'task-legacy', title: 'Preparations', status: 'completed', preparation: { trip: state.trips[0].id } },
      { id: 'task-unplaced', title: 'Shopping list', status: 'pending' });
  });
  assert.match(await s.reply('Show Trip', { op: 'travel.show', id: 'Trip', history: false }), /📋 Preparation — 1\/1[\s\S]*✅ Preparations/);
  const initial = await s.store.read();
  assert.equal(initial.checklists[0].items.length, 1);
  await s.reply('Add several preparation items', edit('item_add', { checklist: 'Preparation', items: Array.from({length: 9}, (_, index) => 'Fixture ' + index) }));
  const preview = await s.reply('Empty preparation', edit('item_remove', { checklist: 'Preparation', items: [], all: true }));
  await s.reply('Add a map to Preparation', edit('item_add', { checklist: 'Preparation', items: ['Map'] }), telegram);
  assert.match(await s.reply(code(preview)), /changed after the preview/);
  await s.reply('Add other item', edit('item_add', { checklist: 'Preparation', items: ['Ticket'] }), whatsapp);
  assert.match(await s.reply('Undo earlier map', { op: 'checklist.undo' }, telegram), /superseded/);
  await s.reply('Undo ticket', { op: 'checklist.undo' }, whatsapp);
  let after = await s.store.read();
  assert.equal(after.checklists[0].items.length, 11);
  assert.equal(after.checklists[0].items.at(-1).title, 'Map');
  assert.equal(after.checklists[0].items[0].id, initial.checklists[0].items[0].id);
  const beforeFail = after.checklists;
  assert.match(await s.reply('Try compound edit', [edit('rename', { checklist: 'Preparation', title: 'Changed' }),
    edit('item_edit', { item: 'missing', title: 'Still missing' })]), /couldn’t find/);
  after = await s.store.read();
  assert.deepEqual(after.checklists, beforeFail);
});

test('a section correction locates the just-added item, and a recurring reminder stops when its list is packed', async t => {
  const s = await scenario(t);
  await s.reply('Make Packing', make(['Packing']));
  await s.reply('Add Gear', edit('section_create', { title: 'Gear' }));
  await s.reply('Add Clothes', edit('section_create', { title: 'Clothes' }));
  await s.reply('Add socks', edit('item_add', { items: ['Socks'], section: 'Gear' }));
  const moved = await s.reply('That belongs in Clothes', edit('item_move', { item: null, destination: null, destination_parent: null, destination_section: 'Clothes' }));
  assert.match(moved, /Packing → Clothes[\s\S]*Socks/);
  await s.store.change(state => { state.settings.destination = telegram; });
  const reminder = await s.reply('Remind me every evening until packing is done', { op: 'reminder.create', title: 'Pack',
    checklist: 'Packing', task: null, when: '2027-02-01T19:00', repeat: '1 day', advance_days: null });
  assert.match(reminder, /Scheduled reminder/);
  const pending = await s.store.read();
  assert.equal(pending.reminders[0].checklist, pending.checklists[0].id);
  const received = [];
  const at = () => new Date('2027-02-01T12:00:00Z');
  await createScheduler({ store: s.store, clock: at, send: { telegram: { ...telegram, send: async text => received.push(text) } } }).tick();
  assert.deepEqual(received, ['Reminder · Pack']);
  assert.match(await s.reply('Packing complete', edit('section_state', { section: 'Clothes', done: true })), /1\/1 completed/);
  assert.equal((await s.store.read()).reminders[0].status, 'cancelled');
  assert.match(await s.reply('Undo packing completion', { op: 'checklist.undo' }), /Undid/);
  assert.equal((await s.store.read()).reminders[0].status, 'pending');
});

test('Telegram inline buttons are private and single-use while WhatsApp sends structured text', async t => {
  const s = await scenario(t);
  const outbound = [];
  const update = (update_id, content) => ({ update_id, ...content });
  const chat = { id: 12345, type: 'private' };
  const from = { id: 12345, is_bot: false };
  const message = { message_id: 7, text: 'Make Garden', chat, from };
  let updates = [update(1, { message })];
  const telegramClient = createTelegramClient({ credential: 'synthetic', async fetchImpl(url, options) {
    const method = new URL(url).pathname.split('/').at(-1);
    if (method === 'getUpdates') return Response.json({ ok: true, result: updates });
    outbound.push({ method, body: JSON.parse(options.body) });
    return Response.json({ ok: true, result: method === 'sendMessage' ? { message_id: 8, chat } : true });
  } });
  s.commands.set('Make Garden', [make(['Garden'], 'standalone'), edit('item_add', { items: ['Gloves'] })]);
  const poll = (client, origin) => pollOnce({ store: s.store, agent: s.agent(), client, channel: origin.channel, owner: origin.ownerId, clock });
  await poll(telegramClient, telegram);
  assert.match(outbound[0].body.text, /Standalone → Garden[\s\S]*⬜ Gloves[\s\S]*0\/1 completed/);
  const [view, undo] = outbound[0].body.reply_markup.inline_keyboard[0];
  assert.equal(view.text, 'View checklist');
  assert.equal(undo.text, 'Undo');
  updates = [
    update(2, { callback_query: { id: 'wrong', data: undo.callback_data, from: { ...from, id: 991 }, message } }),
    update(3, { callback_query: { id: 'view', data: view.callback_data, from, message } })
  ];
  await poll(telegramClient, telegram);
  assert.equal(outbound.filter(call => call.method === 'answerCallbackQuery').length, 1);
  assert.match(outbound.at(-1).body.text, /📋 Standalone → Garden — 0\/1/);

  let waPayload;
  s.commands.set('Show Garden', [edit('show', { checklist: 'Garden' })]);
  await poll(createWhatsAppClient({ credential: 'synthetic', async fetchImpl(url, options) {
    if (new URL(url).pathname.endsWith('/updates')) return Response.json({
      entry: [{ changes: [{ value: { messages: [{ from: whatsapp.ownerId, id: 'fixture-message', type: 'text', text: { body: 'Show Garden' } }] } }] }],
      next_offset: 1
    });
    waPayload = JSON.parse(options.body);
    return Response.json({ messages: [{ id: 'synthetic-receipt' }] });
  } }), whatsapp);
  assert.equal(waPayload.type, 'text');
  assert.equal(waPayload.text.body, outbound.at(-1).body.text);
  assert.equal(waPayload.context.message_id, 'fixture-message');

  updates = [update(4, { callback_query: { id: 'undo', data: undo.callback_data, from, message } })];
  await poll(telegramClient, telegram);
  await poll(telegramClient, telegram);
  assert.equal(outbound.filter(call => call.method === 'answerCallbackQuery').length, 2);
  assert.match(outbound.at(-1).body.text, /Undid/);
  assert.equal((await s.store.read()).checklists.length, 0);
});
