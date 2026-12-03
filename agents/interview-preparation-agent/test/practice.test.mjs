import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { retrieveSelectiveContext } from '../src/selective-retrieval.mjs';
import { initializeAssessmentRegistry, previewAssessment, saveAssessment } from '../src/assessments.mjs';
import {
  initializeAssessmentEvidenceRegistry, previewAssessmentEvidence, saveAssessmentEvidence
} from '../src/assessment-evidence.mjs';
import { createCampaign, initializeCampaignRegistry, transitionCampaign } from '../src/campaigns.mjs';
import {
  createCompetency, initializeCompetencyProfile, PREPARATION_MODULES, updateCompetencyProficiency
} from '../src/competencies.mjs';
import { createRubric, initializeMockRegistry } from '../src/mocks.mjs';
import {
  completeDiagnostic, createExercise, initializePracticeRegistry, listPracticeAudit, previewDiagnostic,
  readPracticeRegistry, startDiagnostic, submitDiagnosticResponse
} from '../src/practice.mjs';
import { addRequirement, initializeRequirementRegistry } from '../src/requirements.mjs';

const FORMAT = Object.freeze({
  'coding-and-dsa': 'coding', 'system-design': 'design', 'backend-engineering': 'troubleshooting',
  'distributed-systems': 'design', 'cloud-and-platform': 'troubleshooting',
  'ai-and-agentic-engineering': 'technical_discussion', 'behavioral-and-leadership': 'behavioral',
  'languages-and-frameworks': 'coding'
});

async function fixture(t) {
  const memoryDir = await mkdtemp(path.join(os.tmpdir(), 'interview-preparation-practice-'));
  t.after(() => rm(memoryDir, { recursive: true, force: true }));
  const competencyFile = await initializeCompetencyProfile(memoryDir);
  const competencies = [];
  for (const [index, module] of PREPARATION_MODULES.entries()) {
    competencies.push(await createCompetency(competencyFile, {
      module, name: `Synthetic ${module} competency`, aliases: []
    }, { at: `2026-12-02T05:${String(index).padStart(2, '0')}:00.000Z` }));
  }
  const requirementFile = await initializeRequirementRegistry(memoryDir, competencyFile);
  const requirements = [];
  for (const [index, competency] of competencies.entries()) {
    requirements.push(await addRequirement(requirementFile, competencyFile, {
      original_text: `Demonstrate synthetic ${competency.module} reasoning.`,
      normalization: { key: `synthetic-${competency.module}`, method: 'owner_supplied', rationale: 'Synthetic module fixture.' },
      scope: { company: null, role: 'Senior Engineer', level: 'Senior', stage: 'Technical interview' },
      source: { kind: 'owner', title: 'Synthetic diagnostic requirement', publisher: 'Synthetic owner', locator: null, retrieved_at: '2026-12-02T05:00:00.000Z' },
      confidence: 'high', freshness: { observed_at: '2026-12-02T05:00:00.000Z', expires_at: '2027-03-02T05:00:00.000Z' },
      competency_ids: [competency.id], uncertainty: null
    }, { at: `2026-12-02T06:${String(index).padStart(2, '0')}:00.000Z` }));
  }
  const campaignFile = await initializeCampaignRegistry(memoryDir, competencyFile, requirementFile);
  const campaign = await createCampaign(campaignFile, competencyFile, requirementFile, {
    name: 'Synthetic all-module readiness', type: 'general', companies: [], role: 'Senior Engineer', level: 'Senior',
    requirement_ids: requirements.map(item => item.id), competency_ids: competencies.map(item => item.id)
  }, { at: '2026-12-02T07:00:00.000Z' });
  await transitionCampaign(campaignFile, competencyFile, requirementFile, campaign.id, 'active', { at: '2026-12-02T07:10:00.000Z' });
  const practiceFile = await initializePracticeRegistry(memoryDir);
  return { memoryDir, competencyFile, requirementFile, campaignFile, campaign, competencies, requirements, practiceFile };
}

test('supports every preparation module independently and in one bounded diagnostic without creating evidence', async t => {
  const state = await fixture(t);
  const beforeCompetencies = await readFile(state.competencyFile, 'utf8');
  const exercises = [];
  for (const [index, competency] of state.competencies.entries()) {
    const result = await createExercise(state.practiceFile, state.campaignFile, state.competencyFile, state.requirementFile, {
      idempotency_key: `synthetic-exercise-${index}`, title: `Synthetic ${competency.module} exercise`, module: competency.module,
      format: FORMAT[competency.module], difficulty: 'intermediate', prompt: `Provide a raw synthetic response for ${competency.module}.`,
      constraints: ['Do not use real interview material.'], expected_minutes: 10, campaign_ids: [state.campaign.id],
      requirement_ids: [state.requirements[index].id], competency_ids: [competency.id],
      source: { kind: 'synthetic_fixture', label: 'Practice synthetic fixture' }
    }, { at: `2026-12-02T08:${String(index).padStart(2, '0')}:00.000Z` });
    exercises.push(result.exercise);
  }
  assert.deepEqual(exercises.map(item => item.module), PREPARATION_MODULES);
  await assert.rejects(createExercise(state.practiceFile, state.campaignFile, state.competencyFile, state.requirementFile, {
    idempotency_key: 'invalid-behavioral-coding', title: 'Invalid format', module: 'behavioral-and-leadership',
    format: 'coding', difficulty: 'intermediate', prompt: 'Invalid synthetic prompt.', constraints: [], expected_minutes: 10,
    campaign_ids: [state.campaign.id], requirement_ids: [state.requirements[6].id], competency_ids: [state.competencies[6].id],
    source: { kind: 'synthetic_fixture', label: 'Invalid fixture' }
  }), /format does not match/);
  const proposal = await previewDiagnostic(state.practiceFile, state.campaignFile, state.competencyFile, state.requirementFile, {
    title: 'Synthetic all-module baseline', purpose: 'initial_baseline', campaign_ids: [state.campaign.id],
    exercise_ids: exercises.map(item => item.id), competency_ids: state.competencies.map(item => item.id),
    available_minutes: 80, instructions: ['Submit raw answers without self-scoring.']
  }, { at: '2026-12-02T09:00:00.000Z' });
  assert.equal((await readPracticeRegistry(state.practiceFile)).sessions.length, 0);
  await assert.rejects(startDiagnostic(state.practiceFile, state.campaignFile, state.competencyFile, state.requirementFile, proposal), /explicit owner confirmation/);
  const started = await startDiagnostic(state.practiceFile, state.campaignFile, state.competencyFile, state.requirementFile, proposal, {
    confirmed: true, at: '2026-12-02T09:10:00.000Z'
  });
  await assert.rejects(completeDiagnostic(state.practiceFile, started.session.id), /Every diagnostic exercise requires/);
  for (const [index, exercise] of exercises.entries()) {
    const input = { idempotency_key: `synthetic-response-${index}`, exercise_id: exercise.id, raw_response: `Raw synthetic response ${index}.` };
    const first = await submitDiagnosticResponse(state.practiceFile, started.session.id, input, { at: `2026-12-02T09:${20 + index}:00.000Z` });
    assert.equal(first.status, 'submitted');
    if (index === 0) assert.equal((await submitDiagnosticResponse(state.practiceFile, started.session.id, input)).status, 'already_submitted');
  }
  const completed = await completeDiagnostic(state.practiceFile, started.session.id, { at: '2026-12-02T10:00:00.000Z' });
  const retrieved = await retrieveSelectiveContext(state, { at: '2026-12-03T00:00:00.000Z', modules: ['coding-and-dsa'], limits: { files: 4 } });
  assert.equal(retrieved.sessions[0].id, started.session.id);
  assert.ok(!JSON.stringify(retrieved).includes('Raw synthetic response'));
  assert.equal((await retrieveSelectiveContext(state, { at: '2027-12-03T00:00:00.000Z', limits: { files: 4 } })).sessions.length, 0);
  assert.equal((await retrieveSelectiveContext(state, { at: '2026-12-03T00:00:00.000Z', stages: ['Other'], limits: { files: 4 } })).sessions.length, 0);
  assert.equal(completed.session.responses.length, 8);
  assert.deepEqual(Object.keys(completed.session.responses[0]).sort(), ['exercise_id', 'id', 'idempotency_key', 'raw_response', 'submitted_at']);
  assert.equal(await readFile(state.competencyFile, 'utf8'), beforeCompetencies);
  assert.deepEqual((await listPracticeAudit(state.practiceFile)).map(item => item.action), [
    ...Array(8).fill('exercise.created'), 'diagnostic.started', ...Array(8).fill('diagnostic.response_submitted'), 'diagnostic.completed'
  ]);

  const mockFile = await initializeMockRegistry(state.memoryDir);
  const rubric = (await createRubric(mockFile, {
    idempotency_key: 'synthetic-diagnostic-rubric', name: 'Synthetic diagnostic rubric', modules: PREPARATION_MODULES,
    scale: { minimum: 1, maximum: 5, anchors: [1, 2, 3, 4, 5].map(score => ({ score, label: `Synthetic anchor ${score}` })) },
    dimensions: [{ key: 'reasoning', label: 'Reasoning', description: 'Observable reasoning in raw responses.', weight: 100, observable_signals: ['Provides a concrete response.'] }]
  }, { at: '2026-12-02T10:05:00.000Z' })).rubric;
  const firstResponse = completed.session.responses[0];
  const assessment = await previewAssessment(state.practiceFile, mockFile, {
    source_type: 'diagnostic', session_id: completed.session.id, rubric_id: rubric.id,
    dimension_results: [{
      dimension_key: 'reasoning', score: 3,
      evidence_refs: [{ record_type: 'diagnostic_response', record_id: firstResponse.id, excerpt: firstResponse.raw_response }],
      rationale: 'The exact response provides bounded observable evidence.', uncertainty: 'Only one response is cited for this broad dimension.'
    }],
    findings: [{
      kind: 'feedback', statement: 'Add supporting detail to the first response.', priority: 'medium',
      competency_ids: [state.competencies[0].id],
      evidence_refs: [{ record_type: 'diagnostic_response', record_id: firstResponse.id, excerpt: firstResponse.raw_response }], uncertainty: null
    }],
    overall_summary: 'A bounded synthetic diagnostic assessment.', global_uncertainties: ['The rubric spans several modules.']
  }, { at: '2026-12-02T10:10:00.000Z' });
  assert.equal(assessment.source.type, 'diagnostic');
  const assessmentFile = await initializeAssessmentRegistry(state.memoryDir);
  await saveAssessment(assessmentFile, state.practiceFile, mockFile, assessment, { confirmed: true, at: '2026-12-02T10:15:00.000Z' });
  assert.equal(await readFile(state.competencyFile, 'utf8'), beforeCompetencies);
  const evidenceProposal = await previewAssessmentEvidence(assessmentFile, state.competencyFile, {
    assessment_id: assessment.id,
    selections: [{ finding_id: assessment.findings[0].id, competency_id: state.competencies[0].id, confidence: 'medium', expires_at: '2027-03-02T10:00:00.000Z' }]
  }, { at: '2026-12-02T10:20:00.000Z' });
  assert.equal(evidenceProposal.evidence_items[0].evidence_type, 'practice_result');
  const evidenceRegistry = await initializeAssessmentEvidenceRegistry(state.memoryDir);
  await saveAssessmentEvidence(evidenceRegistry, assessmentFile, state.competencyFile, evidenceProposal, { confirmed: true, at: '2026-12-02T10:25:00.000Z' });
  const proficiency = await updateCompetencyProficiency(state.competencyFile, state.competencies[0].id, {
    level: 'evidence_limited', basis_evidence_ids: [evidenceProposal.evidence_items[0].id],
    uncertainty: 'One approved synthetic diagnostic finding.', expires_at: evidenceProposal.evidence_items[0].expires_at
  }, { confirmed: true, at: '2026-12-02T10:30:00.000Z' });
  assert.equal(proficiency.proficiency.level, 'evidence_limited');
});

test('rejects an over-budget diagnostic before persistence', async t => {
  const state = await fixture(t);
  const competency = state.competencies[0];
  const exercise = (await createExercise(state.practiceFile, state.campaignFile, state.competencyFile, state.requirementFile, {
    idempotency_key: 'synthetic-over-budget', title: 'Long synthetic exercise', module: competency.module, format: FORMAT[competency.module],
    difficulty: 'advanced', prompt: 'Complete a long synthetic exercise.', constraints: [], expected_minutes: 60,
    campaign_ids: [state.campaign.id], requirement_ids: [state.requirements[0].id], competency_ids: [competency.id],
    source: { kind: 'synthetic_fixture', label: 'Practice synthetic fixture' }
  })).exercise;
  await assert.rejects(previewDiagnostic(state.practiceFile, state.campaignFile, state.competencyFile, state.requirementFile, {
    title: 'Over-budget diagnostic', purpose: 'targeted_check', campaign_ids: [state.campaign.id], exercise_ids: [exercise.id],
    competency_ids: [competency.id], available_minutes: 30, instructions: []
  }), /exceed available time/);
  assert.equal((await readPracticeRegistry(state.practiceFile)).sessions.length, 0);
});
