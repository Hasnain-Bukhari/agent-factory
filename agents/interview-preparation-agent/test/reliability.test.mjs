import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createCampaign, initializeCampaignRegistry, transitionCampaign } from '../src/campaigns.mjs';
import { addCompetencyEvidence, createCompetency, initializeCompetencyProfile } from '../src/competencies.mjs';
import { initializePlanRegistry, previewPreparationPlan, savePreparationPlan } from '../src/plans.mjs';
import { createExercise, initializePracticeRegistry, readPracticeRegistry, startDiagnostic } from '../src/practice.mjs';
import {
  previewInactivityReassessment, previewKnowledgeRefresh, reviewCampaignReliability
} from '../src/reliability.mjs';
import {
  configureReliabilitySchedule, initializeReliabilityScheduler, readReliabilityScheduler,
  recoverInterruptedReliabilityOccurrence, retryReliabilityOccurrence, runReliabilitySchedules
} from '../src/reliability-scheduler.mjs';
import { addRequirement, initializeRequirementRegistry } from '../src/requirements.mjs';
import {
  approveInspectedResource, initializeResourceInspectionRegistry, initializeResourceRegistry,
  inspectAndRecordResourceCandidate
} from '../src/resources.mjs';

const resolver = async () => [{ address: '93.184.216.34', family: 4 }];
const transport = async () => ({
  status: 200,
  headers: { 'content-type': 'text/html' },
  body: Buffer.from('<title>Synthetic Reliability Guide</title><h1 id="freshness">Freshness</h1>')
});

async function fixture(t) {
  const memoryDir = await mkdtemp(path.join(os.tmpdir(), 'interview-preparation-reliability-'));
  t.after(() => rm(memoryDir, { recursive: true, force: true }));
  const competencyFile = await initializeCompetencyProfile(memoryDir);
  const competencies = [
    await createCompetency(competencyFile, { module: 'backend-engineering', name: 'Synthetic API reliability', aliases: [] }, { at: '2026-10-01T00:00:00.000Z' }),
    await createCompetency(competencyFile, { module: 'system-design', name: 'Synthetic service design', aliases: [] }, { at: '2026-10-01T00:01:00.000Z' })
  ];
  const requirementFile = await initializeRequirementRegistry(memoryDir, competencyFile);
  const requirements = [];
  for (const [index, competency] of competencies.entries()) {
    requirements.push(await addRequirement(requirementFile, competencyFile, {
      original_text: `Demonstrate ${competency.name}.`,
      normalization: { key: `reliability-${index}`, method: 'owner_supplied', rationale: 'Synthetic reliability fixture.' },
      scope: { company: null, role: 'Senior Engineer', level: 'Senior', stage: 'Technical interview' },
      source: { kind: 'owner', title: 'Synthetic old requirement', publisher: 'Synthetic owner', locator: null, retrieved_at: '2026-10-01T00:00:00.000Z' },
      confidence: 'medium', freshness: { observed_at: '2026-10-01T00:00:00.000Z', expires_at: '2026-11-01T00:00:00.000Z' },
      competency_ids: [competency.id], uncertainty: 'The source is intentionally old.'
    }, { at: `2026-10-01T00:0${index + 2}:00.000Z` }));
  }
  await addCompetencyEvidence(competencyFile, {
    competency_id: competencies[0].id, evidence_type: 'self_assessment', statement: 'Synthetic old self-assessment.',
    source: { kind: 'owner', label: 'Synthetic owner statement', reference_id: null }, confidence: 'low',
    uncertainty: 'Not observed performance.', observed_at: '2026-10-01T00:00:00.000Z', expires_at: '2026-11-01T00:00:00.000Z'
  }, { at: '2026-10-01T00:10:00.000Z' });
  const campaignFile = await initializeCampaignRegistry(memoryDir, competencyFile, requirementFile);
  const campaign = await createCampaign(campaignFile, competencyFile, requirementFile, {
    name: 'Synthetic old campaign', type: 'general', companies: [], role: 'Senior Engineer', level: 'Senior',
    requirement_ids: requirements.map(item => item.id), competency_ids: competencies.map(item => item.id)
  }, { at: '2026-10-01T01:00:00.000Z' });
  await transitionCampaign(campaignFile, competencyFile, requirementFile, campaign.id, 'active', { at: '2026-10-01T01:05:00.000Z' });
  const planFile = await initializePlanRegistry(memoryDir);
  const plan = await previewPreparationPlan(campaignFile, competencyFile, requirementFile, {
    title: 'Synthetic reliability plan', campaign_ids: [campaign.id], window_start: '2026-10-02T08:00:00.000Z',
    window_end: '2026-10-04T12:00:00.000Z', available_minutes: 120,
    interview_deadlines: [{ campaign_id: campaign.id, deadline: '2026-10-04T10:00:00.000Z', authority: 'owner_confirmed', source_note: 'Synthetic deadline.' }],
    learning_preferences: [], assumptions: [], unresolved_risks: [],
    tasks: competencies.map((competency, index) => ({
      key: `reliability-task-${index}`, title: `Practice ${competency.name}`, purpose: 'Create synthetic observed evidence.',
      module: competency.module, scope: 'shared', company: null, campaign_ids: [campaign.id],
      requirement_ids: [requirements[index].id], competency_ids: [competency.id], priority: 'high',
      start_at: `2026-10-02T${String(8 + index * 2).padStart(2, '0')}:00:00.000Z`,
      due_at: `2026-10-02T${String(9 + index * 2).padStart(2, '0')}:00:00.000Z`,
      estimated_minutes: 30, expected_evidence: 'practice_result', completion_criteria: ['Complete one synthetic response.'],
      prerequisite_keys: [], deferred_risk: null
    }))
  }, { at: '2026-10-01T01:10:00.000Z' });
  await savePreparationPlan(planFile, campaignFile, competencyFile, requirementFile, plan, { confirmed: true, at: '2026-10-01T01:15:00.000Z' });
  const practiceFile = await initializePracticeRegistry(memoryDir);
  const exercises = [];
  for (const [index, competency] of competencies.entries()) {
    exercises.push((await createExercise(practiceFile, campaignFile, competencyFile, requirementFile, {
      idempotency_key: `reliability-exercise-${index}`, title: `Reassess ${competency.name}`, module: competency.module,
      format: competency.module === 'system-design' ? 'design' : 'technical_discussion', difficulty: 'intermediate',
      prompt: `Provide a synthetic response for ${competency.name}.`, constraints: ['Use synthetic examples only.'],
      expected_minutes: 20, campaign_ids: [campaign.id], requirement_ids: [requirements[index].id],
      competency_ids: [competency.id], source: { kind: 'synthetic_fixture', label: 'Reliability synthetic fixture' }
    }, { at: `2026-10-01T01:${20 + index}:00.000Z` })).exercise);
  }
  const resourceFile = await initializeResourceRegistry(memoryDir);
  const inspectionFile = await initializeResourceInspectionRegistry(memoryDir);
  const inspection = await inspectAndRecordResourceCandidate(inspectionFile, 'https://docs.example.test/reliability', {
    confirmed: true, at: '2026-10-01T02:00:00.000Z', resolver, transport
  });
  const resource = (await approveInspectedResource(
    resourceFile, inspectionFile, campaignFile, competencyFile, requirementFile, planFile,
    {
      inspection, resource_type: 'documentation', authority: 'primary', publisher: 'Synthetic Docs',
      relevance: {
        summary: 'Supports the synthetic reliability task.', modules: [competencies[0].module], campaign_ids: [campaign.id],
        requirement_ids: [requirements[0].id], competency_ids: [competencies[0].id], plan_id: plan.plan_id,
        task_ids: [plan.tasks[0].id]
      },
      estimated_effort_minutes: 20, freshness_policy: { policy: 'time_sensitive', refresh_interval_days: 30 }
    }, { confirmed: true, at: '2026-10-01T02:05:00.000Z' }
  )).resource;
  return { memoryDir, competencyFile, requirementFile, campaignFile, campaign, competencies, requirements, practiceFile, exercises, resourceFile, resource };
}

test('reports stale evidence and prolonged inactivity without deleting or downgrading state', async t => {
  const state = await fixture(t);
  const before = {
    competencies: await readFile(state.competencyFile, 'utf8'),
    requirements: await readFile(state.requirementFile, 'utf8'),
    resources: await readFile(state.resourceFile, 'utf8'),
    practice: await readFile(state.practiceFile, 'utf8')
  };
  const review = await reviewCampaignReliability(
    state.campaignFile, state.competencyFile, state.requirementFile, state.resourceFile, state.practiceFile,
    { campaignId: state.campaign.id, inactivityDays: 30, at: '2027-02-15T00:00:00.000Z' }
  );
  assert.equal(review.competencies.every(item => item.prolonged_inactivity), true);
  assert.equal(review.competencies[0].stale_evidence_ids.length, 1);
  assert.deepEqual(review.stale_requirement_ids, state.requirements.map(item => item.id));
  assert.deepEqual(review.refresh_due_resource_ids, [state.resource.id]);
  assert.equal(await readFile(state.competencyFile, 'utf8'), before.competencies);
  assert.equal(await readFile(state.requirementFile, 'utf8'), before.requirements);
  assert.equal(await readFile(state.resourceFile, 'utf8'), before.resources);
  assert.equal(await readFile(state.practiceFile, 'utf8'), before.practice);
});

test('builds a bounded reassessment and leaves starting it behind the existing confirmation boundary', async t => {
  const state = await fixture(t);
  const before = await readFile(state.practiceFile, 'utf8');
  const proposal = await previewInactivityReassessment(
    state.campaignFile, state.competencyFile, state.requirementFile, state.resourceFile, state.practiceFile,
    {
      campaign_id: state.campaign.id, inactivity_days: 30, max_competencies: 1, available_minutes: 20,
      title: 'Synthetic inactivity reassessment', instructions: ['Submit raw responses without self-scoring.']
    }, { at: '2027-02-15T00:00:00.000Z' }
  );
  assert.equal(proposal.selected_competencies.length, 1);
  assert.equal(proposal.omitted_competencies.length, 1);
  assert.equal(proposal.diagnostic_proposal.purpose, 'reassessment');
  assert.equal(proposal.diagnostic_proposal.exercise_ids.length, 1);
  assert.equal(await readFile(state.practiceFile, 'utf8'), before);
  await assert.rejects(startDiagnostic(
    state.practiceFile, state.campaignFile, state.competencyFile, state.requirementFile,
    proposal.diagnostic_proposal
  ), /explicit owner confirmation/);
  assert.equal((await readPracticeRegistry(state.practiceFile)).sessions.length, 0);
});

test('previews optional knowledge refresh without network access or automatic actions', async t => {
  const state = await fixture(t);
  const before = await readFile(state.resourceFile, 'utf8');
  const proposal = await previewKnowledgeRefresh(
    state.campaignFile, state.competencyFile, state.requirementFile, state.resourceFile,
    { campaign_id: state.campaign.id, max_requirements: 1, max_resources: 1, include_manual_resources: false },
    { at: '2027-02-15T00:00:00.000Z' }
  );
  assert.equal(proposal.requirement_targets.length, 1);
  assert.deepEqual(proposal.resource_targets.map(item => item.resource_id), [state.resource.id]);
  assert.deepEqual(proposal.automatic_actions, []);
  assert.equal(await readFile(state.resourceFile, 'utf8'), before);
});

test('deduplicates concurrent scheduled reviews and bounds catch-up across restart', async t => {
  const state = await fixture(t);
  const file = await initializeReliabilityScheduler(state.memoryDir);
  const args = [file, state.campaignFile, state.competencyFile, state.requirementFile, state.resourceFile, state.practiceFile];
  const schedule = await configureReliabilitySchedule(...args, {
    campaign_id: state.campaign.id, interval_days: 1, inactivity_days: 30, first_due_at: '2026-10-02T00:00:00.000Z'
  }, { at: '2026-10-01T03:00:00.000Z' });
  let calls = 0; let release;
  const reviewer = async () => { calls++; await new Promise(resolve => { release = resolve; }); return { synthetic_review: true }; };
  const options = { maxOccurrences: 1, at: '2026-10-05T00:00:00.000Z', reviewer };
  const first = runReliabilitySchedules(...args, options);
  while (!release) await new Promise(resolve => setTimeout(resolve, 5));
  const concurrent = await runReliabilitySchedules(...args, options);
  assert.equal(concurrent.processed.length, 0);
  release();
  await first;
  let registry = await readReliabilityScheduler(file);
  assert.equal(calls, 1);
  assert.equal(registry.occurrences.length, 1);
  assert.equal(registry.occurrences[0].status, 'completed');
  assert.equal(registry.schedules[0].next_due_at, '2026-10-03T00:00:00.000Z');
  assert.equal(await initializeReliabilityScheduler(state.memoryDir), file);
  const afterRestart = await runReliabilitySchedules(...args, { ...options, maxOccurrences: 2, reviewer: async () => ({ synthetic_review: true }) });
  assert.equal(afterRestart.processed.length, 2);
  assert.equal(afterRestart.remaining_due, 1);
  registry = await readReliabilityScheduler(file);
  assert.equal(new Set(registry.occurrences.map(item => `${item.schedule_id}:${item.due_at}`)).size, 3);
  assert.equal(registry.schedules[0].id, schedule.id);
});

test('persists failure and retries only when explicitly requested', async t => {
  const state = await fixture(t);
  const file = await initializeReliabilityScheduler(state.memoryDir);
  const args = [file, state.campaignFile, state.competencyFile, state.requirementFile, state.resourceFile, state.practiceFile];
  await configureReliabilitySchedule(...args, {
    campaign_id: state.campaign.id, interval_days: 1, inactivity_days: 30, first_due_at: '2026-10-02T00:00:00.000Z'
  }, { at: '2026-10-01T03:00:00.000Z' });
  const failed = await runReliabilitySchedules(...args, {
    at: '2026-10-03T00:00:00.000Z', reviewer: async () => { throw new Error('Synthetic review failure'); }
  });
  assert.equal(failed.processed[0].status, 'failed');
  assert.match(failed.blocked_occurrences[0].error, /Synthetic review failure/);
  assert.equal((await runReliabilitySchedules(...args, { at: '2026-10-03T00:00:00.000Z' })).processed.length, 0);
  const retried = await retryReliabilityOccurrence(...args, failed.processed[0].id, {
    at: '2026-10-03T01:00:00.000Z', reviewer: async () => ({ synthetic_review: true })
  });
  assert.equal(retried.status, 'completed');
  assert.equal(retried.attempts, 2);
  await assert.rejects(retryReliabilityOccurrence(...args, retried.id), /Only a failed occurrence/);
});

test('recovers a visibly interrupted claim after a safety delay', async t => {
  const state = await fixture(t);
  const file = await initializeReliabilityScheduler(state.memoryDir);
  const args = [file, state.campaignFile, state.competencyFile, state.requirementFile, state.resourceFile, state.practiceFile];
  await configureReliabilitySchedule(...args, {
    campaign_id: state.campaign.id, interval_days: 1, inactivity_days: 30, first_due_at: '2026-10-02T00:00:00.000Z'
  }, { at: '2026-10-01T03:00:00.000Z' });
  let release;
  const pending = runReliabilitySchedules(...args, {
    maxOccurrences: 1, at: '2026-10-02T00:00:00.000Z',
    reviewer: () => new Promise(resolve => { release = resolve; })
  });
  while (!release) await new Promise(resolve => setTimeout(resolve, 5));
  const occurrence = (await readReliabilityScheduler(file)).occurrences[0];
  await assert.rejects(recoverInterruptedReliabilityOccurrence(file, occurrence.id, { at: '2026-10-02T00:04:59.000Z' }), /five minutes/);
  const recovered = await recoverInterruptedReliabilityOccurrence(file, occurrence.id, { at: '2026-10-02T00:05:00.000Z' });
  assert.equal(recovered.status, 'failed');
  release({ synthetic_review: true });
  await assert.rejects(pending, /claim changed/);
  assert.equal((await readReliabilityScheduler(file)).occurrences[0].status, 'failed');
});
