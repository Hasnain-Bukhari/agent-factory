import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  decideAdaptation, initializeAdaptationRegistry, listAcceptedPlanChanges, listAcceptedStrategies,
  listAdaptationAudit, listAdaptations, previewAdaptation
} from '../src/adaptations.mjs';
import { createCampaign, initializeCampaignRegistry, transitionCampaign } from '../src/campaigns.mjs';
import { createCompetency, initializeCompetencyProfile } from '../src/competencies.mjs';
import { initializeInterviewFeedbackRegistry, previewInterviewFeedback, saveInterviewFeedback } from '../src/interview-feedback.mjs';
import { initializePlanRegistry, previewPreparationPlan, savePreparationPlan } from '../src/plans.mjs';
import { addRequirement, initializeRequirementRegistry } from '../src/requirements.mjs';

async function fixture(t) {
  const memoryDir = await mkdtemp(path.join(os.tmpdir(), 'interview-preparation-adaptation-'));
  t.after(() => rm(memoryDir, { recursive: true, force: true }));
  const competencyFile = await initializeCompetencyProfile(memoryDir);
  const competency = await createCompetency(competencyFile, { module: 'backend-engineering', name: 'Trade-off communication', aliases: [] }, { at: '2026-12-01T01:00:00.000Z' });
  const requirementFile = await initializeRequirementRegistry(memoryDir, competencyFile);
  const requirement = await addRequirement(requirementFile, competencyFile, {
    original_text: 'Explain backend trade-offs.', normalization: { key: 'backend-tradeoffs', method: 'owner_supplied', rationale: 'Synthetic mapping.' },
    scope: { company: 'Synthetic Alpha', role: 'Backend Engineer', level: 'Senior', stage: 'Technical' },
    source: { kind: 'owner', title: 'Synthetic note', publisher: 'Synthetic Alpha', locator: null, retrieved_at: '2026-12-01T00:00:00.000Z' },
    confidence: 'medium', freshness: { observed_at: '2026-12-01T00:00:00.000Z', expires_at: '2027-03-01T00:00:00.000Z' },
    competency_ids: [competency.id], uncertainty: null
  }, { at: '2026-12-01T01:05:00.000Z' });
  const campaignFile = await initializeCampaignRegistry(memoryDir, competencyFile, requirementFile);
  const campaign = await createCampaign(campaignFile, competencyFile, requirementFile, {
    name: 'Synthetic Alpha', type: 'single_company', companies: ['Synthetic Alpha'], role: 'Backend Engineer', level: 'Senior',
    requirement_ids: [requirement.id], competency_ids: [competency.id]
  }, { at: '2026-12-01T01:10:00.000Z' });
  await transitionCampaign(campaignFile, competencyFile, requirementFile, campaign.id, 'active', { at: '2026-12-01T01:15:00.000Z' });
  const planFile = await initializePlanRegistry(memoryDir);
  const plan = await previewPreparationPlan(campaignFile, competencyFile, requirementFile, {
    title: 'Synthetic plan', campaign_ids: [campaign.id], window_start: '2026-12-01T02:00:00.000Z', window_end: '2026-12-10T02:00:00.000Z', available_minutes: 60,
    interview_deadlines: [{ campaign_id: campaign.id, deadline: '2026-12-09T02:00:00.000Z', authority: 'owner_confirmed', source_note: 'Synthetic deadline.' }],
    learning_preferences: [], assumptions: [], unresolved_risks: [], tasks: [{
      key: 'tradeoff-practice', title: 'Practice trade-offs', purpose: 'Practice concise trade-off framing.', module: 'backend-engineering', scope: 'campaign_specific', company: 'Synthetic Alpha',
      campaign_ids: [campaign.id], requirement_ids: [requirement.id], competency_ids: [competency.id], priority: 'high',
      start_at: '2026-12-02T02:00:00.000Z', due_at: '2026-12-02T03:00:00.000Z', estimated_minutes: 60,
      expected_evidence: 'practice_result', completion_criteria: ['Complete one synthetic response.'], prerequisite_keys: [], deferred_risk: null
    }]
  }, { at: '2026-12-01T01:20:00.000Z' });
  await savePreparationPlan(planFile, campaignFile, competencyFile, requirementFile, plan, { confirmed: true, at: '2026-12-01T01:25:00.000Z' });
  const feedbackFile = await initializeInterviewFeedbackRegistry(memoryDir);
  const feedbackProposal = await previewInterviewFeedback(campaignFile, competencyFile, requirementFile, {
    campaign_id: campaign.id, company: 'Synthetic Alpha', interview_at: '2026-12-01T03:00:00.000Z', entries: [{
      type: 'direct_feedback', raw_text: 'Please make the trade-off explanation more concise.',
      source: { kind: 'interviewer', label: 'Synthetic interviewer', channel: 'verbal' }, observed_at: '2026-12-01T03:30:00.000Z',
      outcome: null, from_stage: null, to_stage: null
    }]
  }, { at: '2026-12-01T04:00:00.000Z' });
  const feedback = (await saveInterviewFeedback(feedbackFile, campaignFile, competencyFile, requirementFile, feedbackProposal, { confirmed: true, at: '2026-12-01T04:05:00.000Z' })).record;
  return { memoryDir, feedbackFile, planFile, plan, feedback, campaign, adaptationFile: await initializeAdaptationRegistry(memoryDir) };
}

function adaptationInput(state) {
  const entryId = state.feedback.proposal.entries[0].id;
  return { feedback_id: state.feedback.proposal.feedback_id, title: 'Synthetic debrief adaptation', actions: [
    {
      type: 'plan_change', scope: 'campaign', statement: 'Add concise trade-off framing to this practice task.', rationale: 'Direct synthetic interviewer feedback requests concision.',
      campaign_id: state.campaign.id, plan_id: state.plan.plan_id, task_ids: [state.plan.tasks[0].id], feedback_entry_ids: [entryId]
    },
    {
      type: 'strategy_change', scope: 'campaign', statement: 'Lead technical answers with the decision and one principal trade-off.', rationale: 'Use the cited direct feedback as a bounded campaign strategy.',
      campaign_id: state.campaign.id, plan_id: null, task_ids: [], feedback_entry_ids: [entryId]
    }
  ] };
}

test('accepts a reviewed adaptation and exposes only accepted effective changes', async t => {
  const state = await fixture(t);
  const proposal = await previewAdaptation(state.feedbackFile, state.planFile, adaptationInput(state), { at: '2026-12-01T04:10:00.000Z' });
  await assert.rejects(decideAdaptation(state.adaptationFile, state.feedbackFile, state.planFile, proposal, 'accepted', 'Synthetic approval.'), /explicit owner confirmation/);
  const result = await decideAdaptation(state.adaptationFile, state.feedbackFile, state.planFile, proposal, 'accepted', 'Synthetic approval.', { confirmed: true, at: '2026-12-01T04:15:00.000Z' });
  assert.equal(result.status, 'accepted');
  assert.equal((await listAcceptedPlanChanges(state.adaptationFile)).length, 1);
  assert.equal((await listAcceptedStrategies(state.adaptationFile)).length, 1);
  assert.equal((await listAdaptations(state.adaptationFile, { status: 'accepted' })).length, 1);
  assert.equal((await decideAdaptation(state.adaptationFile, state.feedbackFile, state.planFile, proposal, 'accepted', 'Synthetic approval.', { confirmed: true, at: '2026-12-01T04:20:00.000Z' })).status, 'already_decided');
});

test('records rejection without changing effective plan or strategy state', async t => {
  const state = await fixture(t);
  const proposal = await previewAdaptation(state.feedbackFile, state.planFile, adaptationInput(state), { at: '2026-12-01T04:10:00.000Z' });
  const result = await decideAdaptation(state.adaptationFile, state.feedbackFile, state.planFile, proposal, 'rejected', 'Keep the current synthetic approach.', { confirmed: true, at: '2026-12-01T04:15:00.000Z' });
  assert.equal(result.status, 'rejected');
  assert.deepEqual(await listAcceptedPlanChanges(state.adaptationFile), []);
  assert.deepEqual(await listAcceptedStrategies(state.adaptationFile), []);
  assert.deepEqual((await listAdaptationAudit(state.adaptationFile)).map(item => item.action), ['adaptation.rejected']);
  await assert.rejects(decideAdaptation(state.adaptationFile, state.feedbackFile, state.planFile, proposal, 'accepted', 'Changed decision.', { confirmed: true, at: '2026-12-01T04:20:00.000Z' }), /different decision/);
});

test('rejects uncited feedback entries and plan tasks outside the reviewed sources', async t => {
  const state = await fixture(t);
  const badEntry = adaptationInput(state); badEntry.actions[0].feedback_entry_ids = ['feedback-entry_00000000-0000-4000-8000-000000000000'];
  await assert.rejects(previewAdaptation(state.feedbackFile, state.planFile, badEntry, { at: '2026-12-01T04:10:00.000Z' }), /outside its approved feedback evidence/);
  const badTask = adaptationInput(state); badTask.actions[0].task_ids = ['task_00000000-0000-4000-8000-000000000000'];
  await assert.rejects(previewAdaptation(state.feedbackFile, state.planFile, badTask, { at: '2026-12-01T04:10:00.000Z' }), /unknown plan task/);
});
