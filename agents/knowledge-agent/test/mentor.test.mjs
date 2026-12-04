import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { createKnowledgeAgent } from '../src/agent.mjs';

const agentDir = fileURLToPath(new URL('../', import.meta.url));
const originalRequest = 'Prepare me for the Certified Kubernetes Application Developer certification in four months. I am an experienced senior software engineer familiar with Docker, microservices and cloud infrastructure. I can dedicate approximately 60 minutes per weekday and additional time on weekends. Prioritize practical learning.';
const reviewedUrl = 'https://docs.example.com/locking/try-lock';
const siteContent = '# Try-lock walkthrough\nTry-lock returns immediately when a lock is held. In this exercise, run two local worker functions and capture the successful and unsuccessful acquisition results. The code samples demonstrate how to release a successful lock and retry once.';
const categories = ['concept', 'application', 'scenario', 'troubleshooting', 'mistake'];

async function fixture(t, { offline = false, fallback = false } = {}) {
  const memoryDir = await mkdtemp(path.join(tmpdir(), 'knowledge-agent-mentor-test-'));
  t.after(() => rm(memoryDir, { recursive: true, force: true }));
  const now = () => new Date('2026-12-04T12:00:00Z');
  const observed = { queries: [], tutor: [], practices: [], planner: [], assessment: [] };
  const provider = {
    async generate() { return 'A general educational answer.'; },
    async intakeLearning({ message, pending }) {
      return pending ? { intent: 'details', current_knowledge: 'I can write functions.', time_budget_minutes: 40 } :
        /^prepare/i.test(message) ? { intent: 'create', goal: 'Learn lock contention', duration_days: 3 } : { intent: 'other' };
    },
    async discoverSources({ query }) {
      observed.queries.push(query);
      const video = { title: 'Fake title', url: 'https://video.example.com/watch/short', source_type: 'video' };
      const page = { title: 'Search result title', url: reviewedUrl, source_type: 'documentation' };
      return { candidates: fallback && query.includes('exact objective. Assign') ? [video] : [video, page] };
    },
    async analyzeSource() {
      return {
        summary: 'Try-lock fails immediately when a lock is held.', sections: [{ label: 'Try-lock walkthrough', locator: 'Try-lock walkthrough' }],
        learning_objectives: ['Check a return value'], estimated_minutes: 8, claims: [], suitability: 'A direct walkthrough',
        technical_details: ['Release only after successful acquisition'], misunderstandings: ['The failing call does not wait.']
      };
    },
    async synthesizeResearch({ sources }) {
      return { recommendations: sources.map(source => ({
        source_id: source.id, reason: 'Demonstrates both outcomes in the [walkthrough](https://unverified.example.com/page).', learning_objectives: ['Verify try-lock behavior'],
        estimated_minutes: 8, sections: source.sections
      })), claim_checks: [] };
    },
    async outlineLearning({ input, evidence, weeks }) {
      observed.planner.push({ evidence, weeks });
      const id = 'try-lock';
      return {
        title: 'Lock contention', version: 'Official locking guide', exam: null,
        source_ids: evidence.map(source => source.id),
        milestones: [{ title: 'Control contention', outcome: 'Handle contention without blocking.' }],
        competencies: [{ id, domain: 'Concurrency', title: 'Observe non-blocking acquisition' }],
        weeks: Array.from({ length: weeks }, () => ({ title: 'Try-lock', objective: 'Reproduce contention locally.', teaches: [id], assesses: [id] }))
      };
    },
    async planLearningWeek({ first, last }) {
      return { days: Array.from({ length: last - first + 1 }, (_, index) => ({
        day_number: first + index, title: 'Try-lock experiment ' + (first + index),
        objective: 'Show what a second worker observes when a lock is held.',
        practice: 'Run two local workers.', check: 'Show both return values.',
        kind: 'study', competencies: ['try-lock'], assesses: ['try-lock'], estimated_minutes: 40
      })) };
    },
    async mentorPractice({ context }) {
      observed.practices.push(context);
      return {
        practice: [context.remediation ? 'Contrast a bad context with the isolated local context.' : 'Run the exercise and capture two observations.'],
        expected: 'The observations explain the result.', discussion: 'Talk me through the observations.'
      };
    },
    async mentorQuiz({ context }) {
      observed.assessment.push(context);
      return { questions: categories.map((kind, index) => ({
        kind, competency: context.task.assesses[0], prompt: `Prompt ${index + 1} about ${kind}?`,
        rubric: ['Private grading criterion.'], practical: index === 1 || index === 3
      })) };
    },
    async mentorGrade({ answer }) {
      await new Promise(resolve => setImmediate(resolve));
      return answer.includes('correct') ?
        { points: 4, concept: 'Safe local context', feedback: 'The evidence supports the answer.', artifact_excerpt: answer.includes('kubectl config current-context') ? 'kubectl config current-context' : answer.includes('"ready": true') ? '"ready": true' : null } :
        { points: 1, concept: 'Local context selection', feedback: 'Check the local context explicitly.', artifact_excerpt: null };
    },
    async tutor({ context }) {
      observed.tutor.push(context);
      const source = context.evidence.at(-1)?.source;
      return {
        source_claims: source ? [{ source_id: source.id, locator: source.sections[0].locator, claim: 'An observation grounded in the reviewed material.' }] : [],
        explanation: 'Here is the distinction in the lab.', examples: [], exercise: null, unresolved_question: null
      };
    },
    async assessUnderstanding() { throw new Error('The mentor must use its interactive assessment.'); }
  };
  const open = () => createKnowledgeAgent({
    agentDir, memoryDir, provider, automationOptions: { now },
    researchOptions: {
      now, resolveHost: async () => [{ address: '93.184.216.34' }],
      fetchImpl: async () => {
        if (offline) throw new Error('Web research unavailable.');
        return new Response(`<main><h1>Try-lock walkthrough</h1><p>${siteContent}</p></main>`, { headers: { 'content-type': 'text/html' } });
      }
    }
  });
  return { open, memoryDir, observed };
}

test('CKAD intake, complete competency coverage, prepared lesson, isolated assessment restart and adaptation', async t => {
  const { open, memoryDir, observed } = await fixture(t, { offline: true });
  let agent = await open();
  const roadmap = await agent.reply(originalRequest);
  assert.match(roadmap, /D112/);
  const before = await agent.getProgram('ckad');
  assert.equal(before.learning.weeks.length, 16);
  assert.equal(before.milestones.length, 4);
  assert.equal(before.daily_tasks.length, 112);
  assert.equal(before.learning.curriculum.competencies.length, 24);
  assert.equal(before.daily_tasks.filter(task => task.kind === 'rest').length, 16);
  assert.equal(before.daily_tasks.filter(task => task.kind === 'review').length, 4);
  for (const competence of before.learning.curriculum.competencies) {
    assert.ok(before.daily_tasks.some(task => task.kind === 'study' && task.competencies.includes(competence.id)));
    assert.ok(before.daily_tasks.some(task => task.assesses.includes(competence.id)));
  }
  for (const task of before.daily_tasks.slice(0, 6)) assert.equal(before.learning.lessons[task.id].resource_status, 'verified');
  assert.equal(before.learning.lessons['task-8'], undefined);
  const note = await readFile(path.join(memoryDir, 'programs', 'ckad', 'notes', 'roadmap.md'), 'utf8');
  assert.match(note, /Week 1 · Local workflow[\s\S]+Day 112[\s\S]+Competency coverage/);

  const lesson = await agent.reply('What should I study today?');
  assert.match(lesson, /Week 1, Day 1 of 112[\s\S]+Step 1[\s\S]+Creating a Cluster[\s\S]+Step 2[\s\S]+Ready[\s\S]+Step 3[\s\S]+Step 4/);
  assert.match(lesson, /Tell me when you have completed the learning resource and practical exercise\. We will discuss the topic and start your assessment\.$/);
  assert.ok(lesson.length < 3100);
  assert.match(await agent.reply('I completed the learning resource and practical exercise'), /self-reported/);
  assert.match(await agent.reply('How does the API server work?'), /cluster-architecture/);
  assert.deepEqual(observed.tutor.at(-1).evidence.map(item => item.source.id), ['kind-start', 'cluster-architecture']);
  assert.match(await agent.reply('Start assessment'), /Question 1 of 5/);
  assert.doesNotMatch(await agent.reply('Resume assessment'), /Private grading criterion|Prompt 2/);
  await agent.reply('What is a different type of controller?');
  assert.equal((await agent.getProgram('ckad')).learning.current_assessment.answers.length, 0);
  assert.equal(observed.tutor.at(-1).current_assessment_prompt, 'Prompt 1 about concept?');

  const concurrent = await Promise.all([agent.reply('/answer I guessed.'), agent.reply('/answer I guessed.')]);
  assert.ok(concurrent.every(response => /Question 2 of 5/.test(response)));
  agent = await open();
  assert.match(await agent.reply('What should I study today?'), /Question 2 of 5/);

  await agent.reply('Prepare me for a locking course');
  assert.match(await agent.reply('I can write functions and have 40 minutes'), /Lock contention/);
  assert.equal((await agent.getProgram('lock-contention')).learning.current_assessment, null);
  assert.match(await agent.reply('Switch to CKAD'), /Switched/);
  for (let question = 2; question <= 5; question += 1) {
    const reply = await agent.reply('/answer I guessed.');
    assert.match(reply, question < 5 ? new RegExp(`Question ${question + 1} of 5`) : /25% · Needs revision/);
  }
  assert.match(await agent.reply('What should I study today?'), /Day 1 of 112[\s\S]+Revision[\s\S]+Contrast a bad context/);
  const failed = await agent.getProgram('ckad');
  assert.equal(failed.learning.attempts.length, 1);
  assert.equal(failed.learning.attempts[0].practice_evidence[0], 'self-reported or insufficient');
  assert.ok(failed.learning.revisions.some(item => item.due_day === 1 && !item.reviewed_at));
  assert.equal(failed.daily_tasks[0].learning_status, 'needs_revision');
  assert.match(await agent.reply('Start assessment'), /Question 1/);
  for (let question = 1; question <= 5; question += 1) {
    const answer = question === 2 ? 'My correct command is kubectl config current-context' : question === 4 ? 'My correct submitted artifact:\n```json\n{"ready": true}\n```' : 'A correct explanation';
    await agent.reply('/answer ' + answer);
  }
  const passed = await agent.getProgram('ckad');
  assert.equal(passed.daily_tasks[0].learning_status, 'mastered');
  assert.equal(passed.learning.attempts[1].score, 100);
  assert.match(passed.learning.attempts[1].practice_evidence[0], /execution unverified/);
  assert.ok(passed.learning.attempts[1].practice_evidence.includes('submitted JSON syntax checked locally'));
  assert.ok(passed.learning.revisions.some(item => item.due_day > 1 && !item.reviewed_at));
  assert.match(await agent.reply('progress'), /Day 2 of 112/);
  await agent.reply('Log 60 minutes');
  await agent.reply('I missed a day');
  assert.match(await agent.reply('progress'), /60 min[\s\S]+Day 2 of 112[\s\S]+Forecast/);
  assert.equal((await agent.getProgram('lock-contention')).learning.minutes_logged, 0);
  assert.equal((await agent.getProgram('lock-contention')).learning.attempts.length, 0);
});

test('generic intake plans from retrieved evidence and assigns only verified topic-specific reading', async t => {
  const { open, observed } = await fixture(t, { fallback: true });
  const agent = await open();
  const program = await agent.createProgram({ goal: 'Learn non-blocking locks', current_knowledge: 'Basic JavaScript', time_budget_minutes: 40, duration_days: 3 });
  assert.equal(observed.planner[0].weeks, 1);
  assert.ok(observed.planner[0].evidence.some(source => source.content.includes('returns immediately')));
  assert.equal(program.learning.curriculum.status, 'reviewed');
  const lesson = await agent.reply('What should I study today?');
  assert.match(lesson, /Try-lock walkthrough · documentation · free to read[\s\S]+docs\.example\.com\/locking\/try-lock/);
  assert.match(lesson, /transcript was unavailable/);
  assert.doesNotMatch(lesson, /video\.example\.com|Fake title|Search result title|unverified\.example\.com|address omitted/);
  assert.ok(observed.queries.some(query => query.includes('Show what a second worker observes')));
  assert.ok(observed.queries.some(query => query.includes('short official reference page')));
  const state = await agent.getProgram(program.id);
  const source = Object.values(state.learning.resources)[0];
  assert.deepEqual(source.notes.misunderstandings, ['The failing call does not wait.']);
  assert.match(await agent.reply('How does a failed acquisition behave?'), /Try-lock walkthrough/);
  const afterAsk = await agent.getProgram(program.id);
  assert.equal(afterAsk.daily_tasks[0].learning_status, 'studying');
  assert.equal(afterAsk.learning.current_assessment, null);
  assert.equal(afterAsk.learning.attempts.length, 0);
});

test('offline research leaves the curriculum and lesson provisional without inventing links', async t => {
  const { open } = await fixture(t, { offline: true });
  const agent = await open();
  const program = await agent.createProgram({ goal: 'Learn non-blocking locks', current_knowledge: 'Basic JavaScript', time_budget_minutes: 40, duration_days: 3 });
  assert.equal(program.learning.curriculum.status, 'provisional');
  const lesson = await agent.reply('What should I study today?');
  assert.match(lesson, /Resource verification pending/);
  assert.doesNotMatch(lesson, /https?:\/\//);
  assert.match(await agent.reply('Start assessment'), /pending verification/);
  assert.match(await agent.reply('Test my proficiency'), /Question 1 of 5/);
  assert.equal((await agent.getProgram(program.id)).learning.current_assessment.challenge, true);
});
