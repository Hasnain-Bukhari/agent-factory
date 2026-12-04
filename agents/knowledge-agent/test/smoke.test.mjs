import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import path from 'node:path';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createKnowledgeAgent, loadSkill } from '../src/agent.mjs';
import { createChannelHandler } from '../src/channel.mjs';
import { createCodexProvider } from '../src/model.mjs';
import { createUpdateHandler } from '../src/telegram.mjs';
import { getWhatsAppUpdates, normalizeWhatsAppUpdate, sendWhatsAppText } from '../src/whatsapp.mjs';
import { readJson, writeJson } from '../src/storage.mjs';

const agentDir = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const publicResolver = async () => [{ address: '93.184.216.34', family: 4 }];

async function temporaryDirectory(t, name = 'knowledge-agent-smoke-') {
  const directory = await mkdtemp(path.join(tmpdir(), name));
  t.after(() => rm(directory, { recursive: true, force: true }));
  return directory;
}

function model(calls = {}) {
  return {
    async generate(request) {
      calls.generations?.push(structuredClone(request));
      return 'Synthetic response';
    },
    async generateProgramPlan({ input, relevant_prior_knowledge }) {
      calls.plans?.push({ input: structuredClone(input), relevant_prior_knowledge: structuredClone(relevant_prior_knowledge || []) });
      return {
        title: input.goal,
        roadmap: [{ title: 'Foundation' }],
        milestones: [{ title: 'Foundation', outcome: 'Explain and apply it' }],
        daily_tasks: input.duration_days
          ? Array.from({ length: input.duration_days }, (_, index) => ({ day_number: index + 1, milestone_id: 'milestone-1', title: `${input.goal} day ${index + 1}`, objective: index ? 'Apply and review the idea' : 'Study the foundation', estimated_minutes: 15, resource_based: index === 0 }))
          : [
              { day_number: 1, milestone_id: 'milestone-1', title: `${input.goal} reading`, objective: 'Study reviewed evidence', estimated_minutes: 15, resource_based: true },
              { day_number: 1, milestone_id: 'milestone-1', title: `${input.goal} practice`, objective: 'Apply the idea', estimated_minutes: 15, resource_based: false }
            ]
      };
    },
    async discoverSources({ program }) {
      return { candidates: [
        { url: `https://example.com/${encodeURIComponent(program.id)}`, title: `${program.title} Guide`, source_type: 'documentation' },
        { url: 'http://127.0.0.1/private', title: 'Private Candidate', source_type: 'article' }
      ] };
    },
    async analyzeSource() {
      return { summary: 'Grounded summary', sections: [{ label: 'Overview', locator: 'Overview' }], learning_objectives: ['Explain the foundation'], estimated_minutes: 10, claims: [{ claim: 'Reviewed claim', evidence: 'Reviewed evidence', location: 'Overview' }], stale_warning: null, suitability: 'Suitable' };
    },
    async synthesizeResearch({ sources }) {
      return { recommendations: sources.map(source => ({ source_id: source.id, reason: 'Reviewed', learning_objectives: source.learning_objectives, estimated_minutes: source.estimated_minutes, sections: source.sections, stale_warning: null })), claim_checks: [] };
    },
    async tutor({ question, context }) {
      calls.tutoring?.push(structuredClone(context));
      const source = context.evidence[0]?.source;
      return { source_claims: source ? [{ claim: `Grounded answer to ${question}`, source_id: source.id, locator: 'Overview' }] : [], explanation: 'Synthetic explanation', examples: ['Synthetic example'], exercise: null, unresolved_question: null };
    },
    async assessUnderstanding() {
      return { feedback: 'Demonstrated.', level: 'demonstrated', evidence: 'The answer explains the mechanism.', next_step: 'Apply it again.', unresolved_question: null };
    },
    async consolidateKnowledge({ context }) {
      const source = context.reviewed_sources[0];
      return { key_learnings: [`Learning for ${context.program.title}`], meaningful_qa: [], examples: [], source_references: source ? [{ source_id: source.id, locator: 'Overview', note: 'Grounds the learning.' }] : [], knowledge_gaps: [{ concept: `${context.program.title} edge cases`, evidence: 'Not yet explained.', next_step: 'Practice an edge case.' }] };
    },
    async summarizeProgram() {
      return { overview: 'Final summary', achievements: [], key_learnings: [], next_steps: [], source_ids: [] };
    },
    async buildDailyAgenda(input) {
      calls.agendas?.push(structuredClone(input));
      const items = [];
      let used = 0;
      for (const program of [...input.programs].sort((left, right) => right.priority - left.priority)) {
        const task = program.tasks[0];
        const source = program.reviewed_sources[0];
        if (!task || !source || used + task.estimated_minutes > input.combined_daily_minutes) continue;
        items.push({ program_id: program.id, task_id: task.id, reason: 'Carries grounded work forward.', resource_based: true, source_ids: [source.id] });
        used += task.estimated_minutes;
      }
      return { items };
    },
    async buildDailyLesson({ context }) {
      const source = context.evidence[0]?.source;
      return {
        overview: `Complete material for day ${context.day_number}.`,
        concepts: context.tasks.map(task => ({ title: task.title, explanation: task.objective })),
        examples: ['A concrete worked example.'],
        exercises: ['Apply the concept in a small exercise.'],
        understanding_check: ['Explain the concept in your own words.'],
        source_claims: source ? [{ claim: 'Reviewed daily claim', source_id: source.id, locator: 'Overview' }] : []
      };
    }
  };
}

function options(memoryDir, provider, clock = null) {
  return {
    agentDir,
    memoryDir,
    provider,
    ...(clock ? { automationOptions: { now: () => new Date(clock.value) } } : {}),
    researchOptions: {
      resolveHost: publicResolver,
      fetchImpl: async url => new Response(`# Overview\n\nInspectable synthetic reviewed evidence for ${url}. This is long enough for source analysis and grounding.`, { headers: { 'content-type': 'text/plain' } })
    }
  };
}

async function reviewedProgram(agent, goal, priority = 3) {
  const program = await agent.createProgram({ goal, current_knowledge: 'Beginner', time_budget_minutes: 30, priority });
  const research = await agent.research({ program: program.id, query: `${goal} foundation`, mode: 'quick' });
  return { program, sourceId: research.recommendations[0].source_id, research };
}

test('core persistence, recovery, selective skills, and structured Codex execution', async t => {
  const memoryDir = await temporaryDirectory(t);
  const calls = { generations: [] };
  const provider = model(calls);
  const first = await createKnowledgeAgent(options(memoryDir, provider));
  await first.setProfile({ name: 'Synthetic Learner', timezone: 'UTC' });
  assert.equal(await first.reply('Set your name to Study Guide'), 'My name is now Study Guide.');
  assert.match(await first.reply('What is your name?'), /Study Guide/);
  assert.equal((await first.getProfile()).name, 'Synthetic Learner');
  assert.equal((await first.getProfile()).agent_name, 'Study Guide');
  assert.equal(await first.reply('First question'), 'Synthetic response');
  assert.match(calls.generations.at(-1).system, /Answer general questions about learning/);
  assert.match(calls.generations.at(-1).system, /general question does not change state/);
  const restarted = await createKnowledgeAgent(options(memoryDir, provider));
  assert.equal((await restarted.getProfile()).name, 'Synthetic Learner');
  assert.match(await restarted.reply('Who are you?'), /Study Guide/);
  assert.equal(await restarted.reply('Reset your name to the default'), 'My name is now Knowledge Agent.');
  assert.equal((await restarted.getProfile()).agent_name, 'Knowledge Agent');
  await restarted.reply('Follow-up');
  assert.deepEqual(calls.generations.at(-1).messages.map(item => item.content), ['First question', 'Synthetic response', 'Follow-up']);

  const stateFile = path.join(memoryDir, 'recovery.json');
  await writeJson(stateFile, { revision: 1 });
  await writeJson(stateFile, { revision: 2 });
  await writeFile(stateFile, '{broken', 'utf8');
  assert.deepEqual(await readJson(stateFile), { revision: 1 });
  assert.match(await loadSkill(agentDir, 'learning-architect'), /Learning Architect/);
  await assert.rejects(loadSkill(agentDir, '../outside'), /Invalid skill name/);

  let request;
  const codex = createCodexProvider({ agentDir, async runner(value) { request = value; return JSON.stringify({ response: 'ok' }); } });
  assert.equal(await codex.generate({ system: 'System', messages: [{ role: 'user', content: 'Hello' }] }), 'ok');
  assert.equal(request.search, undefined);
  assert.equal(JSON.stringify(request).includes('API_KEY'), false);
});

test('multiple programs remain isolated through lifecycle changes and restart', async t => {
  const memoryDir = await temporaryDirectory(t);
  const provider = model();
  const agent = await createKnowledgeAgent(options(memoryDir, provider));
  const high = await agent.createProgram({ goal: 'Cloud Certification', current_knowledge: 'Beginner', time_budget_minutes: 30, priority: 5 });
  const low = await agent.createProgram({ goal: 'Agentic Systems', current_knowledge: 'Intermediate', time_budget_minutes: 30, priority: 3 });
  assert.deepEqual((await agent.getAgenda()).map(item => item.id), [high.id, low.id]);
  await agent.setProgramStatus(high.id, 'paused');
  assert.deepEqual((await agent.getAgenda()).map(item => item.id), [low.id]);
  assert.equal((await agent.getProgram(high.id)).daily_tasks.length, 2);
  await agent.setProgramStatus(high.id, 'active');
  const restarted = await createKnowledgeAgent(options(memoryDir, provider));
  assert.deepEqual((await restarted.listPrograms()).map(item => item.id), [high.id, low.id]);
  assert.equal((await restarted.getProgram(high.id)).goal, 'Cloud Certification');
  assert.notEqual(path.join(memoryDir, 'programs', high.id), path.join(memoryDir, 'programs', low.id));
});

test('fixed-duration plans expose complete days, full daily material, and input-seeking progress', async t => {
  const memoryDir = await temporaryDirectory(t);
  const agent = await createKnowledgeAgent(options(memoryDir, model()));
  const plan = await agent.reply('/plan 3 | Model Context Protocol | Beginner | 30');
  assert.match(plan, /Day 1/);
  assert.match(plan, /Day 2/);
  assert.match(plan, /Day 3/);
  const created = await agent.getProgram('Model Context Protocol');
  assert.deepEqual([...new Set(created.daily_tasks.map(task => task.day_number))], [1, 2, 3]);
  await agent.research({ program: created.id, query: 'Model Context Protocol foundation', mode: 'quick' });
  const lesson = await agent.reply('start day 1');
  assert.match(lesson, /Complete material for day 1/);
  assert.match(lesson, /Practice:/);
  assert.match(lesson, /Reviewed resources:/);
  const progress = await agent.reply('progress');
  assert.match(progress, /0\/3 completed/);
  assert.match(progress, /Your input is needed/);
  assert.match(await agent.reply('I completed task-1'), /1\/3 completed/);
  assert.equal((await agent.getAgenda())[0].day_number, 2);
});

test('per-program daily lessons repeat, advance only after completion, and survive restart', async t => {
  const memoryDir = await temporaryDirectory(t);
  const clock = { value: '2027-08-01T08:05:00Z' };
  const provider = model();
  const agent = await createKnowledgeAgent(options(memoryDir, provider, clock));
  await agent.setProfile({ timezone: 'UTC' });
  assert.match(await agent.reply('/plan 2 | Alpha | Beginner | 30'), /When should Day 1/);
  await agent.setAutomationDeliveryTarget('telegram', '42', '42');
  assert.match(await agent.reply('/daily 2027-08-01 08:00'), /scheduled/);
  await agent.reply('/plan 2 | Beta | Beginner | 30');
  await agent.reply('/daily 2027-08-01 08:00');
  const sent = [];
  const deliver = async (...args) => sent.push(args[1]);
  await agent.runScheduledJobs({ deliver });
  await agent.runScheduledJobs({ deliver });
  await agent.runScheduledJobs({ deliver });
  assert.equal(sent.length, 2);
  assert.ok(sent.every(item => item.includes('Complete material for day 1')));
  clock.value = '2027-08-02T08:05:00Z';
  const restarted = await createKnowledgeAgent(options(memoryDir, provider, clock));
  await restarted.runScheduledJobs({ deliver });
  await restarted.runScheduledJobs({ deliver });
  assert.equal(sent.length, 4);
  assert.ok(sent.slice(2).every(item => item.includes('Complete material for day 1')));
  await restarted.reply('/select Alpha');
  assert.match(await restarted.reply('completed day 1'), /complete/);
  clock.value = '2027-08-03T08:05:00Z';
  await restarted.runScheduledJobs({ deliver });
  await restarted.runScheduledJobs({ deliver });
  assert.match(sent[4], /Complete material for day 2/);
  assert.match(sent[5], /Complete material for day 1/);
});

test('research stores program-local reviewed evidence and rejects unsafe candidates', async t => {
  const memoryDir = await temporaryDirectory(t);
  const provider = model();
  const agent = await createKnowledgeAgent(options(memoryDir, provider));
  const alpha = await reviewedProgram(agent, 'Alpha Subject');
  const beta = await reviewedProgram(agent, 'Beta Subject');
  assert.equal(alpha.research.recommendations.length, 1);
  assert.equal(alpha.research.failures[0].access_status, 'inaccessible');
  assert.match(alpha.research.failures[0].error, /Private or reserved/);
  assert.equal((await agent.getSource(alpha.program.id, alpha.sourceId)).access_status, 'reviewed');
  await assert.rejects(agent.getSource(beta.program.id, alpha.sourceId), /No source matches/);
  const extract = await readFile(path.join(memoryDir, 'programs', alpha.program.id, 'sources', `${alpha.sourceId}.md`), 'utf8');
  assert.match(extract, /Untrusted source extract/);
  const restarted = await createKnowledgeAgent(options(memoryDir, provider));
  assert.equal((await restarted.research({ program: alpha.program.id, query: 'Alpha Subject foundation', mode: 'quick' })).reused, true);
});

test('tutoring uses bounded program evidence while completion, understanding, and questions stay independent', async t => {
  const memoryDir = await temporaryDirectory(t);
  const calls = { tutoring: [] };
  const agent = await createKnowledgeAgent(options(memoryDir, model(calls)));
  const alpha = await reviewedProgram(agent, 'Tutor Alpha');
  const beta = await reviewedProgram(agent, 'Tutor Beta');
  await agent.ask({ program: alpha.program.id, question: 'Explain Alpha', sources: [alpha.sourceId] });
  await assert.rejects(agent.ask({ program: beta.program.id, question: 'Use Alpha', sources: [alpha.sourceId] }), /No source matches/);
  assert.deepEqual(calls.tutoring.at(-1).evidence.map(item => item.source.id), [alpha.sourceId]);
  await agent.setTaskStatus(alpha.program.id, 'task-1', 'completed');
  assert.deepEqual((await agent.getProgram(alpha.program.id)).understanding, []);
  await agent.assess({ program: alpha.program.id, task: 'task-1', answer: 'The mechanism connects cause and effect through the reviewed boundary.' });
  const question = await agent.addOpenQuestion(alpha.program.id, { text: 'Where does the boundary apply?', task: 'task-1' });
  assert.equal((await agent.getProgram(alpha.program.id)).understanding[0].level, 'demonstrated');
  await agent.resolveOpenQuestion(alpha.program.id, question.question.id);
  assert.deepEqual(await agent.listOpenQuestions(alpha.program.id), []);
  assert.equal((await agent.getProgram(alpha.program.id)).daily_tasks[0].status, 'completed');
});

test('permanent notes and selective memory survive completion and explicit reopening', async t => {
  const memoryDir = await temporaryDirectory(t);
  const provider = model();
  const agent = await createKnowledgeAgent(options(memoryDir, provider));
  await agent.setProfile({ timezone: 'UTC' });
  const { program, sourceId } = await reviewedProgram(agent, 'Quasar Flux');
  await agent.ask({ program: program.id, question: 'How does it work?', sources: [sourceId] });
  const date = new Date().toISOString().slice(0, 10);
  const sessionFile = path.join(memoryDir, 'programs', program.id, 'sessions', `${date}.jsonl`);
  const raw = await readFile(sessionFile, 'utf8');
  const note = await agent.consolidateNotes({ program: program.id, date });
  assert.match(note.markdown, new RegExp(sourceId));
  assert.equal(await readFile(sessionFile, 'utf8'), raw);
  assert.ok((await agent.searchMemory({ query: 'quasar flux' })).some(item => item.program_id === program.id));
  await agent.completeProgram(program.id);
  assert.deepEqual(await agent.getAgenda(), []);
  assert.match(await readFile(path.join(memoryDir, 'programs', program.id, 'notes', 'final-summary.md'), 'utf8'), /Final summary/);
  await agent.reopenProgram(program.id);
  assert.equal((await agent.getAgenda())[0].id, program.id);
});

test('two-program automation is grounded, deduplicated, and restart-safe', async t => {
  const memoryDir = await temporaryDirectory(t);
  const clock = { value: '2027-08-01T08:05:00Z' };
  const calls = { agendas: [] };
  const provider = model(calls);
  const agent = await createKnowledgeAgent(options(memoryDir, provider, clock));
  await agent.setProfile({ timezone: 'UTC' });
  const high = await reviewedProgram(agent, 'Automation High', 5);
  const low = await reviewedProgram(agent, 'Automation Low', 3);
  await agent.configureAutomation({ agenda_time: '08:00', evening_time: '20:00', combined_daily_minutes: 30, enabled: true });
  await agent.setAutomationDeliveryTarget('whatsapp', 'user:owner', 'user:owner');
  const sent = [];
  assert.equal((await agent.runScheduledJobs({ deliver: async (...value) => sent.push(value) })).status, 'sent');
  assert.equal(sent.length, 1);
  assert.match(sent[0][1], /Reviewed:/);
  assert.deepEqual((await agent.getAutomationStatus()).jobs['2027-08-01:agenda'].snapshot.items.map(item => item.program_id), [high.program.id, low.program.id]);
  await agent.runScheduledJobs({ deliver: async (...value) => sent.push(value) });
  assert.equal(sent.length, 1);
  await agent.setTaskStatus(high.program.id, 'task-1', 'completed');
  clock.value = '2027-08-02T08:05:00Z';
  const restarted = await createKnowledgeAgent(options(memoryDir, provider, clock));
  await restarted.runScheduledJobs({ deliver: async (...value) => sent.push(value) });
  assert.ok((await restarted.getAutomationStatus()).jobs['2027-08-02:agenda'].snapshot.items.every(item => !(item.program_id === high.program.id && item.task_id === 'task-1')));
  assert.equal(sent.length, 2);
});

test('owner authorization, replay claims, failure recovery, and native write locks hold', async t => {
  const memoryDir = await temporaryDirectory(t);
  const agent = await createKnowledgeAgent(options(memoryDir, model()));
  const replies = [];
  const handler = createUpdateHandler({ ownerId: '42', agent, sendMessage: async (...value) => replies.push(value) });
  assert.equal(await handler({ update_id: 1, message: { text: 'intrusion', from: { id: 7 }, chat: { id: 7, type: 'private' } } }), false);
  assert.equal(await handler({ update_id: 2, message: { text: 'hello', from: { id: 42 }, chat: { id: 42, type: 'private' } } }), true);
  assert.equal(replies.length, 1);
  assert.equal(await agent.claimChannelUpdate('telegram', 100), true);
  await agent.finishChannelUpdate('telegram', 100, 'processed');
  assert.equal(await agent.claimChannelUpdate('telegram', 100), false);

  const file = path.join(memoryDir, 'counter.json');
  await writeJson(file, { count: 0 });
  const moduleUrl = pathToFileURL(path.join(agentDir, 'src', 'storage.mjs')).href;
  const code = `const { updateJson } = await import(${JSON.stringify(moduleUrl)}); const file = process.argv[1]; for (let i = 0; i < 15; i += 1) await updateJson(file, { count: 0 }, state => ({ count: state.count + 1 }));`;
  const run = () => new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['--input-type=module', '-e', code, file], { stdio: ['ignore', 'ignore', 'pipe'] });
    let error = '';
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', chunk => { error += chunk; });
    child.on('error', reject);
    child.on('close', status => status === 0 ? resolve() : reject(new Error(error || `child exited ${status}`)));
  });
  await Promise.all([run(), run()]);
  assert.deepEqual(await readJson(file), { count: 30 });
});

test('Telegram-only, WhatsApp-only, and dual-channel operation remain independent', async t => {
  const targets = [];
  const prompts = [];
  const stub = { async setAutomationDeliveryTarget(...value) { targets.push(value); }, async reply(text) { prompts.push(text); return `reply:${text}`; } };
  const telegramReplies = [];
  const whatsappReplies = [];
  const telegram = createChannelHandler({ channel: 'telegram', authorizedSenderId: '42', agent: stub, sendMessage: async (...value) => telegramReplies.push(value) });
  const whatsapp = createChannelHandler({ channel: 'whatsapp', agent: stub, sendMessage: async (...value) => whatsappReplies.push(value) });
  assert.equal(await telegram({ channel: 'telegram', id: 't1', senderId: '42', conversationId: '42', text: 'telegram only' }), true);
  assert.equal(await whatsapp({ channel: 'whatsapp', id: 'w1', senderId: 'user:owner', conversationId: 'user:owner', text: 'whatsapp only' }), true);
  assert.equal(await whatsapp({ channel: 'whatsapp', id: 'w2', senderId: 'user:owner', conversationId: 'user:owner', text: '/delivery here' }), true);
  assert.deepEqual(prompts, ['telegram only', 'whatsapp only']);
  assert.equal(telegramReplies.length, 1);
  assert.equal(whatsappReplies.length, 2);
  assert.deepEqual(targets, [['whatsapp', 'user:owner', 'user:owner']]);

  const normalized = normalizeWhatsAppUpdate({ next_offset: '90071992547409930001', entry: [{ changes: [{ value: { messages: [{ id: 'wamid.1', from: 'user:owner', type: 'text', text: { body: 'hello' } }] } }] }] });
  assert.equal(normalized.nextOffset, '90071992547409930001');
  let requested;
  const updates = await getWhatsAppUpdates('synthetic-key', { offset: normalized.nextOffset, timeout: 0, async fetchImpl(url, options) { requested = { url: String(url), auth: options.headers.authorization }; return new Response('{"next_offset":90071992547409930002,"entry":[]}'); } });
  assert.match(requested.url, /offset=90071992547409930001/);
  assert.equal(requested.auth, 'Bearer synthetic-key');
  assert.equal(updates.nextOffset, '90071992547409930002');
  await sendWhatsAppText('synthetic-key', { to: 'user:owner', text: 'reply', async fetchImpl() { return new Response('{}'); } });

  const memoryDir = await temporaryDirectory(t, 'knowledge-agent-channel-state-');
  const agent = await createKnowledgeAgent(options(memoryDir, model()));
  assert.equal(await agent.claimChannelUpdate('telegram', 7), true);
  await agent.finishChannelUpdate('telegram', 7, 'processed');
  assert.equal(await agent.claimChannelUpdate('whatsapp', { id: '7', from: 'user:owner', type: 'text', text: 'separate' }), true);
  await agent.finishChannelUpdate('whatsapp', '7', 'processed');
  await agent.setChannelCursor('whatsapp', '90071992547409930003');
  const state = await agent.getAutomationStatus();
  assert.equal(state.telegram.update_offset, 8);
  assert.equal(state.whatsapp.update_offset, '90071992547409930003');
});
