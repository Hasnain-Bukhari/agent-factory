import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createCampaign, initializeCampaignRegistry, transitionCampaign } from '../src/campaigns.mjs';
import { createCompetency, initializeCompetencyProfile } from '../src/competencies.mjs';
import { initializePlanRegistry, previewPreparationPlan, savePreparationPlan } from '../src/plans.mjs';
import { addRequirement, initializeRequirementRegistry } from '../src/requirements.mjs';
import {
  getCombinedSchedule,
  initializeScheduleRegistry,
  initializeTaskProgressRegistry,
  listCarryForwards,
  listScheduleAudit,
  listTaskProgress,
  previewCarryForward,
  recordTaskProgress,
  saveCarryForward
} from '../src/schedules.mjs';

async function fixture(t) {
  const memoryDir = await mkdtemp(path.join(os.tmpdir(), 'interview-preparation-schedules-'));
  t.after(() => rm(memoryDir, { recursive: true, force: true }));
  const competencyFile = await initializeCompetencyProfile(memoryDir);
  const competency = await createCompetency(competencyFile, {
    module: 'backend-engineering', name: 'Synthetic API design', aliases: []
  }, { at: '2026-12-02T05:00:00.000Z' });
  const requirementFile = await initializeRequirementRegistry(memoryDir, competencyFile);
  const requirement = await addRequirement(requirementFile, competencyFile, {
    original_text: 'Practice a synthetic backward-compatible API design.',
    normalization: { key: 'synthetic-api-design', method: 'owner_supplied', rationale: 'Synthetic shared requirement.' },
    scope: { company: null, role: 'Backend Engineer', level: 'Senior', stage: 'Technical interview' },
    source: { kind: 'owner', title: 'Synthetic shared requirement', publisher: 'Synthetic owner', locator: null, retrieved_at: '2026-12-02T05:00:00.000Z' },
    confidence: 'high',
    freshness: { observed_at: '2026-12-02T05:00:00.000Z', expires_at: '2027-03-02T05:00:00.000Z' },
    competency_ids: [competency.id], uncertainty: null
  }, { at: '2026-12-02T05:10:00.000Z' });
  const campaignFile = await initializeCampaignRegistry(memoryDir, competencyFile, requirementFile);
  const campaigns = [];
  const campaignInputs = [
    { name: 'General backend readiness', type: 'general', companies: [] },
    { name: 'Synthetic Alpha preparation', type: 'single_company', companies: ['Synthetic Alpha'] },
    { name: 'Synthetic Beta preparation', type: 'single_company', companies: ['Synthetic Beta'] }
  ];
  for (const [index, input] of campaignInputs.entries()) {
    const campaign = await createCampaign(campaignFile, competencyFile, requirementFile, {
      ...input, role: 'Backend Engineer',
      level: 'Senior', requirement_ids: [requirement.id], competency_ids: [competency.id]
    }, { at: `2026-12-02T05:${20 + index}:00.000Z` });
    await transitionCampaign(campaignFile, competencyFile, requirementFile, campaign.id, 'active', {
      at: `2026-12-02T05:${30 + index}:00.000Z`
    });
    campaigns.push(campaign);
  }
  const planFile = await initializePlanRegistry(memoryDir);
  const progressFile = await initializeTaskProgressRegistry(memoryDir);
  const scheduleFile = await initializeScheduleRegistry(memoryDir);
  const plans = [];
  for (const [index, campaign] of campaigns.entries()) {
    const startHour = 8 + index * 2;
    const start = String(startHour).padStart(2, '0');
    const proposal = await previewPreparationPlan(campaignFile, competencyFile, requirementFile, {
      title: `${campaign.name} plan`, campaign_ids: [campaign.id],
      window_start: `2026-12-03T${start}:00:00.000Z`, window_end: '2026-12-05T12:00:00.000Z',
      available_minutes: 90,
      interview_deadlines: [{ campaign_id: campaign.id, deadline: '2026-12-05T09:00:00.000Z', authority: 'owner_confirmed', source_note: 'Synthetic deadline.' }],
      learning_preferences: [], assumptions: [], unresolved_risks: [],
      tasks: [{
        key: 'shared-api-practice', title: 'Practice API compatibility', purpose: 'Produce a synthetic practice result.',
        module: 'backend-engineering', scope: 'shared', company: null, campaign_ids: [campaign.id],
        requirement_ids: [requirement.id], competency_ids: [competency.id], priority: 'critical',
        start_at: `2026-12-03T${start}:00:00.000Z`, due_at: `2026-12-03T${String(startHour + 1).padStart(2, '0')}:00:00.000Z`,
        estimated_minutes: 60, expected_evidence: 'practice_result',
        completion_criteria: ['Complete one synthetic API design exercise.'], prerequisite_keys: [], deferred_risk: null
      }]
    }, { at: `2026-12-02T06:0${index}:00.000Z` });
    await savePreparationPlan(planFile, campaignFile, competencyFile, requirementFile, proposal, {
      confirmed: true, at: `2026-12-02T06:1${index}:00.000Z`
    });
    plans.push(proposal);
  }
  return { memoryDir, competencyFile, requirementFile, campaignFile, planFile, progressFile, scheduleFile, campaigns, plans };
}

test('combines genuinely shared work across approved plans without double-counting effort', async t => {
  const state = await fixture(t);
  const schedule = await getCombinedSchedule(
    state.planFile, state.progressFile, state.scheduleFile, state.campaignFile, state.competencyFile, state.requirementFile
  );
  assert.equal(schedule.items.length, 1);
  assert.equal(schedule.items[0].scope, 'shared');
  assert.equal(schedule.items[0].source_tasks.length, 3);
  assert.equal(schedule.items[0].estimated_minutes, 60);
  assert.equal(schedule.items[0].remaining_minutes, 60);
  assert.equal(schedule.items[0].timeline_conflict, true);
});

test('records explicit progress idempotently without implying competency evidence or mastery', async t => {
  const state = await fixture(t);
  const before = await readFile(state.competencyFile, 'utf8');
  const plan = state.plans[0];
  const task = plan.tasks[0];
  const input = { idempotency_key: 'synthetic-alpha-complete-1', status: 'completed', remaining_minutes: 0, note: 'Synthetic task checklist completed.' };
  const first = await recordTaskProgress(state.progressFile, state.planFile, plan.plan_id, task.id, input, { at: '2026-12-03T09:30:00.000Z' });
  const replay = await recordTaskProgress(state.progressFile, state.planFile, plan.plan_id, task.id, input, { at: '2026-12-03T10:00:00.000Z' });
  assert.equal(first.status, 'recorded');
  assert.equal(replay.status, 'already_recorded');
  assert.equal((await listTaskProgress(state.progressFile, { taskId: task.id })).length, 1);
  await assert.rejects(recordTaskProgress(state.progressFile, state.planFile, plan.plan_id, task.id, {
    ...input, note: 'Changed replay content.'
  }), /idempotency key already exists with different content/);
  assert.equal(await readFile(state.competencyFile, 'utf8'), before);
  const schedule = await getCombinedSchedule(
    state.planFile, state.progressFile, state.scheduleFile, state.campaignFile, state.competencyFile, state.requirementFile,
    { includeCompleted: true }
  );
  assert.equal(schedule.items[0].status, 'planned');
});

test('carries unfinished work forward only through a fresh confirmed deadline-safe proposal', async t => {
  const state = await fixture(t);
  const plan = state.plans[0];
  const task = plan.tasks[0];
  await recordTaskProgress(state.progressFile, state.planFile, plan.plan_id, task.id, {
    idempotency_key: 'synthetic-alpha-defer-1', status: 'deferred', remaining_minutes: 40, note: 'Interrupted after twenty minutes.'
  }, { at: '2026-12-03T09:00:00.000Z' });
  const input = {
    title: 'Carry synthetic API practice forward', window_start: '2026-12-04T08:00:00.000Z',
    window_end: '2026-12-04T12:00:00.000Z', available_minutes: 60,
    adjustments: [{
      task_id: task.id, start_at: '2026-12-04T08:00:00.000Z', due_at: '2026-12-04T09:00:00.000Z',
      remaining_minutes: 40, priority: 'critical', rationale: 'Finish the interrupted exercise before the interview.',
      deferred_risk: 'A second interruption would reduce mock-interview time.'
    }], assumptions: ['A focused hour remains available.'], unresolved_risks: []
  };
  const stale = await previewCarryForward(state.planFile, state.progressFile, state.scheduleFile, input, { at: '2026-12-03T10:00:00.000Z' });
  await assert.rejects(saveCarryForward(state.scheduleFile, state.planFile, state.progressFile, stale), /explicit owner confirmation/);
  await recordTaskProgress(state.progressFile, state.planFile, plan.plan_id, task.id, {
    idempotency_key: 'synthetic-alpha-resume-1', status: 'in_progress', remaining_minutes: 40, note: 'Resumed without changing the remaining estimate.'
  }, { at: '2026-12-03T10:30:00.000Z' });
  await assert.rejects(saveCarryForward(state.scheduleFile, state.planFile, state.progressFile, stale, {
    confirmed: true, at: '2026-12-03T11:00:00.000Z'
  }), /basis changed after review/);
  const fresh = await previewCarryForward(state.planFile, state.progressFile, state.scheduleFile, input, { at: '2026-12-03T11:10:00.000Z' });
  const saved = await saveCarryForward(state.scheduleFile, state.planFile, state.progressFile, fresh, {
    confirmed: true, at: '2026-12-03T11:20:00.000Z'
  });
  const replay = await saveCarryForward(state.scheduleFile, state.planFile, state.progressFile, fresh, {
    confirmed: true, at: '2026-12-03T11:30:00.000Z'
  });
  assert.equal(saved.status, 'saved');
  assert.equal(replay.status, 'already_saved');
  assert.equal((await listCarryForwards(state.scheduleFile)).length, 1);
  const schedule = await getCombinedSchedule(
    state.planFile, state.progressFile, state.scheduleFile, state.campaignFile, state.competencyFile, state.requirementFile
  );
  assert.equal(schedule.items[0].source_tasks.find(item => item.task_id === task.id).carry_forward_id, fresh.id);
  assert.deepEqual((await listScheduleAudit(state.scheduleFile)).map(item => item.action), [
    'task.progress_recorded', 'task.progress_recorded', 'schedule.carry_forward_approved'
  ]);
  await assert.rejects(previewCarryForward(state.planFile, state.progressFile, state.scheduleFile, {
    ...input,
    adjustments: [{ ...input.adjustments[0], due_at: '2026-12-05T10:00:00.000Z' }],
    window_end: '2026-12-05T11:00:00.000Z'
  }, { at: '2026-12-03T12:00:00.000Z' }), /exceeds a known interview deadline/);
});
