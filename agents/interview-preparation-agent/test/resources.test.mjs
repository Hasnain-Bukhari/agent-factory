import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { retrieveSelectiveContext } from '../src/selective-retrieval.mjs';
import { initializePracticeRegistry } from '../src/practice.mjs';
import { initializeMockRegistry } from '../src/mocks.mjs';
import { initializeInterviewFeedbackRegistry } from '../src/interview-feedback.mjs';
import { createCampaign, initializeCampaignRegistry, transitionCampaign } from '../src/campaigns.mjs';
import { createCompetency, initializeCompetencyProfile } from '../src/competencies.mjs';
import { initializePlanRegistry, previewPreparationPlan, savePreparationPlan } from '../src/plans.mjs';
import { createStableId } from '../src/storage.mjs';
import { addRequirement, initializeRequirementRegistry } from '../src/requirements.mjs';
import {
  approveInspectedResource,
  getResource,
  initializeResourceInspectionRegistry,
  initializeResourceRegistry,
  inspectAndRecordResourceCandidate,
  listResourceAudit,
  listResources,
  readResourceRegistry,
  refreshResource,
  resourceRegistryFile
} from '../src/resources.mjs';

const resolver = async () => [{ address: '93.184.216.34', family: 4 }];
const transport = async () => ({
  status: 200,
  headers: { 'content-type': 'text/html' },
  body: Buffer.from('<title>Synthetic Official API Guide</title><h1 id="contracts">Contracts</h1>')
});

async function fixture(t) {
  const memoryDir = await mkdtemp(path.join(os.tmpdir(), 'interview-preparation-resources-'));
  t.after(() => rm(memoryDir, { recursive: true, force: true }));
  const competencyFile = await initializeCompetencyProfile(memoryDir);
  const competency = await createCompetency(competencyFile, {
    module: 'backend-engineering', name: 'API contracts', aliases: []
  }, { at: '2026-12-02T05:00:00.000Z' });
  const requirementFile = await initializeRequirementRegistry(memoryDir, competencyFile);
  const requirement = await addRequirement(requirementFile, competencyFile, {
    original_text: 'Explain stable API contracts for a synthetic interview.',
    normalization: { key: 'api-contracts', method: 'owner_supplied', rationale: 'Synthetic mapping.' },
    scope: { company: 'Synthetic Alpha', role: 'Backend Engineer', level: 'Senior', stage: 'Technical interview' },
    source: { kind: 'owner', title: 'Synthetic requirement', publisher: 'Synthetic Alpha', locator: null, retrieved_at: '2026-12-01T00:00:00.000Z' },
    confidence: 'high', freshness: { observed_at: '2026-12-01T00:00:00.000Z', expires_at: '2027-03-01T00:00:00.000Z' },
    competency_ids: [competency.id], uncertainty: null
  }, { at: '2026-12-02T05:05:00.000Z' });
  const campaignFile = await initializeCampaignRegistry(memoryDir, competencyFile, requirementFile);
  const campaign = await createCampaign(campaignFile, competencyFile, requirementFile, {
    name: 'Synthetic Alpha preparation', type: 'single_company', companies: ['Synthetic Alpha'],
    role: 'Backend Engineer', level: 'Senior', requirement_ids: [requirement.id], competency_ids: [competency.id]
  }, { at: '2026-12-02T05:10:00.000Z' });
  await transitionCampaign(campaignFile, competencyFile, requirementFile, campaign.id, 'active', {
    at: '2026-12-02T05:15:00.000Z'
  });
  const planFile = await initializePlanRegistry(memoryDir);
  const proposal = await previewPreparationPlan(campaignFile, competencyFile, requirementFile, {
    title: 'Synthetic resource plan', campaign_ids: [campaign.id],
    window_start: '2026-12-03T08:00:00.000Z', window_end: '2026-12-05T12:00:00.000Z', available_minutes: 180,
    interview_deadlines: [{ campaign_id: campaign.id, deadline: '2026-12-05T10:00:00.000Z', authority: 'owner_confirmed', source_note: 'Synthetic date.' }],
    learning_preferences: [], assumptions: [], unresolved_risks: [],
    tasks: [{
      key: 'api-practice', title: 'Practice API contracts', purpose: 'Create observed synthetic practice evidence.',
      module: 'backend-engineering', scope: 'campaign_specific', company: 'Synthetic Alpha',
      campaign_ids: [campaign.id], requirement_ids: [requirement.id], competency_ids: [competency.id], priority: 'high',
      start_at: '2026-12-03T08:00:00.000Z', due_at: '2026-12-03T10:00:00.000Z', estimated_minutes: 120,
      expected_evidence: 'practice_result', completion_criteria: ['Complete one synthetic exercise.'],
      prerequisite_keys: [], deferred_risk: null
    }]
  }, { at: '2026-12-02T05:20:00.000Z' });
  await savePreparationPlan(planFile, campaignFile, competencyFile, requirementFile, proposal, {
    confirmed: true, at: '2026-12-02T05:25:00.000Z'
  });
  const resourceFile = await initializeResourceRegistry(memoryDir);
  const inspectionFile = await initializeResourceInspectionRegistry(memoryDir);
  return { memoryDir, competencyFile, competency, requirementFile, requirement, campaignFile, campaign, planFile, proposal, resourceFile, inspectionFile };
}

function approvalInput(state, inspection) {
  return {
    inspection,
    resource_type: 'documentation', authority: 'primary', publisher: 'Synthetic Docs',
    relevance: {
      summary: 'Directly supports the synthetic API contracts task.', modules: ['backend-engineering'],
      campaign_ids: [state.campaign.id], requirement_ids: [state.requirement.id], competency_ids: [state.competency.id],
      plan_id: state.proposal.plan_id, task_ids: [state.proposal.tasks[0].id]
    },
    estimated_effort_minutes: 45,
    freshness_policy: { policy: 'time_sensitive', refresh_interval_days: 30 }
  };
}

test('records inspection receipts and rejects fabricated or unconfirmed resource approval', async t => {
  const state = await fixture(t);
  assert.equal(state.resourceFile, resourceRegistryFile(state.memoryDir));
  const inspection = await inspectAndRecordResourceCandidate(state.inspectionFile, 'https://docs.example.test/api', {
    confirmed: true, at: '2026-12-02T06:00:00.000Z', resolver, transport
  });
  const fabricated = { ...inspection, id: createStableId('inspection') };
  await assert.rejects(approveInspectedResource(
    state.resourceFile, state.inspectionFile, state.campaignFile, state.competencyFile,
    state.requirementFile, state.planFile, approvalInput(state, fabricated),
    { confirmed: true, at: '2026-12-02T06:05:00.000Z' }
  ), /recorded inspection receipt/);
  await assert.rejects(approveInspectedResource(
    state.resourceFile, state.inspectionFile, state.campaignFile, state.competencyFile,
    state.requirementFile, state.planFile, approvalInput(state, inspection),
    { at: '2026-12-02T06:05:00.000Z' }
  ), /explicit owner confirmation/);
  assert.deepEqual((await readResourceRegistry(state.resourceFile)).resources, []);
});

test('stores and assigns only an inspected relevant resource with citation and freshness evidence', async t => {
  const state = await fixture(t);
  const inspection = await inspectAndRecordResourceCandidate(state.inspectionFile, 'https://docs.example.test/api', {
    confirmed: true, at: '2026-12-02T06:00:00.000Z', resolver, transport
  });
  const saved = await approveInspectedResource(
    state.resourceFile, state.inspectionFile, state.campaignFile, state.competencyFile,
    state.requirementFile, state.planFile, approvalInput(state, inspection),
    { confirmed: true, at: '2026-12-02T06:05:00.000Z' }
  );
  assert.equal(saved.status, 'saved');
  assert.match(saved.resource.id, /^resource_[0-9a-f-]{36}$/);
  assert.equal(saved.resource.citation.locator, 'https://docs.example.test/api');
  assert.equal(saved.resource.citation.title, 'Synthetic Official API Guide');
  assert.equal(saved.resource.access.status, 'accessible');
  assert.equal(saved.resource.freshness.refresh_after, '2027-01-01T06:00:00.000Z');
  const files = { ...state, practiceFile: await initializePracticeRegistry(state.memoryDir), mockFile: await initializeMockRegistry(state.memoryDir), feedbackFile: await initializeInterviewFeedbackRegistry(state.memoryDir) };
  const retrieval = { at: '2026-12-03T00:00:00.000Z', modules: ['backend-engineering'], stages: ['Technical interview'] };
  assert.equal((await retrieveSelectiveContext(files, retrieval)).resources[0].id, saved.resource.id);
  assert.equal((await retrieveSelectiveContext(files, { ...retrieval, stages: ['Panel'] })).resources.length, 0);
  assert.equal((await retrieveSelectiveContext(files, { ...retrieval, at: '2027-12-03T00:00:00.000Z' })).resources.length, 0);
  assert.deepEqual(saved.resource.relevance.task_ids, [state.proposal.tasks[0].id]);
  const replay = await approveInspectedResource(
    state.resourceFile, state.inspectionFile, state.campaignFile, state.competencyFile,
    state.requirementFile, state.planFile, approvalInput(state, inspection),
    { confirmed: true, at: '2026-12-02T06:10:00.000Z' }
  );
  assert.equal(replay.status, 'already_saved');
  assert.equal((await listResources(state.resourceFile, { campaignId: state.campaign.id })).length, 1);
  assert.equal((await listResources(state.resourceFile, { taskId: state.proposal.tasks[0].id })).length, 1);
  assert.equal((await getResource(state.resourceFile, saved.resource.id)).id, saved.resource.id);
  assert.deepEqual((await listResourceAudit(state.resourceFile)).map(item => item.action), ['resource.approved']);
});

test('rejects assignments outside the approved plan boundary', async t => {
  const state = await fixture(t);
  const inspection = await inspectAndRecordResourceCandidate(state.inspectionFile, 'https://docs.example.test/api', {
    confirmed: true, at: '2026-12-02T06:00:00.000Z', resolver, transport
  });
  const input = approvalInput(state, inspection);
  input.relevance.task_ids = ['task_123e4567-e89b-42d3-a456-426614174999'];
  await assert.rejects(approveInspectedResource(
    state.resourceFile, state.inspectionFile, state.campaignFile, state.competencyFile,
    state.requirementFile, state.planFile, input,
    { confirmed: true, at: '2026-12-02T06:05:00.000Z' }
  ), /outside its plan/);
});

test('refreshes successfully and preserves the last successful inspection on failure', async t => {
  const state = await fixture(t);
  const inspection = await inspectAndRecordResourceCandidate(state.inspectionFile, 'https://docs.example.test/api', {
    confirmed: true, at: '2026-12-02T06:00:00.000Z', resolver, transport
  });
  const saved = await approveInspectedResource(
    state.resourceFile, state.inspectionFile, state.campaignFile, state.competencyFile,
    state.requirementFile, state.planFile, approvalInput(state, inspection),
    { confirmed: true, at: '2026-12-02T06:05:00.000Z' }
  );
  const refreshedInspection = {
    ...structuredClone(inspection), id: createStableId('inspection'),
    retrieved_at: '2026-12-03T06:00:00.000Z', title: 'Synthetic Official API Guide v2',
    content_sha256: 'a'.repeat(64)
  };
  const refreshed = await refreshResource(state.resourceFile, saved.resource.id, {
    confirmed: true, at: '2026-12-03T06:00:00.000Z',
    inspector: async () => refreshedInspection
  });
  assert.equal(refreshed.inspection_history.length, 2);
  assert.equal(refreshed.citation.title, 'Synthetic Official API Guide v2');
  await assert.rejects(refreshResource(state.resourceFile, saved.resource.id, {
    confirmed: true, at: '2026-12-04T06:00:00.000Z',
    inspector: async () => { throw new Error('Synthetic network failure.'); }
  }), /Synthetic network failure/);
  const afterFailure = await getResource(state.resourceFile, saved.resource.id);
  assert.equal(afterFailure.inspection_history.length, 2);
  assert.equal(afterFailure.citation.title, 'Synthetic Official API Guide v2');
  assert.equal(afterFailure.access.status, 'refresh_failed');
  assert.match(afterFailure.access.error, /Synthetic network failure/);
  assert.deepEqual((await listResourceAudit(state.resourceFile)).map(item => item.action), [
    'resource.approved', 'resource.refreshed', 'resource.refresh_failed'
  ]);
});
