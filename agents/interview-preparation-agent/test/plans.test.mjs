import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  createCampaign,
  initializeCampaignRegistry,
  transitionCampaign,
  updateCampaignLinks
} from '../src/campaigns.mjs';
import { createCompetency, initializeCompetencyProfile } from '../src/competencies.mjs';
import {
  getPreparationPlan,
  initializePlanRegistry,
  listPlanAudit,
  listPreparationPlans,
  planRegistryFile,
  previewPreparationPlan,
  readPlanRegistry,
  savePreparationPlan,
  validatePlanProposal
} from '../src/plans.mjs';
import { addRequirement, initializeRequirementRegistry } from '../src/requirements.mjs';

function requirementInput(competencyId, company, wording) {
  return {
    original_text: wording,
    normalization: { key: 'api-compatibility', method: 'owner_supplied', rationale: 'Synthetic common competency.' },
    scope: { company, role: 'Backend Engineer', level: 'Senior', stage: 'Technical interview' },
    source: {
      kind: 'owner', title: `${company} synthetic requirement`, publisher: company,
      locator: null, retrieved_at: '2026-12-01T00:00:00.000Z'
    },
    confidence: 'high',
    freshness: { observed_at: '2026-12-01T00:00:00.000Z', expires_at: '2027-03-01T00:00:00.000Z' },
    competency_ids: [competencyId],
    uncertainty: null
  };
}

async function fixture(t) {
  const memoryDir = await mkdtemp(path.join(os.tmpdir(), 'interview-preparation-plans-'));
  t.after(() => rm(memoryDir, { recursive: true, force: true }));
  const competencyFile = await initializeCompetencyProfile(memoryDir);
  const competency = await createCompetency(competencyFile, {
    module: 'backend-engineering', name: 'API compatibility', aliases: []
  }, { at: '2026-12-02T05:00:00.000Z' });
  const requirementFile = await initializeRequirementRegistry(memoryDir, competencyFile);
  const alphaRequirement = await addRequirement(
    requirementFile, competencyFile,
    requirementInput(competency.id, 'Synthetic Alpha', 'Design a backward-compatible API.'),
    { at: '2026-12-02T05:10:00.000Z' }
  );
  const betaRequirement = await addRequirement(
    requirementFile, competencyFile,
    requirementInput(competency.id, 'Synthetic Beta', 'Explain backward-compatible API evolution.'),
    { at: '2026-12-02T05:15:00.000Z' }
  );
  const campaignFile = await initializeCampaignRegistry(memoryDir, competencyFile, requirementFile);
  const alphaCampaign = await createCampaign(campaignFile, competencyFile, requirementFile, {
    name: 'Synthetic Alpha preparation', type: 'single_company', companies: ['Synthetic Alpha'],
    role: 'Backend Engineer', level: 'Senior', requirement_ids: [alphaRequirement.id], competency_ids: [competency.id]
  }, { at: '2026-12-02T05:20:00.000Z' });
  const betaCampaign = await createCampaign(campaignFile, competencyFile, requirementFile, {
    name: 'Synthetic Beta preparation', type: 'single_company', companies: ['Synthetic Beta'],
    role: 'Backend Engineer', level: 'Senior', requirement_ids: [betaRequirement.id], competency_ids: [competency.id]
  }, { at: '2026-12-02T05:25:00.000Z' });
  await transitionCampaign(campaignFile, competencyFile, requirementFile, alphaCampaign.id, 'active', {
    at: '2026-12-02T05:30:00.000Z'
  });
  await transitionCampaign(campaignFile, competencyFile, requirementFile, betaCampaign.id, 'active', {
    at: '2026-12-02T05:35:00.000Z'
  });
  const planFile = await initializePlanRegistry(memoryDir);
  return {
    memoryDir, competencyFile, competency, requirementFile, alphaRequirement, betaRequirement,
    campaignFile, alphaCampaign, betaCampaign, planFile
  };
}

function planInput(state) {
  const campaignIds = [state.alphaCampaign.id, state.betaCampaign.id];
  return {
    title: 'Synthetic combined preparation plan',
    campaign_ids: campaignIds,
    window_start: '2026-12-03T08:00:00.000Z',
    window_end: '2026-12-05T12:00:00.000Z',
    available_minutes: 300,
    interview_deadlines: [
      { campaign_id: state.alphaCampaign.id, deadline: '2026-12-05T09:00:00.000Z', authority: 'owner_confirmed', source_note: 'Synthetic owner-confirmed date.' },
      { campaign_id: state.betaCampaign.id, deadline: null, authority: 'unknown', source_note: 'Synthetic date not yet known.' }
    ],
    learning_preferences: ['Practice before explanation review.'],
    assumptions: ['Two focused preparation blocks are available.'],
    unresolved_risks: ['Synthetic Beta interview date is unknown.'],
    tasks: [
      {
        key: 'shared-api-practice', title: 'Practice API compatibility',
        purpose: 'Produce observed evidence for the common API compatibility requirement.',
        module: 'backend-engineering', scope: 'shared', company: null,
        campaign_ids: campaignIds,
        requirement_ids: [state.alphaRequirement.id, state.betaRequirement.id],
        competency_ids: [state.competency.id], priority: 'critical',
        start_at: '2026-12-03T08:00:00.000Z', due_at: '2026-12-03T10:00:00.000Z',
        estimated_minutes: 120, expected_evidence: 'practice_result',
        completion_criteria: ['Complete one timed synthetic API compatibility exercise.'],
        prerequisite_keys: [], deferred_risk: null
      },
      {
        key: 'alpha-review', title: 'Review Synthetic Alpha emphasis',
        purpose: 'Retain the company-specific wording and rehearse a targeted explanation.',
        module: 'backend-engineering', scope: 'campaign_specific', company: 'Synthetic Alpha',
        campaign_ids: [state.alphaCampaign.id], requirement_ids: [state.alphaRequirement.id],
        competency_ids: [state.competency.id], priority: 'high',
        start_at: '2026-12-04T08:00:00.000Z', due_at: '2026-12-04T09:00:00.000Z',
        estimated_minutes: 60, expected_evidence: 'practice_result',
        completion_criteria: ['Record a concise synthetic explanation.'],
        prerequisite_keys: ['shared-api-practice'], deferred_risk: 'Defer extra variations if the shared diagnostic is weak.'
      },
      {
        key: 'beta-review', title: 'Review Synthetic Beta emphasis',
        purpose: 'Retain the second company-specific wording and test the explanation.',
        module: 'backend-engineering', scope: 'campaign_specific', company: 'Synthetic Beta',
        campaign_ids: [state.betaCampaign.id], requirement_ids: [state.betaRequirement.id],
        competency_ids: [state.competency.id], priority: 'medium',
        start_at: '2026-12-04T09:00:00.000Z', due_at: '2026-12-04T10:00:00.000Z',
        estimated_minutes: 60, expected_evidence: 'practice_result',
        completion_criteria: ['Complete one synthetic follow-up question.'],
        prerequisite_keys: ['shared-api-practice'], deferred_risk: null
      }
    ]
  };
}

test('initializes an empty versioned plan registry and previews without persistence', async t => {
  const state = await fixture(t);
  assert.equal(state.planFile, planRegistryFile(state.memoryDir));
  assert.deepEqual((await readPlanRegistry(state.planFile)).plans, []);
  const proposal = await previewPreparationPlan(
    state.campaignFile, state.competencyFile, state.requirementFile, planInput(state),
    { at: '2026-12-02T06:00:00.000Z' }
  );
  assert.equal(validatePlanProposal(proposal).schema_version, 1);
  assert.equal(proposal.tasks.length, 3);
  assert.deepEqual(proposal.tasks.map(item => item.sequence), [1, 2, 3]);
  assert.equal(proposal.tasks[1].prerequisite_task_ids[0], proposal.tasks[0].id);
  assert.equal(proposal.planning_basis.competency_versions[0].proficiency_level, 'unassessed');
  const incompleteSnapshot = structuredClone(proposal);
  incompleteSnapshot.planning_basis.competency_versions = [];
  assert.throws(() => validatePlanProposal(incompleteSnapshot), /cover every linked requirement and competency/);
  assert.deepEqual((await readPlanRegistry(state.planFile)).plans, []);
});

test('requires confirmation, saves the reviewed proposal once, and survives restart reads', async t => {
  const state = await fixture(t);
  const proposal = await previewPreparationPlan(
    state.campaignFile, state.competencyFile, state.requirementFile, planInput(state),
    { at: '2026-12-02T06:00:00.000Z' }
  );
  await assert.rejects(savePreparationPlan(
    state.planFile, state.campaignFile, state.competencyFile, state.requirementFile, proposal,
    { at: '2026-12-02T06:05:00.000Z' }
  ), /explicit owner confirmation/);
  const saved = await savePreparationPlan(
    state.planFile, state.campaignFile, state.competencyFile, state.requirementFile, proposal,
    { confirmed: true, at: '2026-12-02T06:05:00.000Z' }
  );
  assert.equal(saved.status, 'saved');
  const replay = await savePreparationPlan(
    state.planFile, state.campaignFile, state.competencyFile, state.requirementFile, structuredClone(proposal),
    { confirmed: true, at: '2026-12-02T06:10:00.000Z' }
  );
  assert.equal(replay.status, 'already_saved');
  assert.equal((await listPreparationPlans(state.planFile)).length, 1);
  assert.equal((await getPreparationPlan(state.planFile, proposal.plan_id)).proposal.id, proposal.id);
  assert.equal((await listPlanAudit(state.planFile)).length, 1);
});

test('rejects unbounded effort, missed deadlines, invalid shared work, and inactive campaigns', async t => {
  const state = await fixture(t);
  const excessive = planInput(state);
  excessive.available_minutes = 100;
  await assert.rejects(previewPreparationPlan(
    state.campaignFile, state.competencyFile, state.requirementFile, excessive,
    { at: '2026-12-02T06:00:00.000Z' }
  ), /exceeds available time/);

  const wrongModule = planInput(state);
  wrongModule.tasks[0].module = 'system-design';
  await assert.rejects(previewPreparationPlan(
    state.campaignFile, state.competencyFile, state.requirementFile, wrongModule,
    { at: '2026-12-02T06:00:00.000Z' }
  ), /module does not match competency/);

  const late = planInput(state);
  late.tasks[1].due_at = '2026-12-05T10:00:00.000Z';
  late.tasks[2].start_at = '2026-12-05T10:00:00.000Z';
  late.tasks[2].due_at = '2026-12-05T11:00:00.000Z';
  await assert.rejects(previewPreparationPlan(
    state.campaignFile, state.competencyFile, state.requirementFile, late,
    { at: '2026-12-02T06:00:00.000Z' }
  ), /exceeds the interview deadline/);

  const falseShared = planInput(state);
  falseShared.tasks[0].requirement_ids = [state.alphaRequirement.id];
  await assert.rejects(previewPreparationPlan(
    state.campaignFile, state.competencyFile, state.requirementFile, falseShared,
    { at: '2026-12-02T06:00:00.000Z' }
  ), /no linked requirement|outside its task campaigns|genuine cross-company overlap/);

  await transitionCampaign(state.campaignFile, state.competencyFile, state.requirementFile, state.betaCampaign.id, 'paused', {
    at: '2026-12-02T06:10:00.000Z'
  });
  await assert.rejects(previewPreparationPlan(
    state.campaignFile, state.competencyFile, state.requirementFile, planInput(state),
    { at: '2026-12-02T06:15:00.000Z' }
  ), /active campaigns/);
});

test('rejects saving when the reviewed campaign basis changed', async t => {
  const state = await fixture(t);
  const proposal = await previewPreparationPlan(
    state.campaignFile, state.competencyFile, state.requirementFile, planInput(state),
    { at: '2026-12-02T06:00:00.000Z' }
  );
  await updateCampaignLinks(
    state.campaignFile, state.competencyFile, state.requirementFile, state.alphaCampaign.id,
    { requirement_ids: [state.alphaRequirement.id], competency_ids: [state.competency.id] },
    { at: '2026-12-02T06:05:00.000Z' }
  );
  await assert.rejects(savePreparationPlan(
    state.planFile, state.campaignFile, state.competencyFile, state.requirementFile, proposal,
    { confirmed: true, at: '2026-12-02T06:10:00.000Z' }
  ), /basis changed after review/);
  assert.deepEqual((await readPlanRegistry(state.planFile)).plans, []);
});
