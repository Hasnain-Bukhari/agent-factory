import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { retrieveSelectiveContext } from '../src/selective-retrieval.mjs';
import { initializePracticeRegistry } from '../src/practice.mjs';
import { initializeMockRegistry } from '../src/mocks.mjs';
import { createCampaign, initializeCampaignRegistry, readCampaignRegistry, transitionCampaign } from '../src/campaigns.mjs';
import { createCompetency, initializeCompetencyProfile, readCompetencyProfile } from '../src/competencies.mjs';
import {
  getInterviewFeedback,
  initializeInterviewFeedbackRegistry,
  listInterviewFeedback,
  listInterviewFeedbackAudit,
  previewInterviewFeedback,
  readInterviewFeedbackRegistry,
  saveInterviewFeedback
} from '../src/interview-feedback.mjs';
import {
  getClassifiedFeedbackView,
  initializeFeedbackInferenceRegistry,
  listFeedbackInferenceAudit,
  previewFeedbackInferences,
  saveFeedbackInferences
} from '../src/feedback-inferences.mjs';
import { addRequirement, initializeRequirementRegistry } from '../src/requirements.mjs';

async function fixture(t) {
  const memoryDir = await mkdtemp(path.join(os.tmpdir(), 'interview-preparation-feedback-'));
  t.after(() => rm(memoryDir, { recursive: true, force: true }));
  const competencyFile = await initializeCompetencyProfile(memoryDir);
  const competency = await createCompetency(competencyFile, {
    module: 'behavioral-and-leadership', name: 'Stakeholder communication', aliases: []
  }, { at: '2026-12-02T01:00:00.000Z' });
  const requirementFile = await initializeRequirementRegistry(memoryDir, competencyFile);
  const requirement = await addRequirement(requirementFile, competencyFile, {
    original_text: 'Discuss a synthetic cross-team decision.',
    normalization: { key: 'stakeholder-communication', method: 'owner_supplied', rationale: 'Synthetic mapping.' },
    scope: { company: 'Synthetic Alpha', role: 'Engineering Manager', level: 'Senior', stage: 'Panel' },
    source: {
      kind: 'owner', title: 'Synthetic role note', publisher: 'Synthetic Alpha', locator: null,
      retrieved_at: '2026-12-01T00:00:00.000Z'
    },
    confidence: 'medium',
    freshness: { observed_at: '2026-12-01T00:00:00.000Z', expires_at: '2027-03-01T00:00:00.000Z' },
    competency_ids: [competency.id], uncertainty: 'Synthetic fixture.'
  }, { at: '2026-12-02T01:05:00.000Z' });
  const campaignFile = await initializeCampaignRegistry(memoryDir, competencyFile, requirementFile);
  const campaign = await createCampaign(campaignFile, competencyFile, requirementFile, {
    name: 'Synthetic Alpha process', type: 'single_company', companies: ['Synthetic Alpha'],
    role: 'Engineering Manager', level: 'Senior', requirement_ids: [requirement.id], competency_ids: [competency.id]
  }, { at: '2026-12-02T01:10:00.000Z' });
  await transitionCampaign(campaignFile, competencyFile, requirementFile, campaign.id, 'active', {
    at: '2026-12-02T01:15:00.000Z'
  });
  const feedbackFile = await initializeInterviewFeedbackRegistry(memoryDir);
  return { memoryDir, competencyFile, requirementFile, campaignFile, campaignId: campaign.id, feedbackFile };
}

function input(state) {
  return {
    campaign_id: state.campaignId,
    company: 'Synthetic Alpha',
    interview_at: '2026-12-02T02:00:00.000Z',
    entries: [
      {
        type: 'recollection', raw_text: '  I paused before explaining the trade-off.\nThen I gave a concrete example.  ',
        source: { kind: 'owner_recollection', label: 'Owner post-interview recollection', channel: 'other' },
        observed_at: '2026-12-02T02:30:00.000Z', outcome: null, from_stage: null, to_stage: null
      },
      {
        type: 'direct_feedback', raw_text: 'The interviewer said: "Your example was clear."',
        source: { kind: 'interviewer', label: 'Synthetic panel interviewer', channel: 'verbal' },
        observed_at: '2026-12-02T02:20:00.000Z', outcome: null, from_stage: null, to_stage: null
      },
      {
        type: 'outcome', raw_text: 'Recruiter email says the process is moving forward.',
        source: { kind: 'recruiter', label: 'Synthetic recruiter', channel: 'email' },
        observed_at: '2026-12-02T03:00:00.000Z', outcome: 'advanced', from_stage: null, to_stage: null
      },
      {
        type: 'stage_change', raw_text: 'The next step is a synthetic final conversation.',
        source: { kind: 'recruiter', label: 'Synthetic recruiter', channel: 'email' },
        observed_at: '2026-12-02T03:00:00.000Z', outcome: null, from_stage: 'Panel', to_stage: 'Final conversation'
      }
    ]
  };
}

test('retrieves only recent matching approved feedback excerpts with conservative filters', async t => {
  const state = await fixture(t);
  const proposal = await previewInterviewFeedback(state.campaignFile, state.competencyFile, state.requirementFile, input(state), { at: '2026-12-02T03:10:00.000Z' });
  await saveInterviewFeedback(state.feedbackFile, state.campaignFile, state.competencyFile, state.requirementFile, proposal, { confirmed: true, at: '2026-12-02T03:15:00.000Z' });
  const files = { ...state, practiceFile: await initializePracticeRegistry(state.memoryDir), mockFile: await initializeMockRegistry(state.memoryDir) };
  const options = { query: 'concrete example', at: '2026-12-03T00:00:00.000Z', limits: { files: 6, excerpt_chars: 15 } };
  const result = await retrieveSelectiveContext(files, options);
  assert.equal(result.notes.length, 1);
  assert.equal(result.notes[0].text.length, 15);
  assert.equal((await retrieveSelectiveContext(files, { ...options, query: 'missing term' })).notes.length, 0);
  assert.equal((await retrieveSelectiveContext(files, { ...options, at: '2027-12-03T00:00:00.000Z' })).notes.length, 0);
  assert.equal((await retrieveSelectiveContext(files, { ...options, modules: ['behavioral-and-leadership'] })).notes.length, 0);
  assert.equal((await retrieveSelectiveContext(files, { ...options, stages: ['Panel'] })).notes.length, 0);
});

test('initializes an empty interview-feedback registry', async t => {
  const state = await fixture(t);
  assert.deepEqual((await readInterviewFeedbackRegistry(state.feedbackFile)).records, []);
});

test('previews and confirms immutable typed feedback without mutating other domain state', async t => {
  const state = await fixture(t);
  const beforeCampaigns = await readCampaignRegistry(state.campaignFile, state.competencyFile, state.requirementFile);
  const beforeProfile = await readCompetencyProfile(state.competencyFile);
  const proposal = await previewInterviewFeedback(
    state.campaignFile, state.competencyFile, state.requirementFile, input(state),
    { at: '2026-12-02T03:10:00.000Z' }
  );
  assert.deepEqual(proposal.entries.map(item => item.type), [
    'recollection', 'direct_feedback', 'outcome', 'stage_change'
  ]);
  assert.equal(proposal.entries[0].raw_text, input(state).entries[0].raw_text);
  await assert.rejects(saveInterviewFeedback(
    state.feedbackFile, state.campaignFile, state.competencyFile, state.requirementFile, proposal
  ), /explicit owner confirmation/);
  const saved = await saveInterviewFeedback(
    state.feedbackFile, state.campaignFile, state.competencyFile, state.requirementFile, proposal,
    { confirmed: true, at: '2026-12-02T03:15:00.000Z' }
  );
  assert.equal(saved.status, 'saved');
  assert.equal((await getInterviewFeedback(state.feedbackFile, proposal.feedback_id)).proposal.entries[1].raw_text,
    input(state).entries[1].raw_text);
  assert.equal((await listInterviewFeedback(state.feedbackFile, { entryType: 'stage_change' })).length, 1);
  assert.deepEqual(await readCampaignRegistry(state.campaignFile, state.competencyFile, state.requirementFile), beforeCampaigns);
  assert.deepEqual(await readCompetencyProfile(state.competencyFile), beforeProfile);
  const replay = await saveInterviewFeedback(
    state.feedbackFile, state.campaignFile, state.competencyFile, state.requirementFile, proposal,
    { confirmed: true, at: '2026-12-02T03:20:00.000Z' }
  );
  assert.equal(replay.status, 'already_saved');
  assert.equal((await listInterviewFeedbackAudit(state.feedbackFile)).length, 1);
});

test('enforces source types, company scope, stage semantics, and campaign review version', async t => {
  const state = await fixture(t);
  const badDirect = input(state);
  badDirect.entries = [{
    ...badDirect.entries[1], source: { kind: 'owner_recollection', label: 'Owner', channel: 'verbal' }
  }];
  await assert.rejects(previewInterviewFeedback(
    state.campaignFile, state.competencyFile, state.requirementFile, badDirect,
    { at: '2026-12-02T03:10:00.000Z' }
  ), /interviewer or recruiter/);

  const badStage = input(state);
  badStage.entries = [{ ...badStage.entries[3], to_stage: 'Panel' }];
  await assert.rejects(previewInterviewFeedback(
    state.campaignFile, state.competencyFile, state.requirementFile, badStage,
    { at: '2026-12-02T03:10:00.000Z' }
  ), /must change the stage/);

  const wrongCompany = { ...input(state), company: 'Synthetic Beta' };
  await assert.rejects(previewInterviewFeedback(
    state.campaignFile, state.competencyFile, state.requirementFile, wrongCompany,
    { at: '2026-12-02T03:10:00.000Z' }
  ), /outside the linked campaign/);

  const proposal = await previewInterviewFeedback(
    state.campaignFile, state.competencyFile, state.requirementFile, input(state),
    { at: '2026-12-02T03:10:00.000Z' }
  );
  await transitionCampaign(state.campaignFile, state.competencyFile, state.requirementFile, state.campaignId, 'paused', {
    at: '2026-12-02T03:12:00.000Z'
  });
  await assert.rejects(saveInterviewFeedback(
    state.feedbackFile, state.campaignFile, state.competencyFile, state.requirementFile, proposal,
    { confirmed: true, at: '2026-12-02T03:15:00.000Z' }
  ), /changed after interview feedback review/);
});

test('keeps raw facts, owner recollection, and confirmed agent inference distinct', async t => {
  const state = await fixture(t);
  const classifiedInput = input(state);
  classifiedInput.entries[2].source = {
    kind: 'owner_recollection', label: 'Owner recollection of recruiter outcome', channel: 'other'
  };
  const feedbackProposal = await previewInterviewFeedback(
    state.campaignFile, state.competencyFile, state.requirementFile, classifiedInput,
    { at: '2026-12-02T03:10:00.000Z' }
  );
  await saveInterviewFeedback(
    state.feedbackFile, state.campaignFile, state.competencyFile, state.requirementFile, feedbackProposal,
    { confirmed: true, at: '2026-12-02T03:15:00.000Z' }
  );
  const inferenceFile = await initializeFeedbackInferenceRegistry(state.memoryDir);
  const inferenceProposal = await previewFeedbackInferences(state.feedbackFile, {
    feedback_id: feedbackProposal.feedback_id,
    inferences: [{
      statement: 'The concise example may have improved the clarity of the answer.',
      evidence_refs: [{
        entry_id: feedbackProposal.entries[1].id,
        excerpt: 'Your example was clear.'
      }],
      uncertainty: 'One comment does not establish the cause of the interview outcome.',
      confidence: 'low'
    }]
  }, { at: '2026-12-02T03:20:00.000Z' });
  await assert.rejects(saveFeedbackInferences(
    inferenceFile, state.feedbackFile, inferenceProposal
  ), /explicit owner confirmation/);
  const saved = await saveFeedbackInferences(
    inferenceFile, state.feedbackFile, inferenceProposal,
    { confirmed: true, at: '2026-12-02T03:25:00.000Z' }
  );
  assert.equal(saved.status, 'saved');
  const view = await getClassifiedFeedbackView(state.feedbackFile, inferenceFile, feedbackProposal.feedback_id);
  assert.equal(view.raw_entries.length, 4);
  assert.equal(view.facts.length, 2);
  assert.equal(view.recollections.length, 2);
  assert.equal(view.inferences.length, 1);
  assert.equal(view.inferences[0].classification, 'agent_inference');
  assert.equal(view.raw_entries[0].raw_text, classifiedInput.entries[0].raw_text);
  assert.equal((await saveFeedbackInferences(
    inferenceFile, state.feedbackFile, inferenceProposal,
    { confirmed: true, at: '2026-12-02T03:30:00.000Z' }
  )).status, 'already_saved');
  assert.deepEqual((await listFeedbackInferenceAudit(inferenceFile)).map(item => item.action), [
    'feedback_inference.approved'
  ]);
});

test('rejects inference without an exact citation or explicit uncertainty', async t => {
  const state = await fixture(t);
  const feedbackProposal = await previewInterviewFeedback(
    state.campaignFile, state.competencyFile, state.requirementFile, input(state),
    { at: '2026-12-02T03:10:00.000Z' }
  );
  await saveInterviewFeedback(
    state.feedbackFile, state.campaignFile, state.competencyFile, state.requirementFile, feedbackProposal,
    { confirmed: true, at: '2026-12-02T03:15:00.000Z' }
  );
  await assert.rejects(previewFeedbackInferences(state.feedbackFile, {
    feedback_id: feedbackProposal.feedback_id,
    inferences: [{
      statement: 'Unsupported interpretation.',
      evidence_refs: [{ entry_id: feedbackProposal.entries[1].id, excerpt: 'Words that were never recorded.' }],
      uncertainty: 'Evidence is absent.', confidence: 'low'
    }]
  }, { at: '2026-12-02T03:20:00.000Z' }), /does not match the approved raw feedback/);
  await assert.rejects(previewFeedbackInferences(state.feedbackFile, {
    feedback_id: feedbackProposal.feedback_id,
    inferences: [{
      statement: 'Unbounded interpretation.',
      evidence_refs: [{ entry_id: feedbackProposal.entries[1].id, excerpt: 'Your example was clear.' }],
      uncertainty: '', confidence: 'high'
    }]
  }, { at: '2026-12-02T03:20:00.000Z' }), /uncertainty is invalid/);
});
