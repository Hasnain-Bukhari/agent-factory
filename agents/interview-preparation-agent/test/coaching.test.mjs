import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { createInterviewPreparationAgent } from '../src/agent.mjs';
import { createChannelBoundary } from '../src/channel.mjs';
import { inspectResourceCandidate } from '../src/resource-inspector.mjs';

const agentDir = path.dirname(fileURLToPath(new URL('../AGENT.md', import.meta.url)));
const transcriptKey = /coaching-mock_[0-9a-f-]{36}/;
const roadmapKey = /roadmap_[0-9a-f-]{36}/;
const processKey = /process_[0-9a-f-]{36}/;

function findings(data, score) {
  return {
    findings: ['accuracy', 'reasoning', 'communication'].map(dimension => ({
      dimension, score, turn: 1, quote: data.answers[0].answer,
      feedback: score === 2 ? 'The answer omitted a compensation invariant.' : 'The answer explained the decision.',
      next: 'Trace a duplicate event through the compensation state machine.'
    }))
  };
}

async function fixture(t, respond, inspection) {
  const dir = await mkdtemp(path.join(tmpdir(), 'interview-coaching-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  let current = new Date('2026-12-05T09:00:00.000Z');
  const requests = [];
  const provider = {
    async answerGeneralQuestion() { return 'Synthetic general answer'; },
    async coach(request) { requests.push(request); return respond?.(request); }
  };
  const open = () => createInterviewPreparationAgent({
    agentDir, memoryDir: dir, provider, chatOnly: true,
    coachingOptions: { time: () => current, inspect: inspection }
  });
  return {
    dir, requests, open, agent: await open(),
    move(value) { current = new Date(value); },
    memory: async () => JSON.parse(await readFile(path.join(dir, 'coaching.json'), 'utf8'))
  };
}

test('three-month onboarding produces a verified catalog Day 1 and every weekly milestone is reachable', async t => {
  const { agent, memory, dir } = await fixture(t);
  const offer = await agent.reply('Create a three-month senior backend interview preparation plan.');
  assert.match(offer, /90-day.*60 min\/day.*yes/s);
  assert.equal(Object.keys((await memory()).tracks).length, 0);
  const result = await agent.reply('yes');
  assert.match(result, /90 days.*60 min\/day/);
  assert.match(result, /Week 2.*Hash indexes/);
  assert.match(result, /Week 13/);
  assert.match(result, /rfc9110\.html#section-9\.2\.2/);
  assert.match(result, /Diagnostic|capacity|mock/i);
  assert.equal((await memory()).tracks.backend.status, 'active');
  assert.equal((await readdir(dir)).includes('mocks.json'), false);
  const day90 = await agent.reply('/plan day backend 90');
  assert.match(day90, /Day 90.*2027-03-04/);
  assert.match(day90, /Mock interview/);
  await assert.rejects(agent.reply('/plan day backend 91'), /outside/);
});

test('a plain-language DSA goal waits for a plain yes before it generates and activates a plan', async t => {
  const { agent, open, memory, requests } = await fixture(t);
  const request = 'I want to prepare senior software engineer position for coding or DSA, in one month.';
  const first = await agent.reply(request);
  assert.match(first, /30-day plan.*coding or DSA.*yes/s);
  assert.equal(requests.length, 0);
  assert.deepEqual((await memory()).tracks, {});
  assert.match(await agent.reply('no'), /cancelled/);
  assert.match(await agent.reply('yes'), /nothing awaiting/i);
  assert.deepEqual((await memory()).tracks, {});
  await agent.reply(request);
  const reopened = await open();
  const started = await reopened.reply('Yes.');
  assert.match(started, /Plan started.*Day 1/s);
  const saved = await memory();
  assert.equal(saved.tracks.dsa.status, 'active');
  assert.ok(saved.tracks.dsa.plan.units.includes('live-coding'));
  assert.ok(saved.tracks.dsa.plan.units.includes('heaps'));
  await reopened.reply('yes');
  assert.equal((await memory()).tracks.dsa.plan.id, saved.tracks.dsa.plan.id);
});

test('daily completion offers a mock and records done only after the ordinary answer', async t => {
  const { agent, memory, open } = await fixture(t, ({ data }) => data.answers ? findings(data, 2) : null);
  await agent.reply('/track activate dsa');
  assert.match(await agent.reply('What should I prepare today?'), /Hash indexes and bounded windows/);
  const first = await agent.reply('I have done');
  assert.match(first, /Ready for a short mock.*Hash indexes.*yes/);
  assert.match(await agent.reply('no'), /still open/);
  assert.deepEqual((await memory()).progress, {});
  await agent.reply('I’ve done today’s task');
  const started = await agent.reply('yes');
  assert.match(started, /Reply with your answer/);
  assert.deepEqual((await memory()).progress, {});
  const reopened = await open();
  assert.match(await reopened.reply('End the mock'), /before an answer/);
  assert.deepEqual((await memory()).progress, {});
  await reopened.reply('I’m done with today’s task');
  await reopened.reply('yes');
  const answer = 'I completed a dry run and would evict only keys older than the last ten minutes.';
  const feedback = await reopened.reply(answer);
  assert.match(feedback, /Feedback.*Marked \*\*Hash indexes and bounded windows\*\* done/s);
  const saved = await memory();
  assert.equal(saved.progress['hash-indexes'].study, 1);
  assert.equal(saved.progress['hash-indexes'].observations.length, 1);
  assert.equal(saved.activeMock, null);
  assert.match(await reopened.reply('I have done'), /Heaps and streaming top K/);
});

test('review mocks use the requested rolling period and attribute evidence to the answered topic', async t => {
  const { agent, move, memory } = await fixture(t, ({ data }) => {
    if (!data.answers) return null;
    const evaluation = findings(data, 2);
    evaluation.findings[1].turn = 2;
    evaluation.findings[1].quote = data.answers[1].answer;
    return evaluation;
  });
  move('2026-11-12T09:00:00Z');
  await agent.reply('/done kubernetes-scheduling');
  move('2026-11-24T09:00:00Z');
  await agent.reply('/done database-isolation');
  move('2026-12-03T09:00:00Z');
  await agent.reply('/done hash-indexes');
  move('2026-12-05T09:00:00Z');

  const week = await agent.reply('Review previous week');
  assert.match(week, /2026-11-29 through 2026-12-05.*Hash indexes.*Question 1 of 1/s);
  await agent.reply('End the mock');
  const month = await agent.reply('Review one month');
  assert.match(month, /2026-11-06 through 2026-12-05.*Question 1 of 3/s);
  await agent.reply('End the mock');
  const twoWeeks = await agent.reply('Review last 2 weeks');
  assert.match(twoWeeks, /2026-11-22 through 2026-12-05.*Hash indexes.*Question 1 of 2/s);
  const followUp = await agent.reply('I would evict old timestamps from the event window.');
  assert.match(followUp, /Transaction isolation.*Question 2 of 2/);
  const feedback = await agent.reply('The database needs to serialize both writes against the reservation invariant.');
  assert.match(feedback, /reasoning.*Transaction isolation.*Answer 2/);
  const saved = await memory();
  assert.equal(saved.progress['database-isolation'].observations.length, 1);
  assert.equal(saved.progress['hash-indexes'].observations.length, 1);
  assert.equal(saved.progress['kubernetes-scheduling'].observations.length, 0);
  assert.deepEqual(saved.sessions.at(-1).reviewKeys, ['hash-indexes', 'database-isolation']);
});

test('today combines independent tracks, uses the selected budget and weights demonstrated gaps', async t => {
  const { agent, memory, move } = await fixture(t, ({ data }) => data.answers ? findings(data, 2) : null);
  for (const track of ['design', 'cloud', 'dsa', 'distributed']) await agent.reply(`/track activate ${track}`);
  const first = await agent.reply('What should I prepare today?');
  assert.match(first, /Cloud engineering/);
  assert.match(first, /System design and architecture|Data structures and algorithms/);
  await agent.reply('/track pause design');
  await agent.reply('/track prioritize distributed 5');
  const before = await agent.reply('/today 15');
  assert.match(before, /Distributed transactions/);
  assert.doesNotMatch(before, /Distributed caching/);
  for (const answer of ['I would roll back the entire database.', 'I would try to revert each write by hand.']) {
    await agent.reply('/mock quick distributed-transactions');
    await agent.reply(`/answer ${answer}`);
  }
  await agent.reply('/done distributed-transactions | I need to trace uncertain outcomes.');
  move('2026-12-06T09:00:00Z');
  const next = await agent.reply('/today 20');
  assert.match(next, /20 min available/);
  assert.match(next, /Reattempt/);
  assert.match(next, /compensation state machine/);
  assert.equal((await memory()).progress['distributed-transactions'].weaknesses.accuracy.count, 2);
  const review = await agent.reply('/review');
  assert.match(review, /1 study \/ 2 observed/);
});

test('three companies consolidate overlapping work and retain distinct requirements, dates and readiness', async t => {
  const { agent, memory } = await fixture(t);
  const first = await agent.reply('/company add Alpine | 2026-12-12 | Senior Backend | System design, backend APIs');
  const second = await agent.reply('/company add Boreal | 2026-12-15 | Senior Distributed Engineer | System design, distributed transactions, AWS');
  const third = await agent.reply('/company add Cedar | 2026-12-20 | Platform Engineer | Kubernetes scheduling, AWS');
  assert.match(first, /2026-12-12/);
  assert.match(first, /Owner-provided/);
  assert.match(first, /Not assessed/);
  const firstId = first.match(processKey)[0];
  const secondId = second.match(processKey)[0];
  const thirdId = third.match(processKey)[0];
  const personal = await agent.reply('/plan 2 weeks | design');
  await agent.reply(`/accept ${personal.match(roadmapKey)[0]}`);
  const preview = await agent.reply(`/plan 14 days | ${firstId}`);
  assert.match(preview, /7 days/);
  await agent.reply(`/accept ${preview.match(roadmapKey)[0]}`);
  assert.match(await agent.reply('/plan show design'), /14 days/);
  const unified = await agent.reply('/today 90');
  assert.match(unified, /shared by Alpine, Boreal/);
  assert.equal((unified.match(/\*\*Distributed caching/g) || []).length, 1);
  await agent.reply('/done distributed-caching');
  assert.match(await agent.reply(`/company view ${firstId}`), /Not assessed · 1 study/);
  assert.match(await agent.reply(`/company view ${secondId}`), /Not assessed · 1 study/);
  assert.doesNotMatch(await agent.reply(`/company view ${thirdId}`), /1 study/);
  await agent.reply(`/company date ${thirdId} | 2026-12-06`);
  await agent.reply(`/company stage ${thirdId} | Recruiter reported a Kubernetes troubleshooting round.`);
  await agent.reply(`/company intake ${thirdId} | Discovery notes: rollout rollback and least privilege.`);
  await agent.reply('/coach-profile minutes 45');
  const adapted = await agent.reply('/today');
  assert.match(adapted, /45 min available.*Cedar rehearsal/s);
  assert.match(adapted, /Kubernetes troubleshooting/);
  assert.match(await agent.reply(`/company view ${thirdId}`), /Deployment safety and rollback/);
  assert.equal((await memory()).companies.find(item => item.id === thirdId).changes[0].previous, '2026-12-20');
});

test('restart retains profile, paused state, raw answers and inactive evidence while identifying stale materials', async t => {
  const { agent, open, move, memory, dir } = await fixture(t, ({ data }) => data.answers ? findings(data, 2) : null);
  await agent.reply('/coach-profile markets Japan, Netherlands, New Zealand');
  await agent.reply('/coach-profile skills C#, TypeScript, AWS');
  await agent.reply('/track activate platform');
  await agent.reply('/track pause platform');
  await agent.reply('/track activate distributed');
  const mock = await agent.reply('/mock quick distributed-transactions');
  await agent.reply('/answer I would retry a payment even after getting a successful response.');
  const resumed = await open();
  assert.match(await resumed.reply('/coach-profile'), /Japan, Netherlands, New Zealand/);
  assert.match(await resumed.reply('/tracks'), /platform · Platform engineering and DevOps · paused/);
  assert.match(await resumed.reply('/review'), /gap.*accuracy/i);
  const id = mock.match(transcriptKey)[0];
  assert.match(await readFile(path.join(dir, 'coaching-sessions', `${id}.json`), 'utf8'), /retry a payment/);
  assert.equal((await memory()).sessions[0].turnCount, 1);
  assert.equal((await memory()).sessions[0].turns, undefined);
  assert.match(await resumed.reply(`/feedback ${id}`), /retry a payment/);
  move('2027-06-05T09:00:00Z');
  const today = await resumed.reply('/today');
  assert.match(today, /Last logged preparation was 2026-12-05/);
  assert.match(today, /last reviewed|recheck/i);
  assert.match(await resumed.reply('/review'), /Not assessed recently/);
});

test('strict mock persists one question at a time and validates citations before exposing assessment', async t => {
  const { agent, open, memory, requests } = await fixture(t, ({ data }) => {
    if (data.answers) return findings(data, 3);
    if (data.recentAnswers) {
      return { question: data.recentAnswers.at(-1).answer.includes('40 MB')
        ? 'What would change your cache invalidation plan after a regional outage?'
        : 'How would you prove the rollout preserves the availability target in worst-case conditions?' };
    }
    return null;
  });
  const start = await agent.reply('/mock strict distributed-caching');
  assert.equal((start.match(/\?/g) || []).length, 1);
  const first = await agent.reply('/answer I estimate an initial network load of 40 MB per second.');
  assert.match(first, /regional outage/);
  assert.equal((first.match(/\?/g) || []).length, 1);
  assert.doesNotMatch(first, /score|correct|rubric/i);
  const restarted = await open();
  assert.match(await restarted.reply('/mock'), /regional outage/);
  await restarted.reply('/answer Regional failover retains a single sequenced writer for prices.');
  await restarted.reply('/answer Use a shadow rollout and abort when lag exceeds four seconds.');
  const final = await restarted.reply('/answer Restrict stale reads and shed load before origin saturation.');
  assert.match(final, /Feedback.*Distributed caching/s);
  assert.match(final, /4\/4 answers.*Interview ready/);
  assert.match(final, /Answer 1.*40 MB/);
  assert.ok(requests.every(request => !Object.hasOwn(request.data, 'state')));
  assert.equal((await memory()).activeMock, null);
});

test('research checks exact public heading text and degrades honestly when search or transport is unavailable', async t => {
  let online = true;
  const fixtureHtml = '<html><title>Kubernetes Scheduler</title><main><h2 id=kube-scheduler-implementation>Node selection in kube-scheduler</h2><p>Filtering decides which nodes are feasible. Scoring ranks feasible nodes.</p></main></html>';
  const inspect = (url, options) => inspectResourceCandidate(url, {
    ...options,
    resolver: async () => ['93.184.216.34'],
    transport: async () => {
      if (!online) throw new Error('Synthetic connection failure');
      return { status: 200, headers: { 'content-type': 'text/html' }, body: Buffer.from(fixtureHtml) };
    }
  });
  const { agent, requests } = await fixture(t, ({ data }) => data.excerpt
    ? { answer: 'Filtering checks eligibility, then scoring ranks the remaining nodes.', quote: 'Scoring ranks feasible nodes.' }
    : null, inspect);
  const response = await agent.reply('Give me learning materials for Kubernetes scheduling.');
  assert.match(response, /#kube-scheduler-implementation/);
  assert.match(response, /Filtering decides which nodes are feasible/);
  assert.match(await agent.reply('/reading kubernetes-scheduling | What does scoring do?'), /ranks the remaining nodes/);
  assert.deepEqual(Object.keys(requests[0].data), ['publicQuery']);
  assert.match(await agent.reply('/source https://kubernetes.io/docs/concepts/scheduling-eviction/kube-scheduler/#missing'), /No section could be verified/);
  online = false;
  const unavailable = await agent.reply('/research Kubernetes scheduling');
  assert.match(unavailable, /No section could be verified/);
  assert.doesNotMatch(unavailable, /https:\/\//);
  assert.match(await agent.reply('/learn kubernetes-scheduling'), /last check could not verify/);
});

test('custom roadmap uses the suggested track, verifies Day 1 reading and accepts only the reviewed preview', async t => {
  const unit = {
    title: 'Distinguish mutex and block profiles',
    objective: 'Find the contested resource.',
    exercise: 'Compare two sample Go profiles of a service with elevated p99.',
    checkpoint: 'Report one hypothesis, a graph and a reproduction condition.',
    question: 'Why would you compare a second profile?',
    reading: 'Go pprof mutex profiles'
  };
  const output = {
    track: 'platform',
    units: [unit, { ...unit, title: 'Quantify queue delays' }, { ...unit, title: 'Plan a safe rollout' }]
  };
  const inspect = (url, options) => inspectResourceCandidate(url, {
    ...options,
    resolver: async () => ['93.184.216.34'],
    transport: async () => ({
      status: 200, headers: { 'content-type': 'text/html' },
      body: Buffer.from('<html><title>Go pprof</title><main><h2 id=mutex>Go pprof mutex profiles</h2><p>Go pprof provides samples of mutex contention.</p></main></html>')
    })
  });
  const { agent } = await fixture(t, ({ data }) => data.goal ? output :
    { candidates: [{ url: 'https://example.com/go-pprof#mutex', section: 'Go pprof mutex profiles' }] }, inspect);
  const draft = await agent.reply('/plan research 5 days | Go pprof mutex profiles');
  assert.match(draft, /example\.com\/go-pprof#mutex/);
  assert.match(draft, /Report one hypothesis/);
  const id = draft.match(roadmapKey)[0];
  await agent.reply('/coach-profile minutes 45');
  await assert.rejects(agent.reply(`/accept ${id}`), /expired|changed/);
  const retried = await agent.reply('/plan research 5 days | Go pprof mutex profiles');
  const accepted = retried.match(roadmapKey)[0];
  assert.match(await agent.reply(`/accept ${accepted}`), /Platform engineering and DevOps/);
  assert.match(await agent.reply(`/done ${accepted}-1`), /Study recorded.*Not assessed/s);
});

test('racing turns commit just one answer, and spoofed or unavailable evaluation leaves readiness unassessed', async t => {
  let asks = 0;
  let unblock;
  const barrier = new Promise(resolve => { unblock = resolve; });
  const { agent, open, memory } = await fixture(t, async ({ data }) => {
    if (data.recentAnswers) {
      asks += 1;
      if (asks === 2) unblock();
      await barrier;
      return { question: 'How would the alert threshold change if traffic doubles?' };
    }
    if (data.answers) {
      const result = findings(data, 4);
      result.findings[0].quote = 'invented evidence not in the answer';
      return result;
    }
    return null;
  });
  const second = await open();
  await agent.reply('/mock strict design');
  const results = await Promise.allSettled([
    agent.reply('/answer First concurrent reply.'),
    second.reply('/answer Second concurrent reply.')
  ]);
  assert.equal(results.filter(item => item.status === 'fulfilled').length, 1);
  assert.equal((await memory()).activeMock.turns.length, 1);
  assert.match(await agent.reply('/finish'), /could not be validated/);
  assert.match(await agent.reply('/review'), /Not assessed/);
});

test('private channel adapters share coaching state and deduplicate an explicitly keyed hint', async t => {
  const { agent, dir, memory } = await fixture(t, ({ data }) => data.question
    ? { hint: 'Identify which dependency sets the freshness limit.' } : null);
  const replies = [];
  const run = channel => createChannelBoundary({
    channel, ownerId: 'synthetic-owner', memoryDir: dir, agent, sendReply: value => { replies.push(value); }
  });
  const envelope = (channel, messageId, text, senderId = 'synthetic-owner') => ({
    channel, messageId, text, senderId, conversationId: 'synthetic-owner', conversationType: 'private'
  });
  const telegram = run('telegram');
  const whatsapp = run('whatsapp');
  assert.equal((await telegram(envelope('telegram', '0', '/mock strict design', 'other-person'))).accepted, false);
  assert.equal((await telegram(envelope('telegram', '1', '/mock strict design'))).status, 'processed');
  assert.equal((await whatsapp(envelope('whatsapp', '2', '[request:hint-fixture] /hint'))).status, 'processed');
  assert.equal((await telegram(envelope('telegram', '3', '[request:hint-fixture] /hint'))).accepted, false);
  assert.equal((await memory()).activeMock.hints, 1);
  assert.equal(replies.length, 2);
  assert.equal(replies[1].channel, 'whatsapp');
  assert.match(replies[1].text, /freshness limit/);
});

test('a plain confirmation can activate a plan only from the chat that offered it', async t => {
  const { agent, dir, memory } = await fixture(t);
  const replies = [];
  const route = channel => createChannelBoundary({
    channel, ownerId: 'synthetic-owner', memoryDir: dir, agent, sendReply: value => { replies.push(value); }
  });
  const telegram = route('telegram');
  const whatsapp = route('whatsapp');
  const envelope = (channel, messageId, text) => ({
    channel, messageId, text, senderId: 'synthetic-owner', conversationId: 'synthetic-owner', conversationType: 'private'
  });
  await telegram(envelope('telegram', '1', 'I want to prepare for senior coding and DSA in one month.'));
  await whatsapp(envelope('whatsapp', '1', 'yes'));
  assert.match(replies.at(-1).text, /nothing awaiting/i);
  assert.deepEqual((await memory()).tracks, {});
  await telegram(envelope('telegram', '2', 'yes'));
  assert.match(replies.at(-1).text, /Plan started/);
  assert.equal((await memory()).tracks.dsa.status, 'active');
});
