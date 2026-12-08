import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createAgent } from '../src/agent.mjs';
import { createCodexProvider } from '../src/model.mjs';
import { createScheduler, RejectedDelivery } from '../src/scheduler.mjs';
import { createStore } from '../src/storage.mjs';

const owner = { channel: 'telegram', ownerId: '12345' };
const track = (fields = {}) => ({ op: 'admin.track', kind: 'passport', label: null, due: '2027-02-05',
  reference: 'Home travel folder', advance_days: 7, ...fields });
const update = (id, fields = {}) => ({ op: 'admin.update', id, due: null, label: null, reference: null, advance_days: null, ...fields });
const prepare = (id, steps = []) => ({ op: 'admin.prepare', id, steps });

async function scenario(t) {
  const directory = await mkdtemp(path.join(tmpdir(), 'assistant-administration-test-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const store = createStore(directory);
  await store.init();
  let time = '2027-01-02T00:00:00.000Z';
  const clock = () => new Date(time);
  const requests = new Map();
  const provider = createCodexProvider({
    async run({ schema, prompt }) {
      const input = JSON.parse(prompt.slice(prompt.lastIndexOf('\n') + 1));
      const request = requests.get(input.ownerRequest);
      assert.ok(request, input.ownerRequest);
      if (schema.properties.skills) {
        assert.ok(schema.properties.skills.items.enum.includes('administration'));
        assert.match(prompt, /administration=tracking personal expiry dates/);
        return { skills: request.skills, query: request.query };
      }
      if (request.skills.includes('administration')) {
        assert.match(prompt, /name: administration/);
        assert.ok(schema.properties.actions.items.anyOf.some(option => option.properties.op.enum.includes('admin.track')));
      }
      return typeof request.result === 'function' ? request.result(input) : { actions: [request.result], message: null };
    }
  });
  const agent = () => createAgent({ store: createStore(directory), provider, clock });
  return {
    store, directory, agent, setTime: value => { time = value; },
    register(message, result, { skills = ['administration'], query = null } = {}) {
      requests.set(message, { skills, query, result });
    },
    async request(message, result, options) {
      this.register(message, result, options);
      return agent().reply(message);
    },
    scheduler(send) { return createScheduler({ store, clock, send: { telegram: { ownerId: owner.ownerId, send } } }); },
    async destination() { await store.change(state => { state.settings.destination = owner; }); }
  };
}

test('a Bangkok expiry can generate a persistent checklist and deliver one private advance reminder', async t => {
  const s = await scenario(t);
  const request = 'Track my passport expiry for February fifth and remind me seven days before';
  assert.match(await s.request(request, track()), /Tracking Passport .*2027-02-05.*adm-[a-f0-9]{16}/);
  assert.match(await s.agent().reply(request), /Already tracking/);
  const [{ id }] = (await s.store.read()).obligations;
  const tasksRequest = 'Create preparation tasks for that expiry';
  assert.match(await s.request(tasksRequest, input => {
    assert.deepEqual(input.recentRecords.find(record => record.id === id), { id, title: 'Passport' });
    assert.deepEqual(input.records.obligations, [{ id, title: 'Passport', kind: 'passport', due: '2027-02-05', status: 'active' }]);
    return { actions: [prepare(id)], message: null };
  }, { query: 'passport' }), /Added preparation tasks\.[\s\S]*Preparation checklist[\s\S]*Gather renewal materials/);
  const first = (await s.store.read()).tasks[0];
  assert.match(await s.request('Finish the first preparation task', { op: 'task.complete', id: first.id }, { skills: ['tasks'] }), /Completed task/);
  assert.match(await s.request('Prepare for the same passport expiry again', prepare(id)), /already on this checklist/);
  assert.match(await s.request('Show that passport expiry', { op: 'admin.show', id }), /Home travel folder[\s\S]*completed/);
  assert.doesNotMatch(await s.request('List administrative deadlines', { op: 'admin.list', query: null, status: 'active' }), /Home travel folder/);

  const stored = await s.store.read();
  assert.equal(stored.tasks.length, 3);
  assert.equal(stored.notes.length, 0);
  assert.ok(stored.tasks.every(task => task.preparation.obligation === id));
  assert.equal(stored.reminders[0].nextAt, '2027-01-29T02:00:00.000Z');
  assert.equal(stored.reminders.length, 1);
  await s.destination();
  const sent = [];
  const scheduler = s.scheduler(message => sent.push(message));
  s.setTime('2027-01-29T01:59:59.000Z');
  await scheduler.tick();
  assert.equal(sent.length, 0);
  s.setTime('2027-01-29T02:00:00.000Z');
  await scheduler.tick();
  await s.scheduler(message => sent.push(message)).tick();
  assert.equal(sent.length, 1);
  assert.match(sent[0], /Passport · due 2027-02-05 \(Bangkok\)/);
  assert.doesNotMatch(sent[0], /Home travel folder/);
  assert.equal(Object.values((await s.store.read()).deliveries)[0].status, 'sent');

  s.setTime('2027-02-05T16:59:59.000Z');
  assert.doesNotMatch(await s.agent().reply('List administrative deadlines'), /overdue/);
  s.setTime('2027-02-05T17:00:00.000Z');
  assert.match(await s.agent().reply('List administrative deadlines'), /overdue/);
});

test('runtime rejects identifiers, document contents and invalid schedules without partial writes', async t => {
  const s = await scenario(t);
  const invalid = [
    [track({ label: 'Fixture ＺＸ９８' }), /short descriptive label/],
    [track({ reference: 'https://fixture.invalid/passport' }), /short descriptive label/],
    [track({ reference: '/synthetic/travel' }), /short descriptive label/],
    [track({ reference: 'Fixture paragraph\nSecond line' }), /short descriptive label/],
    [track({ reference: 'Document identifier ABCD' }), /short descriptive label/],
    [track({ due: '2027-02-29' }), /calendar date is invalid/],
    [track({ due: '2027-02-05', advance_days: 366 }), /could not interpret/],
    [track({ due: '2027-01-03' }), /advance reminder time has passed/],
    [track({ document_body: 'Synthetic material' }), /could not interpret/]
  ];
  const before = await s.store.read();
  for (const [index, [action, expected]] of invalid.entries()) {
    assert.match(await s.request('Try synthetic action ' + index, action), expected);
    assert.deepEqual(await s.store.read(), before);
  }
  const rawRequest = 'Track a visa alongside the synthetic text FIXMEZX42';
  assert.match(await s.request(rawRequest, () => ({ actions: [], message: 'What date should I use?' })), /What date/);
  const stateFile = path.join(s.directory, 'state.json');
  assert.doesNotMatch(await readFile(stateFile, 'utf8'), /FIXMEZX42/);

  await s.request('Track fixture permit', track({ kind: 'permit', reference: null, advance_days: null }));
  const [{ id }] = (await s.store.read()).obligations;
  const saved = await s.store.read();
  assert.match(await s.request('Try unsafe preparation steps', prepare(id, ['Review renewal terms', 'Read WX9999'])), /short descriptive label/);
  assert.deepEqual(await s.store.read(), saved);
  assert.match(await s.request('Add two custom preparation steps', prepare(id, ['Review renewal terms', 'Check appointment options'])), /Added preparation tasks/);
  const first = (await s.store.read()).tasks[0];
  assert.match(await s.request('Try changing a linked task to an identifier', {
    op: 'task.update', id: first.id, title: 'Handle FIX321', due: null, priority: null, category: null, repeat: null
  }, { skills: ['tasks'] }), /short descriptive label/);
  assert.doesNotMatch(await readFile(stateFile, 'utf8'), /WX9999|FIX321|Synthetic material/);
});

test('date corrections replace a rejected reminder claim and completion preserves checklist history', async t => {
  const s = await scenario(t);
  await s.destination();
  await s.request('Track fixture insurance', track({ kind: 'insurance', due: '2027-06-20', reference: 'Home policy folder' }));
  const [{ id }] = (await s.store.read()).obligations;
  await s.request('Prepare to renew the insurance', prepare(id));
  const tried = [];
  const scheduler = s.scheduler(message => {
    tried.push(message);
    if (tried.length === 1) throw new RejectedDelivery({ retrySeconds: 60 });
  });
  s.setTime('2027-06-13T02:00:00.000Z');
  await scheduler.tick();
  assert.equal(Object.values((await s.store.read()).deliveries)[0].status, 'retry');
  assert.match(await s.request('Correct the expiry and clear its label', update(id, { due: '2027-06-25', reference: '' })),
    /Updated Insurance[\s\S]*2027-06-18 09:00/);
  s.setTime('2027-06-13T02:01:00.000Z');
  await scheduler.tick();
  assert.equal(tried.length, 1);
  assert.equal(Object.values((await s.store.read()).deliveries)[0].status, 'skipped');
  assert.doesNotMatch(await s.request('Show the changed expiry', { op: 'admin.show', id }), /Home policy folder/);
  assert.match(await s.request('I renewed my insurance', { op: 'admin.complete', id }), /Completed Insurance/);
  s.setTime('2027-06-18T02:00:00.000Z');
  await scheduler.tick();
  assert.equal(tried.length, 1);
  const after = await s.store.read();
  assert.ok(after.reminders.every(reminder => reminder.status === 'cancelled'));
  assert.equal(after.obligations[0].status, 'completed');
  assert.ok(after.tasks.every(task => task.status === 'pending'));
  assert.match(await s.request('List completed renewals', { op: 'admin.list', query: null, status: 'completed' }), /Insurance .*completed/);
});

test('an advance reminder expires at the start of the Bangkok due date, including a rejected delivery retry', async t => {
  const s = await scenario(t);
  await s.destination();
  await s.request('Track a fixture membership', track({ kind: 'membership', due: '2027-02-05' }));
  await s.request('Track a fixture warranty', track({ kind: 'warranty', due: '2027-02-06' }));
  const tried = [];
  const scheduler = s.scheduler(message => {
    tried.push(message);
    throw new RejectedDelivery({ retrySeconds: 60 });
  });
  s.setTime('2027-02-04T16:59:59.000Z');
  await scheduler.tick();
  assert.equal(tried.length, 2);
  s.setTime('2027-02-05T17:00:00.000Z');
  await scheduler.tick();
  assert.equal(tried.length, 2);
  assert.ok(Object.values((await s.store.read()).deliveries).every(job => job.status === 'skipped'));

  s.setTime('2027-02-06T00:00:00.000Z');
  await s.request('Track a fixture subscription', track({ kind: 'subscription', due: '2027-03-01' }));
  s.setTime('2027-02-28T17:00:00.000Z');
  await scheduler.tick();
  assert.equal(tried.length, 2);
  assert.equal((await s.store.read()).reminders.at(-1).status, 'cancelled');
});

test('legacy storage supports concurrent tracking and preparation without duplicate records', async t => {
  const s = await scenario(t);
  await s.store.change(state => { delete state.obligations; });
  s.register('Track the same fixture twice', track());
  const tracking = await Promise.all([s.agent(), s.agent()].map(agent => agent.reply('Track the same fixture twice')));
  assert.equal(tracking.filter(reply => reply.startsWith('Tracking')).length, 1);
  assert.equal(tracking.filter(reply => reply.startsWith('Already tracking')).length, 1);
  const [{ id }] = (await s.store.read()).obligations;
  s.register('Prepare for the same fixture twice', prepare(id));
  const preparing = await Promise.all([s.agent(), s.agent()].map(agent => agent.reply('Prepare for the same fixture twice')));
  assert.equal(preparing.filter(reply => reply.startsWith('Added')).length, 1);
  assert.equal(preparing.filter(reply => reply.includes('already on this checklist')).length, 1);
  const state = await s.store.read();
  assert.equal(state.obligations.length, 1);
  assert.equal(state.reminders.length, 1);
  assert.equal(state.tasks.length, 3);
});

test('cancelling only an advance reminder requires approval in the originating conversation', async t => {
  const s = await scenario(t);
  await s.destination();
  await s.request('Track a fixture visa', track({ kind: 'visa' }));
  const [{ id }] = (await s.store.read()).reminders;
  const request = 'Cancel the visa advance reminder';
  s.register(request, { op: 'reminder.cancel', id }, { skills: ['reminders'] });
  const preview = await s.agent().reply(request, owner);
  const command = preview.match(/confirm [a-f0-9]{8}/)?.[0];
  assert.ok(command, preview);
  assert.match(await s.agent().reply(command), /no matching active confirmation/i);
  assert.equal((await s.store.read()).reminders[0].status, 'pending');
  assert.match(await s.agent().reply(command, owner), /Cancelled reminder/);
  assert.equal((await s.store.read()).obligations[0].status, 'active');
  s.setTime('2027-01-29T02:00:00.000Z');
  const sent = [];
  await s.scheduler(message => sent.push(message)).tick();
  assert.deepEqual(sent, []);
});
