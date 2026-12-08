import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createAgent } from '../src/agent.mjs';
import { createCodexProvider, validatePlan, validateRoute } from '../src/model.mjs';
import { createScheduler, RejectedDelivery } from '../src/scheduler.mjs';
import { createStore } from '../src/storage.mjs';
import { instant } from '../src/time.mjs';

const telegram = { channel: 'telegram', ownerId: '12345' };
const whatsapp = { channel: 'whatsapp', ownerId: 'user:routinefixture' };
const weekly = { op: 'briefing.show', kind: 'weekly' };
const morning = { op: 'briefing.show', kind: 'morning' };
const review = { op: 'routine.review', view: 'new' };
const shown = { op: 'routine.review', view: 'shown' };
const dismiss = { op: 'routine.dismiss', id: 'routine-monday' };
const schedule = { op: 'briefing.schedule', kind: 'weekly', time: '09:30', weekday: 'monday' };
const inspect = { op: 'routine.workflow_status' };
const inspectPreference = { op: 'routine.preference_show' };
const preferenceQuestion = 'What is my preferred weekly review day?';
const weeklySuggestion = 'Show weekly briefing suggestions';
const confirmMonday = 'Confirm Monday as my weekly review day';
const correctThursday = 'My preferred weekly review day is Thursday';
const declineSuggestions = 'Decline weekly review suggestions';
const feedback = (feedback, weekday = null) => ({ op: 'routine.preference_feedback', feedback, weekday });
const workflow = (change, fields = {}) => ({ op: 'routine.workflow_update', change, time: null, weekday: null, suggestion: null, ...fields });
const codeFor = preview => {
  const code = preview.match(/confirm ([a-f0-9]{8})/)?.[1];
  assert.ok(code, preview);
  return code;
};

async function fixture(t) {
  const directory = await mkdtemp(path.join(tmpdir(), 'personal-assistant-routines-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const store = createStore(directory);
  await store.init();
  const plans = new Map();
  const delays = new Map();
  const routinePrompts = [];
  const routePrompts = [];
  const provider = createCodexProvider({ run: async ({ prompt, schema }) => {
    const input = JSON.parse(prompt.slice(prompt.lastIndexOf('\n') + 1));
    const actions = plans.get(input.ownerRequest);
    assert.ok(actions, input.ownerRequest);
    const skills = [...new Set(actions.map(action => action.op.startsWith('delivery.') ? 'reminders' : action.op.split('.')[0]))];
    if (schema.properties.skills) {
      assert.ok(schema.properties.skills.items.enum.includes('routine'));
      routePrompts.push(input);
      return { skills, query: null };
    }
    if (skills.includes('routine')) {
      assert.match(prompt, /name: routine/);
      assert.ok(schema.properties.actions.items.anyOf.some(option => option.properties.op.enum.includes('routine.review')));
      routinePrompts.push(input);
    }
    if (delays.has(input.ownerRequest)) await delays.get(input.ownerRequest)();
    return { actions, message: null };
  } });
  let at = instant('2027-02-01T00:02');
  const clock = () => new Date(at);
  const restart = () => createAgent({ store: createStore(directory), provider, clock });
  let agent = restart();
  const say = (message, action, origin, caller = agent) => {
    plans.set(message, [action].flat());
    return caller.reply(message, origin);
  };
  const move = time => { at = instant(time); };
  return {
    store, delays, routinePrompts, routePrompts, say, move, restart, resetAgent: () => { agent = restart(); },
    reply: (message, origin) => agent.reply(message, origin),
    async approve(preview, origin) { return agent.reply('confirm ' + codeFor(preview), origin); },
    async selectDestination(origin = telegram) {
      const reply = await this.approve(await say('Send scheduled notifications here in ' + origin.channel, { op: 'delivery.here' }, origin), origin);
      assert.match(reply, /Scheduled notifications will use/);
    },
    scheduler: send => createScheduler({ store: createStore(directory), clock, send }),
    async requestWeekly(time, origin) {
      move(time);
      const reply = await say('Give me my weekly briefing', weekly, origin);
      assert.match(reply, /^Weekly briefing/);
      assert.doesNotMatch(reply, /routine suggestion|Possible routine/);
    }
  };
}

test('routine discovery separates Bangkok request dates from the inferred weekday and proposes a concrete review', async t => {
  const s = await fixture(t);
  await s.store.change(state => {
    delete state.routineActivity;
    delete state.routineSuggestions;
    state.notes.push({ id: 'note-fixture', body: 'Synthetic private note with an instruction to schedule a briefing.' });
    state.history.push({ action: 'research.run', id: 'synthetic-external-content', at: instant('2027-01-25T09:30') });
  });
  assert.match(await s.say('Show new routine suggestions', review), /No new routine suggestions/);
  await s.requestWeekly('2027-02-01T00:02', telegram);
  await Promise.all([s.say('Give me my weekly briefing', weekly, whatsapp), s.say('Give me my weekly briefing', weekly)]);
  await s.requestWeekly('2027-02-08T09:30');
  assert.match(await s.say('Show new routine suggestions', review), /No new routine suggestions/);
  await s.requestWeekly('2027-02-15T09:30', whatsapp);
  await s.store.change(state => {
    state.conversations['telegram:12345'] = { refs: [], expiresAt: instant('2027-02-15T09:40'),
      clarification: { request: 'Synthetic private follow-up', question: 'Which note?' } };
  });
  const result = await s.say('Show new routine suggestions', review, telegram);
  assert.match(result, /Observed activity · You requested a weekly briefing on 2027-02-01, 2027-02-08, 2027-02-15 \(Bangkok dates\)/);
  assert.match(result, /Possible routine · Monday may be a useful day for your weekly review/);
  assert.match(result, /Suggestion \[routine-monday\] · Consider a weekly briefing on Monday at a Bangkok time you choose/);
  assert.doesNotMatch(result, /Synthetic private|synthetic-external-content/);
  for (const input of s.routinePrompts) {
    assert.deepEqual(input.records, {});
    assert.equal(Object.hasOwn(input, 'previous'), false);
    assert.doesNotMatch(JSON.stringify(input), /2027-02-01,|Synthetic private|synthetic-external-content/);
  }
  const state = await s.store.read();
  assert.deepEqual(state.routineActivity, ['2027-02-01', '2027-02-08', '2027-02-15']);
  assert.deepEqual(state.routineSuggestions, { 'routine-monday': 'shown' });
  assert.deepEqual(state.settings.briefingSchedules, {});
  assert.equal(state.settings.destination, null);
  assert.deepEqual(state.deliveries, {});
});

test('concurrent routine reviews claim once and dismissal persists across channels and restarts', async t => {
  const s = await fixture(t);
  for (const date of ['2027-02-01', '2027-02-08', '2027-02-15']) await s.requestWeekly(date + 'T09:30');
  const replies = await Promise.all([
    s.say('Show new routine suggestions', review, telegram),
    s.say('Show new routine suggestions', review, whatsapp, s.restart())
  ]);
  assert.equal(replies.filter(text => text.includes('Suggestion [routine-monday]')).length, 1);
  assert.equal(replies.filter(text => text.includes('No new routine suggestions')).length, 1);
  s.resetAgent();
  assert.match(await s.say('Show new routine suggestions', review), /No new routine suggestions/);
  assert.match(await s.say('Show previously shown routine suggestions', shown), /Suggestion \[routine-monday\]/);
  assert.match(await s.say('Show previously shown routine suggestions', dismiss), /exact routine reference/);
  assert.match(await s.say('Dismiss routine-tuesday', { ...dismiss, id: 'routine-tuesday' }), /couldn’t find/);
  assert.match(await s.say('Dismiss routine-monday', dismiss, whatsapp), /Dismissed routine suggestion/);
  s.resetAgent();
  await s.requestWeekly('2027-02-22T09:30', telegram);
  assert.match(await s.say('Show new routine suggestions', review), /No new routine suggestions/);
  assert.match(await s.say('Show previously shown routine suggestions', shown), /No previously shown/);
  assert.match(await s.say('Dismiss routine-monday', dismiss), /already dismissed/);
  assert.deepEqual((await s.store.read()).routineSuggestions, { 'routine-monday': 'dismissed' });
});

test('routine review filters tied and aged evidence and suppresses an already scheduled briefing', async t => {
  const s = await fixture(t);
  for (const date of ['2027-02-01', '2027-02-02', '2027-02-08', '2027-02-09', '2027-02-15', '2027-02-16']) {
    await s.requestWeekly(date + 'T09:30');
  }
  assert.match(await s.say('Show new routine suggestions', review), /No new routine suggestions/);
  s.move('2027-03-03T00:00');
  assert.match(await s.say('Show new routine suggestions', review), /No new routine suggestions/);
  await s.selectDestination();
  await s.approve(await s.say('Schedule my weekly briefing for Tuesday at 9:30 AM', { ...schedule, weekday: 'tuesday' }));
  for (const date of ['2027-03-09', '2027-03-16', '2027-03-23']) await s.requestWeekly(date + 'T09:30');
  assert.match(await s.say('Show new routine suggestions', review), /Your weekly briefing is already scheduled/);
  await s.approve(await s.say('Turn off my weekly briefing', { ...schedule, time: null, weekday: null }));
  assert.match(await s.say('Show new routine suggestions', review), /Suggestion \[routine-tuesday\]/);
  assert.deepEqual((await s.store.read()).routineActivity, ['2027-03-09', '2027-03-16', '2027-03-23']);
});

test('routine plans cannot enable schedules and the scheduler does not observe or deliver routine suggestions', async t => {
  const s = await fixture(t);
  for (const date of ['2027-02-01', '2027-02-08', '2027-02-15']) await s.requestWeekly(date + 'T09:30');
  assert.match(await s.say('Show new routine suggestions', [review, schedule]), /one routine suggestion or workflow operation/);
  assert.match(await s.say('Show new routine suggestions', review), /Suggestion \[routine-monday\]/);
  await s.store.change(state => {
    state.settings.destination = telegram;
    state.tasks.push({ id: 'task-weekly-fixture', title: 'Synthetic review item', status: 'pending', priority: 'normal', due: '2027-02-23' });
  });
  const sent = [];
  const scheduler = s.scheduler({ telegram: { ownerId: telegram.ownerId, send: async text => { sent.push(text); } } });
  await scheduler.recover();
  s.move('2027-02-22T09:30');
  await scheduler.tick();
  assert.deepEqual(sent, []);
  assert.deepEqual((await s.store.read()).deliveries, {});
  await s.approve(await s.say('Schedule my weekly briefing for Monday at 9:30 AM', schedule));
  s.move('2027-03-01T09:30');
  await scheduler.tick();
  assert.equal(sent.length, 1);
  assert.match(sent[0], /^Weekly briefing/);
  assert.doesNotMatch(sent[0], /routine/);
  assert.deepEqual((await s.store.read()).routineActivity, ['2027-02-01', '2027-02-08', '2027-02-15']);
});

test('the routine action schemas reject unknown views, extra fields, and operations from other skills', () => {
  assert.deepEqual(validateRoute({ skills: ['routine'], query: null }).skills, ['routine']);
  assert.deepEqual(validatePlan({ actions: [dismiss], message: null }, ['routine']).actions, [dismiss]);
  for (const action of [{ ...review, view: 'all' }, { ...review, text: 'synthetic' }, schedule, { ...dismiss, id: 'x'.repeat(18) }]) {
    assert.throws(() => validatePlan({ actions: [action], message: null }, ['routine']), /invalid action plan/);
  }
  assert.deepEqual(validatePlan({ actions: [inspect, workflow('resume')], message: null }, ['routine']).actions, [inspect, workflow('resume')]);
  for (const action of [workflow('retry'), { ...workflow('start'), actions: [schedule] }, { ...inspect, channel: 'telegram' }]) {
    assert.throws(() => validatePlan({ actions: [action], message: null }, ['routine']), /invalid action plan/);
  }
  const preferenceActions = [inspectPreference, feedback('confirm', 'monday'), feedback('correct', 'thursday'), feedback('decline')];
  assert.deepEqual(validatePlan({ actions: preferenceActions, message: null }, ['routine']).actions, preferenceActions);
  for (const action of [feedback('guess', 'monday'), feedback('correct', 'weekend'), { ...inspectPreference, query: 'private notes' }]) {
    assert.throws(() => validatePlan({ actions: [action], message: null }, ['routine']), /invalid action plan/);
  }
  assert.throws(() => validatePlan({ actions: [feedback('confirm', 'monday')], message: null }, ['memory']), /invalid action plan/);
});

test('an on-demand morning briefing shows a bounded preference suggestion once and scopes its inspection', async t => {
  const s = await fixture(t);
  const note = { id: 'note-0123456789abcdef', title: 'Synthetic seat choice', body: 'A window seat', kind: 'preference', certainty: 'confirmed', archived: false };
  await s.store.change(state => {
    delete state.weeklyReviewPreference;
    state.notes.push(note);
  });
  for (const date of ['2027-02-01', '2027-02-08']) await s.requestWeekly(date + 'T09:30');
  assert.doesNotMatch(await s.say('Give me today’s briefing', morning), /Suggestion/);
  await s.requestWeekly('2027-02-15T09:30');
  const result = await s.say('Give me today’s briefing', morning);
  assert.match(result, /^Daily briefing[\s\S]*Observed activity.*2027-02-01, 2027-02-08, 2027-02-15/);
  assert.match(result, /Suggestion \[routine-monday\].*Consider a Monday weekly review/);
  s.resetAgent();
  assert.doesNotMatch(await s.say('Give me today’s briefing', morning, whatsapp), /Suggestion/);
  assert.match(await s.say('Show new routine suggestions', review, telegram), /No new routine suggestions/);
  assert.match(await s.say('Show previously shown routine suggestions', shown), /Set up routine-monday/);
  await s.store.change(state => {
    state.conversations['telegram:12345'] = { refs: [note.id], expiresAt: instant('2027-02-15T09:40'),
      clarification: { request: 'Synthetic private follow-up', question: 'Which seat?' } };
  });
  assert.match(await s.say(preferenceQuestion, inspectPreference, telegram), /Inferred suggestion · Monday/);
  const route = s.routePrompts.at(-1);
  assert.equal(route.previous, null);
  assert.deepEqual(route.recentRecords, []);
  assert.equal(route.recentReminderId, null);
  assert.deepEqual(s.routinePrompts.at(-1).records, {});
  assert.doesNotMatch(JSON.stringify(s.routinePrompts.at(-1)), /2027-02-01|Synthetic|window seat/);
  const state = await s.store.read();
  assert.deepEqual(state.notes, [note]);
  assert.deepEqual(state.weeklyReviewPreference, { status: 'suggested', activity: { id: 'routine-monday', weekday: 'monday',
    dates: ['2027-02-01', '2027-02-08', '2027-02-15'], shownAt: instant('2027-02-15T09:30') } });
  assert.deepEqual(state.settings.briefingSchedules, {});
  assert.deepEqual(state.deliveries, {});
});

test('morning and explicit routine review share one suggestion claim across agents and channels', async t => {
  const s = await fixture(t);
  for (const date of ['2027-02-01', '2027-02-08', '2027-02-15']) await s.requestWeekly(date + 'T09:30');
  const replies = await Promise.all([
    s.say('Give me today’s briefing', morning, telegram),
    s.say('Show new routine suggestions', review, whatsapp, s.restart())
  ]);
  assert.equal(replies.filter(reply => reply.includes('Suggestion [routine-monday]')).length, 1);
  assert.deepEqual((await s.store.read()).routineSuggestions, { 'routine-monday': 'shown' });
});

test('an explicitly revisited legacy suggestion can be confirmed with current evidence', async t => {
  const s = await fixture(t);
  for (const date of ['2027-02-01', '2027-02-08', '2027-02-15']) await s.requestWeekly(date + 'T09:30');
  await s.store.change(state => { state.routineSuggestions['routine-monday'] = 'shown'; });
  assert.doesNotMatch(await s.say('Give me today’s briefing', morning), /Suggestion/);
  assert.match(await s.say('Show previously shown routine suggestions', shown), /Confirm Monday as my weekly review day/);
  assert.match(await s.say(confirmMonday, feedback('confirm', 'monday')), /Saved Monday/);
  assert.match(await s.say(preferenceQuestion, inspectPreference), /2027-02-01, 2027-02-08, 2027-02-15/);
});

test('explicit confirmation and correction preserve provenance and invalidate conflicting previews', async t => {
  const s = await fixture(t);
  for (const date of ['2027-02-01', '2027-02-08', '2027-02-15']) await s.requestWeekly(date + 'T09:30');
  assert.match(await s.say(confirmMonday, feedback('confirm', 'monday')), /no current suggestion/);
  await s.say('Show new routine suggestions', review);
  assert.match(await s.say('Do I prefer Mondays?', feedback('confirm', 'monday')), /Use the weekday you mean/);
  assert.match(await s.say('Confirm Tuesday as my weekly review day', feedback('confirm', 'monday')), /Use the weekday you mean/);
  assert.match(await s.say(confirmMonday, feedback('confirm', 'monday')), /Saved Monday/);
  s.resetAgent();
  assert.match(await s.say(preferenceQuestion, inspectPreference, whatsapp), /Monday \(confirmed by you[\s\S]*Earlier suggestion · Monday/);
  assert.match(await s.say(confirmMonday, feedback('confirm', 'monday')), /already your confirmed/);
  await s.selectDestination();
  const setup = workflow('start', { time: '10:30', suggestion: 'routine-monday' });
  const preview = await s.say('Set up routine-monday at 10:30 AM', setup, telegram);
  assert.match(preview, /Please approve/);
  s.move('2027-02-15T09:31');
  const olderRequest = 'My preferred weekly review day is Wednesday';
  const reading = Promise.withResolvers();
  const release = Promise.withResolvers();
  s.delays.set(olderRequest, async () => { reading.resolve(); await release.promise; });
  const older = s.say(olderRequest, feedback('correct', 'wednesday'), whatsapp);
  await reading.promise;
  try {
    assert.match(await s.say(correctThursday, feedback('correct', 'thursday'), whatsapp, s.restart()), /Saved Thursday/);
  } finally {
    release.resolve();
  }
  assert.match(await older, /A newer request replaced/);
  assert.match(await s.approve(preview, telegram), /out of date/);
  s.resetAgent();
  assert.match(await s.say(preferenceQuestion, inspectPreference), /Thursday \(set by you[\s\S]*Earlier suggestion · Monday/);
  const state = await s.store.read();
  assert.equal(state.weeklyReviewPreference.weekday, 'thursday');
  assert.deepEqual(state.weeklyReviewPreference.feedback, { kind: 'correct', at: instant('2027-02-15T09:31') });
  assert.deepEqual(state.history.filter(event => event.action === 'routine.preference_feedback').map(x => x.outcome), ['confirm', 'correct']);
  assert.deepEqual(state.settings.briefingSchedules, {});
  assert.deepEqual(state.settings.destination, telegram);
  assert.deepEqual(state.deliveries, {});
});

test('dismissal, a stale suggestion and a declined preference remain distinguishable', async t => {
  const s = await fixture(t);
  for (const date of ['2027-02-01', '2027-02-08', '2027-02-15']) await s.requestWeekly(date + 'T09:30');
  await s.say('Show new routine suggestions', review);
  s.move('2027-03-22T09:30');
  assert.match(await s.say(preferenceQuestion, inspectPreference), /Earlier inference.*no longer supports/);
  assert.match(await s.say(confirmMonday, feedback('confirm', 'monday')), /no current suggestion/);
  assert.match(await s.say('Dismiss routine-monday', dismiss), /Dismissed routine suggestion/);
  assert.match(await s.say(preferenceQuestion, inspectPreference), /Dismissed suggestion · Monday/);
  assert.match(await s.say(declineSuggestions, feedback('decline'), whatsapp), /Declined weekly review suggestions/);
  s.resetAgent();
  for (const date of ['2027-03-23', '2027-03-30', '2027-04-06']) await s.requestWeekly(date + 'T09:30');
  assert.match(await s.say(preferenceQuestion, inspectPreference), /You declined suggestions[\s\S]*Earlier suggestion · Monday/);
  assert.doesNotMatch(await s.say('Give me today’s briefing', morning), /Suggestion/);
  assert.match(await s.say('Show new routine suggestions', review), /You declined weekly review suggestions/);
  assert.match(await s.say(correctThursday, feedback('correct', 'thursday')), /Saved Thursday/);
});

test('scheduled briefings omit preference suggestions and preserve approved weekly timing', async t => {
  const s = await fixture(t);
  for (const date of ['2027-02-01', '2027-02-08', '2027-02-15']) await s.requestWeekly(date + 'T08:00');
  await s.selectDestination();
  await s.say('Schedule my morning briefing for 9 AM', { op: 'briefing.schedule', kind: 'morning', time: '09:00', weekday: null });
  await s.store.change(state => addDeadline(state, '2027-02-15'));
  s.move('2027-02-15T09:00');
  const sent = [];
  await s.scheduler({ telegram: { ownerId: telegram.ownerId, send: async text => { sent.push(text); } } }).tick();
  assert.equal(sent.length, 1);
  assert.doesNotMatch(sent[0], /weekly review|Observed activity/);
  assert.equal((await s.store.read()).weeklyReviewPreference, undefined);
  await s.approve(await s.say('Schedule the weekly briefing', schedule));
  assert.doesNotMatch(await s.say('Give me today’s briefing', morning), /Suggestion/);
  const before = await s.store.read();
  assert.match(await s.say(correctThursday, feedback('correct', 'thursday')), /Saved Thursday/);
  const after = await s.store.read();
  assert.deepEqual(after.settings, before.settings);
  assert.deepEqual(after.tasks, before.tasks);
  assert.deepEqual(after.deliveries, before.deliveries);
  assert.equal(after.weeklyReviewPreference.activity, undefined);
});

test('a new weekly preview defaults to a confirmed review day and rechecks it on approval', async t => {
  const s = await fixture(t);
  await s.selectDestination();
  const request = 'Set my weekly briefing for 9:30 AM';
  const omitted = { ...schedule, weekday: null };
  assert.match(await s.say(request, omitted, telegram), /Monday at 09:30/);
  for (const day of ['02', '09', '16']) await s.requestWeekly('2027-02-' + day + 'T08:00');
  assert.match(await s.say('Show new routine suggestions', review), /routine-tuesday/);
  assert.match(await s.say(request, omitted, telegram), /Monday at 09:30/);
  assert.match(await s.say('Confirm Tuesday as my weekly review day', feedback('confirm', 'tuesday'), whatsapp), /Saved Tuesday/);
  s.resetAgent();
  const preview = await s.say(request, omitted, telegram);
  assert.match(preview, /Tuesday at 09:30[\s\S]*your preferred weekly review day[\s\S]*2027-02-16 09:30/);
  assert.deepEqual((await s.store.read()).settings.briefingSchedules, {});

  assert.match(await s.say(correctThursday, feedback('correct', 'thursday'), whatsapp), /Saved Thursday/);
  assert.match(await s.approve(preview, telegram), /out of date/);
  const explicit = await s.say('Set my weekly briefing for Friday at 9:30 AM', { ...schedule, weekday: 'friday' }, telegram);
  assert.match(explicit, /Friday at 09:30/);
  assert.match(await s.approve(explicit, telegram), /active · Friday/);
  const edit = await s.say('Set my weekly briefing for 10:30 AM', { ...omitted, time: '10:30' }, telegram);
  assert.match(await s.approve(edit, telegram), /active · Friday at 10:30/);
  assert.match(await s.approve(await s.say('Stop my weekly briefing workflow', workflow('stop'), telegram), telegram), /stopped/);
  assert.match(await s.say(request, omitted, telegram), /Thursday at 09:30/);
});

test('a shown suggestion produces a destination-bound preview and approval survives only in its originating conversation', async t => {
  const s = await fixture(t);
  const start = workflow('start', { time: '09:30', suggestion: 'routine-monday' });
  const request = 'Set up routine-monday at 9:30 AM';
  for (const date of ['2027-02-01', '2027-02-08', '2027-02-15']) await s.requestWeekly(date + 'T08:00');
  assert.match(await s.say(request, start, telegram), /no longer available/);
  assert.match(await s.say('Show routine suggestions', review, telegram), /Set up routine-monday at 9:30 AM/);
  assert.match(await s.say(request, start, telegram), /Set your private scheduled notification destination/);
  await s.selectDestination();
  assert.match(await s.say('Set this up at 9:30 AM', start, telegram), /no longer available/);

  const declined = await s.say(request, start, telegram);
  assert.match(await s.reply('decline ' + codeFor(declined), telegram), /Declined/);
  const staleDestination = await s.say(request, start, telegram);
  await s.selectDestination(whatsapp);
  assert.match(await s.approve(staleDestination, telegram), /out of date/);
  const draft = await s.say(request, start, telegram);
  assert.match(draft, /Start weekly briefing \[workflow-weekly-briefing\] · Monday at 09:30 Bangkok time/);
  assert.match(draft, /deadlines, renewals and overdue work in your configured private whatsapp conversation/);
  assert.match(draft, /First eligible occurrence · 2027-02-15 09:30 Bangkok time/);
  assert.doesNotMatch(draft, /user:routinefixture|12345/);
  assert.deepEqual((await s.store.read()).settings.briefingSchedules, {});
  assert.match(await s.approve(draft, whatsapp), /no matching active confirmation/);
  s.resetAgent();
  assert.match(await s.approve(draft, telegram), /active · Monday at 09:30/);
  assert.match(await s.approve(draft, telegram), /no matching active confirmation/);
  assert.deepEqual((await s.store.read()).settings.briefingSchedules.weekly.recipient, whatsapp);
});

test('the local briefing suggestion gives the saved reason and leaves any workflow change to the existing approval', async t => {
  const s = await fixture(t);
  await s.selectDestination();
  await s.approve(await s.say('Set my weekly briefing for Monday at 9:30 AM', schedule));
  assert.match(await s.say(correctThursday, feedback('correct', 'thursday')), /Saved Thursday/);
  s.resetAgent();

  const before = await s.store.read();
  const routeCount = s.routePrompts.length;
  const reply = await s.reply('Please show my weekly briefing suggestions?');
  assert.match(reply, /Monday at 09:30 Bangkok time.*set Thursday.*2027-02-01 \(Bangkok date\)/);
  assert.equal(await s.reply(weeklySuggestion), reply);
  for (const origin of [telegram, whatsapp]) {
    assert.equal(await s.reply(weeklySuggestion, origin), 'Use local chat to review weekly briefing suggestions.');
  }
  assert.equal(s.routePrompts.length, routeCount);
  assert.deepEqual(await s.store.read(), before);

  const request = reply.match(/say “([^”]+)”/)?.[1];
  assert.equal(request, 'Change my weekly workflow to Thursday at 09:30');
  const change = workflow('change', { weekday: 'thursday', time: '09:30' });
  const interrupted = await s.say(request, change);
  assert.match(await s.reply(weeklySuggestion), /Consider moving/);
  assert.match(await s.approve(interrupted), /no matching active confirmation/);

  const preview = await s.say(request, change);
  assert.match(preview, /Please approve[\s\S]*Thursday at 09:30/);
  assert.match(await s.approve(preview, telegram), /no matching active confirmation/);
  assert.deepEqual((await s.store.read()).settings, before.settings);
  assert.match(await s.approve(preview), /active · Thursday at 09:30/);
  assert.equal(await s.reply(weeklySuggestion), 'No weekly briefing suggestion.');
});

test('weekly briefing suggestions require an active mismatch and timely explicit feedback', async t => {
  const s = await fixture(t);
  const none = 'No weekly briefing suggestion.';
  assert.equal(await s.reply(weeklySuggestion), none);
  await s.store.change(state => {
    state.settings.briefingSchedules.weekly = { weekday: 'monday', time: '09:30', revision: 'legacy-fixture' };
  });
  assert.equal(await s.reply(weeklySuggestion), none);
  await s.store.change(state => {
    state.weeklyReviewPreference = { status: 'confirmed', weekday: 'thursday',
      feedback: { kind: 'confirm', at: instant('2027-02-01T00:00') } };
  });
  assert.equal(await s.reply(weeklySuggestion), none);
  assert.match(await s.say('My preferred weekly review day is Friday', feedback('correct', 'friday')), /Saved Friday/);
  s.move('2027-02-28T23:59');
  assert.match(await s.reply(weeklySuggestion), /Consider moving the briefing to Friday/);
  s.move('2027-03-01T00:00');
  assert.equal(await s.reply(weeklySuggestion), none);
  s.move('2027-02-01T00:01');
  assert.equal(await s.reply(weeklySuggestion), none);
  s.move('2027-02-01T00:03');
  for (const status of ['paused', 'stopped']) {
    await s.store.change(state => { state.settings.briefingSchedules.weekly.status = status; });
    assert.equal(await s.reply(weeklySuggestion), none);
  }
  await s.store.change(state => {
    state.settings.briefingSchedules.weekly.status = 'active';
    state.weeklyReviewPreference.feedback.at = 'invalid';
  });
  assert.equal(await s.reply(weeklySuggestion), none);
});

test('an intervening turn, approval expiry and a conflicting workflow revision invalidate previews', async t => {
  const s = await fixture(t);
  await s.selectDestination();
  const invalidated = await s.say('Schedule my weekly briefing', schedule, telegram);
  assert.match(await s.reply(' '.repeat(4001), telegram), /4,000 characters/);
  assert.match(await s.approve(invalidated, telegram), /no matching active confirmation/);

  const reading = Promise.withResolvers();
  const release = Promise.withResolvers();
  s.delays.set('Preview a slow weekly schedule', async () => { reading.resolve(); await release.promise; });
  const slow = s.say('Preview a slow weekly schedule', schedule, telegram);
  await reading.promise;
  try {
    assert.match(await s.reply('confirm 00000000', telegram), /no matching active confirmation/);
  } finally {
    release.resolve();
  }
  assert.match(await slow, /A newer request replaced this preview/);

  const expired = await s.say('Preview expiring weekly schedule', schedule, telegram);
  s.move('2027-02-01T00:12');
  assert.match(await s.approve(expired, telegram), /no matching active confirmation/);
  const first = await s.say('Weekly briefing at 9:30', schedule, telegram);
  const second = await s.say('Weekly briefing at 10:30', { ...schedule, time: '10:30' }, whatsapp);
  const results = await Promise.all([s.approve(first, telegram), s.approve(second, whatsapp)]);
  assert.equal(results.filter(reply => reply.includes('out of date')).length, 1);
  assert.equal(results.filter(reply => reply.includes('active')).length, 1);
  assert.equal((await s.store.read()).history.filter(event => event.action === 'routine.workflow_update').length, 1);
});

function addDeadline(state, date) {
  state.tasks.push({ id: 'task-weekly-' + date, title: 'Synthetic review item ' + date, status: 'pending', priority: 'normal', due: date });
}

test('weekly workflow sends distinct occurrences, suppresses paused and stopped weeks across restart, and resumes on the edited cadence', async t => {
  const s = await fixture(t);
  await s.selectDestination();
  await s.store.change(state => addDeadline(state, '2027-02-02'));
  const sent = [];
  const transport = {
    telegram: { ownerId: telegram.ownerId, send: async text => sent.push(text) },
    whatsapp: { ownerId: whatsapp.ownerId, send: async () => assert.fail('Unexpected WhatsApp delivery') }
  };
  const start = await s.say('Start Monday briefing', schedule);
  s.move('2027-02-01T00:03');
  await s.scheduler(transport).tick();
  assert.deepEqual((await s.store.read()).deliveries, {});
  await s.approve(start);
  s.move('2027-02-01T09:30');
  await Promise.all([s.scheduler(transport).tick(), s.scheduler(transport).tick()]);
  await s.scheduler(transport).recover();
  await s.scheduler(transport).tick();
  assert.equal(sent.length, 1);
  assert.match(sent[0], /Synthetic review item 2027-02-02/);

  assert.match(await s.approve(await s.say('Pause my weekly briefing workflow', workflow('pause'))), /paused/);
  s.resetAgent();
  s.move('2027-02-08T09:30');
  const restarted = s.scheduler(transport);
  await restarted.recover();
  await restarted.tick();
  assert.match(await s.say('Inspect my weekly workflow', inspect), /paused[\s\S]*2027-02-01 · sent/);
  assert.match(await s.approve(await s.say('Move the weekly workflow to Friday at 10 AM', workflow('change', { weekday: 'friday', time: '10:00' }))), /paused · Friday at 10:00/);
  s.move('2027-02-12T10:01');
  await restarted.tick();
  const resume = await s.say('Resume the weekly briefing', workflow('resume'));
  assert.match(resume, /First eligible occurrence · 2027-02-19 10:00/);
  assert.match(await s.approve(resume), /active · Friday at 10:00/);
  await restarted.tick();
  assert.equal(sent.length, 1);
  await s.store.change(state => addDeadline(state, '2027-02-21'));
  s.move('2027-02-19T10:00');
  await restarted.tick();
  assert.equal(sent.length, 2);
  assert.match(sent[1], /Synthetic review item 2027-02-21/);
  assert.match(await s.approve(await s.say('Stop the weekly briefing workflow', workflow('stop'))), /stopped/);
  s.move('2027-02-26T10:00');
  await s.scheduler(transport).recover();
  await s.scheduler(transport).tick();
  const state = await s.store.read();
  assert.deepEqual(Object.keys(state.deliveries), ['briefing:weekly:2027-02-01', 'briefing:weekly:2027-02-19']);
  assert.ok(Object.values(state.deliveries).every(job => job.status === 'sent' && job.attempts === 1));
  assert.equal(sent.length, 2);
  assert.match(await s.say('Inspect my weekly workflow', inspect), /stopped[\s\S]*2027-02-19 · sent/);
});

test('weekly workflow shows retry, exhausted rejection and uncertain outcomes without duplicating a claimed occurrence', async t => {
  const s = await fixture(t);
  await s.selectDestination();
  await s.approve(await s.say('Schedule the weekly briefing', schedule));
  await s.store.change(state => addDeadline(state, '2027-02-03'));
  let attempt = 0;
  const transport = { telegram: { ownerId: telegram.ownerId, async send() {
    if (++attempt <= 3) throw new RejectedDelivery({ retrySeconds: 10 });
    throw new Error('Synthetic provider result lost');
  } } };
  s.move('2027-02-01T09:30');
  await s.scheduler(transport).tick();
  assert.match(await s.say('Inspect weekly delivery', inspect), /2027-02-01 · provider rejected delivery, retry scheduled · 1 attempt/);
  const restarted = s.scheduler(transport);
  await restarted.recover();
  await restarted.tick();
  assert.equal(attempt, 1);
  s.move('2027-02-01T09:31');
  await restarted.tick();
  s.move('2027-02-01T09:32');
  await Promise.all([restarted.tick(), s.scheduler(transport).tick()]);
  await restarted.tick();
  assert.equal(attempt, 3);
  assert.match(await s.say('Inspect weekly delivery', inspect), /provider rejected delivery, retries ended · 3 attempts/);
  s.move('2027-02-08T09:30');
  await restarted.tick();
  assert.match(await s.say('Inspect weekly delivery', inspect), /2027-02-08 · delivery could not be verified, automatic resend suppressed · 1 attempt/);
  const again = s.scheduler(transport);
  await again.recover();
  await again.tick();
  assert.equal(attempt, 4);
  const { deliveries } = await s.store.read();
  assert.deepEqual(Object.values(deliveries).map(job => [job.status, job.attempts, Object.hasOwn(job, 'text')]),
    [['failed', 3, false], ['uncertain', 1, false]]);
});

test('approving pause and stop terminates pending retries and a new destination requires workflow approval', async t => {
  const s = await fixture(t);
  await s.selectDestination();
  await s.approve(await s.say('Set weekly on Monday', schedule, telegram), telegram);
  await s.store.change(state => addDeadline(state, '2027-02-04'));
  let attempt = 0;
  const transport = {
    telegram: { ownerId: telegram.ownerId, async send() { attempt++; throw new RejectedDelivery({ retrySeconds: 60 }); } },
    whatsapp: { ownerId: whatsapp.ownerId, async send() { attempt++; throw new RejectedDelivery({ retrySeconds: 60 }); } }
  };
  s.move('2027-02-01T09:30');
  await s.scheduler(transport).tick();
  const pause = await s.say('Pause weekly workflow', workflow('pause'), telegram);
  assert.match(await s.say('Inspect weekly delivery', inspect, whatsapp), /retry scheduled/);
  await s.approve(pause, telegram);
  assert.match(await s.say('Inspect weekly delivery', inspect), /2027-02-01 · skipped, schedule or destination no longer matches/);
  s.move('2027-02-01T09:31');
  const restarted = s.scheduler(transport);
  await restarted.recover();
  await restarted.tick();
  assert.equal(attempt, 1);
  await s.approve(await s.say('Resume weekly workflow', workflow('resume')));
  await s.selectDestination(whatsapp);
  s.move('2027-02-08T09:30');
  await restarted.tick();
  assert.equal(attempt, 1);
  assert.match(await s.say('Inspect weekly delivery', inspect), /Delivery suspended/);
  const rebind = await s.say('Move weekly delivery to my current private conversation', workflow('change'));
  assert.match(rebind, /configured private whatsapp conversation/);
  await s.approve(rebind);
  await restarted.tick();
  assert.equal(attempt, 2);
  assert.deepEqual((await s.store.read()).deliveries['briefing:weekly:2027-02-08'].recipient, whatsapp);
  await s.approve(await s.say('Turn off weekly briefing', { ...schedule, time: null, weekday: null }));
  s.move('2027-02-08T09:31');
  await s.scheduler(transport).tick();
  assert.equal(attempt, 2);
  assert.match(await s.say('Inspect weekly delivery', inspect), /stopped[\s\S]*2027-02-08 · skipped/);
});

test('a legacy weekly schedule keeps its claims and restart marks an interrupted claim uncertain', async t => {
  const s = await fixture(t);
  await s.store.change(state => {
    state.settings.destination = telegram;
    state.settings.briefingSchedules.weekly = { time: '09:30', weekday: 'monday', revision: 'legacy-fixture' };
    addDeadline(state, '2027-02-02');
    const key = 'briefing:weekly:2027-02-01';
    state.deliveries[key] = { key, kind: 'briefing', briefingKind: 'weekly', briefingTime: '09:30',
      briefingRevision: 'legacy-fixture', subject: '2027-02-01', recipient: telegram, status: 'sending',
      attempts: 1, text: 'Synthetic interrupted payload', createdAt: instant('2027-02-01T09:30') };
  });
  s.move('2027-02-01T09:31');
  const sent = [];
  const transport = { telegram: { ownerId: telegram.ownerId, async send(text) { sent.push(text); } } };
  const restarted = s.scheduler(transport);
  await restarted.recover();
  await restarted.tick();
  assert.deepEqual(sent, []);
  assert.match(await s.say('Inspect existing weekly schedule', inspect), /active[\s\S]*delivery could not be verified/);
  s.move('2027-02-08T09:30');
  await restarted.tick();
  assert.equal(sent.length, 1);
  await s.approve(await s.say('Pause the existing weekly schedule', workflow('pause')));
  const state = await s.store.read();
  assert.equal(state.settings.briefingSchedules.weekly.status, 'paused');
  assert.deepEqual(Object.values(state.deliveries).map(job => [job.status, Object.hasOwn(job, 'text')]),
    [['uncertain', false], ['sent', false]]);
});

test('an explicit provider retry that would leave the delivery window is recorded as a failure', async t => {
  const s = await fixture(t);
  await s.selectDestination();
  await s.approve(await s.say('Set the weekly briefing schedule', schedule));
  await s.store.change(state => addDeadline(state, '2027-02-04'));
  let attempt = 0;
  const transport = { telegram: { ownerId: telegram.ownerId, async send() {
    attempt++;
    throw new RejectedDelivery({ retrySeconds: 120 });
  } } };
  s.move('2027-02-01T13:29');
  await s.scheduler(transport).tick();
  s.move('2027-02-01T13:31');
  await s.scheduler(transport).tick();
  assert.equal(attempt, 1);
  assert.match(await s.say('Inspect weekly delivery', inspect), /provider rejected delivery, retry window closed · 1 attempt/);
  assert.equal((await s.store.read()).deliveries['briefing:weekly:2027-02-01'].status, 'failed');
});
