import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { retrieveSelectiveContext } from '../src/selective-retrieval.mjs';
import {
  initializeAssessmentRegistry, listAssessmentAudit, listAssessments, previewAssessment, saveAssessment
} from '../src/assessments.mjs';
import {
  initializeAssessmentEvidenceRegistry, listAssessmentEvidence, listAssessmentEvidenceAudit,
  previewAssessmentEvidence, saveAssessmentEvidence
} from '../src/assessment-evidence.mjs';
import { createCampaign, initializeCampaignRegistry, transitionCampaign } from '../src/campaigns.mjs';
import {
  createCompetency, initializeCompetencyProfile, listCompetencyEvidence, updateCompetencyProficiency
} from '../src/competencies.mjs';
import {
  appendMockTurn, completeMock, createRubric, getMockInterviewerView, getMockRubricView,
  initializeMockRegistry, listMockAudit, previewMock, startMock
} from '../src/mocks.mjs';
import { createExercise, initializePracticeRegistry } from '../src/practice.mjs';
import { addRequirement, initializeRequirementRegistry } from '../src/requirements.mjs';

async function fixture(t) {
  const memoryDir = await mkdtemp(path.join(os.tmpdir(), 'interview-preparation-mocks-'));
  t.after(() => rm(memoryDir, { recursive: true, force: true }));
  const competencyFile = await initializeCompetencyProfile(memoryDir);
  const competencies = [
    await createCompetency(competencyFile, { module: 'system-design', name: 'Synthetic design', aliases: [] }, { at: '2026-12-02T05:00:00.000Z' }),
    await createCompetency(competencyFile, { module: 'behavioral-and-leadership', name: 'Synthetic leadership', aliases: [] }, { at: '2026-12-02T05:01:00.000Z' })
  ];
  const requirementFile = await initializeRequirementRegistry(memoryDir, competencyFile);
  const requirements = [];
  for (const [index, competency] of competencies.entries()) {
    requirements.push(await addRequirement(requirementFile, competencyFile, {
      original_text: `Synthetic requirement for ${competency.module}.`,
      normalization: { key: `synthetic-${competency.module}`, method: 'owner_supplied', rationale: 'Synthetic mock fixture.' },
      scope: { company: null, role: 'Senior Engineer', level: 'Senior', stage: 'Mock interview' },
      source: { kind: 'owner', title: 'Synthetic mock requirement', publisher: 'Synthetic owner', locator: null, retrieved_at: '2026-12-02T05:00:00.000Z' },
      confidence: 'high', freshness: { observed_at: '2026-12-02T05:00:00.000Z', expires_at: '2027-03-02T05:00:00.000Z' },
      competency_ids: [competency.id], uncertainty: null
    }, { at: `2026-12-02T05:1${index}:00.000Z` }));
  }
  const campaignFile = await initializeCampaignRegistry(memoryDir, competencyFile, requirementFile);
  const campaign = await createCampaign(campaignFile, competencyFile, requirementFile, {
    name: 'Synthetic mixed mock', type: 'general', companies: [], role: 'Senior Engineer', level: 'Senior',
    requirement_ids: requirements.map(item => item.id), competency_ids: competencies.map(item => item.id)
  }, { at: '2026-12-02T05:20:00.000Z' });
  await transitionCampaign(campaignFile, competencyFile, requirementFile, campaign.id, 'active', { at: '2026-12-02T05:25:00.000Z' });
  const practiceFile = await initializePracticeRegistry(memoryDir);
  const exercises = [];
  for (const [index, competency] of competencies.entries()) {
    exercises.push((await createExercise(practiceFile, campaignFile, competencyFile, requirementFile, {
      idempotency_key: `synthetic-mock-exercise-${index}`, title: `Synthetic ${competency.module} question`, module: competency.module,
      format: index === 0 ? 'design' : 'behavioral', difficulty: 'intermediate', prompt: `Synthetic prompt ${index}.`,
      constraints: [], expected_minutes: 20, campaign_ids: [campaign.id], requirement_ids: [requirements[index].id],
      competency_ids: [competency.id], source: { kind: 'synthetic_fixture', label: 'M4-B synthetic fixture' }
    }, { at: `2026-12-02T05:3${index}:00.000Z` })).exercise);
  }
  return { memoryDir, competencyFile, requirementFile, campaignFile, campaign, competencies, practiceFile, exercises, mockFile: await initializeMockRegistry(memoryDir) };
}

function rubricInput() {
  return {
    idempotency_key: 'synthetic-mixed-rubric-1', name: 'Synthetic mixed mock rubric',
    modules: ['system-design', 'behavioral-and-leadership'],
    scale: { minimum: 1, maximum: 5, anchors: [1, 2, 3, 4, 5].map(score => ({ score, label: `Synthetic anchor ${score}` })) },
    dimensions: [
      { key: 'reasoning', label: 'Reasoning', description: 'Observable synthetic reasoning.', weight: 60, observable_signals: ['States assumptions.'] },
      { key: 'communication', label: 'Communication', description: 'Observable synthetic communication.', weight: 40, observable_signals: ['Explains trade-offs.'] }
    ]
  };
}

function mockInput(state, rubricId, mode = 'full_session', exerciseIndexes = [0, 1]) {
  return {
    title: 'Synthetic mixed mock', mode, role: 'Senior Engineer', seniority: 'Senior', company: null,
    stage: 'Mixed mock', realism: 'standard', duration_minutes: 40, campaign_ids: [state.campaign.id],
    competency_ids: exerciseIndexes.map(index => state.competencies[index].id),
    questions: exerciseIndexes.map((index) => ({
      exercise_id: state.exercises[index].id, interviewer_prompt: `Ask synthetic question ${index}.`,
      follow_up_prompts: [`Synthetic follow-up ${index}.`]
    })),
    interviewer_behavior: {
      tone: 'Professional and neutral.', pacing: 'One question at a time.',
      follow_up_policy: 'Use only configured follow-ups.', clarification_policy: 'Clarify wording without solving.',
      hint_policy: 'Do not provide solution hints.'
    }, rubric_id: rubricId
  };
}

function assessmentInput(state, rubric, session) {
  const candidateTurns = session.turns.filter(turn => turn.speaker === 'candidate');
  const evidence = candidateTurns.map(turn => ({
    record_type: 'mock_candidate_turn', record_id: turn.id, excerpt: turn.content
  }));
  return {
    source_type: 'mock', session_id: session.id, rubric_id: rubric.id,
    dimension_results: [
      { dimension_key: 'reasoning', score: 4, evidence_refs: [evidence[0]], rationale: 'The cited response contains observable synthetic reasoning.', uncertainty: null },
      { dimension_key: 'communication', score: 3, evidence_refs: [evidence[1]], rationale: 'The cited response is observable but brief.', uncertainty: 'The synthetic response is intentionally short.' }
    ],
    findings: [
      { kind: 'strength', statement: 'The first response states a concrete answer.', priority: null, competency_ids: [state.competencies[0].id], evidence_refs: [evidence[0]], uncertainty: null },
      { kind: 'recurring_mistake', statement: 'Both responses omit supporting detail.', priority: null, competency_ids: state.competencies.map(item => item.id), evidence_refs: evidence, uncertainty: 'Only two synthetic observations are available.' },
      { kind: 'feedback', statement: 'Add assumptions and trade-offs to the behavioral response.', priority: 'high', competency_ids: [state.competencies[1].id], evidence_refs: [evidence[1]], uncertainty: null }
    ],
    overall_summary: 'The reviewed mock shows uneven evidence across the two rubric dimensions.',
    global_uncertainties: ['This assessment is based on one short synthetic mock.']
  };
}

test('runs a full mock transcript while keeping interviewer behavior and rubric views separate', async t => {
  const state = await fixture(t); const before = await readFile(state.competencyFile, 'utf8');
  const rubric = (await createRubric(state.mockFile, rubricInput(), { at: '2026-12-02T06:00:00.000Z' })).rubric;
  const proposal = await previewMock(state.mockFile, state.campaignFile, state.competencyFile, state.requirementFile, state.practiceFile, mockInput(state, rubric.id), { at: '2026-12-02T06:10:00.000Z' });
  await assert.rejects(startMock(state.mockFile, state.campaignFile, state.competencyFile, state.requirementFile, state.practiceFile, proposal), /explicit owner confirmation/);
  const started = await startMock(state.mockFile, state.campaignFile, state.competencyFile, state.requirementFile, state.practiceFile, proposal, { confirmed: true, at: '2026-12-02T06:20:00.000Z' });
  const interviewer = await getMockInterviewerView(state.mockFile, started.session.id);
  const rubricView = await getMockRubricView(state.mockFile, started.session.id);
  assert.equal('rubric_id' in interviewer.configuration, false);
  assert.equal('dimensions' in interviewer.configuration, false);
  assert.equal('interviewer_behavior' in rubricView.rubric, false);
  assert.deepEqual(rubricView.rubric.dimensions.map(item => item.key), ['reasoning', 'communication']);
  for (const [index, question] of proposal.questions.entries()) {
    await appendMockTurn(state.mockFile, started.session.id, {
      idempotency_key: `synthetic-interviewer-${index}`, speaker: 'interviewer', question_id: question.id, content: question.interviewer_prompt
    }, { at: `2026-12-02T06:${30 + index * 2}:00.000Z` });
    await appendMockTurn(state.mockFile, started.session.id, {
      idempotency_key: `synthetic-candidate-${index}`, speaker: 'candidate', question_id: question.id, content: `Raw synthetic candidate response ${index}.`
    }, { at: `2026-12-02T06:${31 + index * 2}:00.000Z` });
  }
  const completed = await completeMock(state.mockFile, started.session.id, { at: '2026-12-02T06:40:00.000Z' });
  const context = await retrieveSelectiveContext(state, { at: '2026-12-03T00:00:00.000Z', limits: { files: 5 } });
  assert.ok(context.sessions.some(item => item.id === started.session.id && item.kind === 'mock'));
  assert.ok(!JSON.stringify(context).includes('Raw synthetic candidate response'));
  assert.equal((await retrieveSelectiveContext(state, { at: '2026-12-03T00:00:00.000Z', stages: ['Other'], limits: { files: 5 } })).sessions.length, 0);
  assert.equal(completed.session.status, 'completed');
  assert.equal(completed.session.turns[1].content, 'Raw synthetic candidate response 0.');
  assert.equal(await readFile(state.competencyFile, 'utf8'), before);
  assert.deepEqual((await listMockAudit(state.mockFile)).map(item => item.action), [
    'rubric.created', 'mock.started', 'mock.turn_appended', 'mock.turn_appended',
    'mock.turn_appended', 'mock.turn_appended', 'mock.completed'
  ]);

  const assessmentFile = await initializeAssessmentRegistry(state.memoryDir);
  const input = assessmentInput(state, rubric, completed.session);
  const assessmentProposal = await previewAssessment(state.practiceFile, state.mockFile, input, { at: '2026-12-02T06:50:00.000Z' });
  assert.equal(assessmentProposal.weighted_score, 3.6);
  assert.equal(assessmentProposal.findings.find(item => item.kind === 'recurring_mistake').evidence_refs.length, 2);
  assert.equal(await readFile(state.competencyFile, 'utf8'), before);
  await assert.rejects(saveAssessment(assessmentFile, state.practiceFile, state.mockFile, assessmentProposal), /explicit owner confirmation/);
  const saved = await saveAssessment(assessmentFile, state.practiceFile, state.mockFile, assessmentProposal, { confirmed: true, at: '2026-12-02T06:55:00.000Z' });
  assert.equal(saved.status, 'saved');
  assert.equal((await saveAssessment(assessmentFile, state.practiceFile, state.mockFile, assessmentProposal, { confirmed: true, at: '2026-12-02T06:56:00.000Z' })).status, 'already_saved');
  assert.equal((await listAssessments(assessmentFile, { sourceType: 'mock', sessionId: completed.session.id })).length, 1);
  assert.deepEqual((await listAssessmentAudit(assessmentFile)).map(item => item.action), ['assessment.approved']);
  assert.equal(await readFile(state.competencyFile, 'utf8'), before);

  await assert.rejects(previewAssessment(state.practiceFile, state.mockFile, {
    ...input,
    dimension_results: input.dimension_results.map((item, index) => index === 0
      ? { ...item, evidence_refs: [{ ...item.evidence_refs[0], excerpt: 'Fabricated excerpt.' }] }
      : item)
  }), /does not match the stored raw response/);
  await assert.rejects(previewAssessment(state.practiceFile, state.mockFile, {
    ...input,
    findings: input.findings.map(item => item.kind === 'recurring_mistake'
      ? { ...item, evidence_refs: [item.evidence_refs[0]] }
      : item)
  }), /at least two distinct cited observations/);
  const uncertain = await previewAssessment(state.practiceFile, state.mockFile, {
    ...input,
    dimension_results: input.dimension_results.map((item, index) => index === 0
      ? { ...item, score: null, evidence_refs: [], uncertainty: 'The response is insufficient to score this dimension.' }
      : item)
  });
  assert.equal(uncertain.weighted_score, null);

  const strength = assessmentProposal.findings.find(item => item.kind === 'strength');
  const recurring = assessmentProposal.findings.find(item => item.kind === 'recurring_mistake');
  const evidenceProposal = await previewAssessmentEvidence(assessmentFile, state.competencyFile, {
    assessment_id: assessmentProposal.id,
    selections: [
      { finding_id: strength.id, competency_id: state.competencies[0].id, confidence: 'medium', expires_at: '2027-03-02T06:40:00.000Z' },
      { finding_id: recurring.id, competency_id: state.competencies[1].id, confidence: 'low', expires_at: '2027-03-02T06:40:00.000Z' }
    ]
  }, { at: '2026-12-02T07:00:00.000Z' });
  assert.deepEqual(evidenceProposal.evidence_items.map(item => item.evidence_type), ['mock_performance', 'mock_performance']);
  const evidenceRegistry = await initializeAssessmentEvidenceRegistry(state.memoryDir);
  await assert.rejects(saveAssessmentEvidence(evidenceRegistry, assessmentFile, state.competencyFile, evidenceProposal), /explicit owner confirmation/);
  const evidenceSaved = await saveAssessmentEvidence(evidenceRegistry, assessmentFile, state.competencyFile, evidenceProposal, { confirmed: true, at: '2026-12-02T07:05:00.000Z' });
  assert.equal(evidenceSaved.status, 'saved');
  assert.equal((await saveAssessmentEvidence(evidenceRegistry, assessmentFile, state.competencyFile, evidenceProposal, { confirmed: true, at: '2026-12-02T07:06:00.000Z' })).status, 'already_saved');
  assert.equal((await listAssessmentEvidence(evidenceRegistry, { assessmentId: assessmentProposal.id })).length, 1);
  assert.deepEqual((await listAssessmentEvidenceAudit(evidenceRegistry)).map(item => item.action), ['assessment_evidence.approved']);
  assert.equal((await listCompetencyEvidence(state.competencyFile, { evidenceType: 'mock_performance' })).length, 2);
  const improved = await updateCompetencyProficiency(state.competencyFile, state.competencies[0].id, {
    level: 'evidence_limited', basis_evidence_ids: [evidenceProposal.evidence_items[0].id],
    uncertainty: 'One approved synthetic mock finding.', expires_at: '2027-03-02T06:40:00.000Z'
  }, { confirmed: true, at: '2026-12-02T07:10:00.000Z' });
  assert.equal(improved.proficiency.level, 'evidence_limited');
  await assert.rejects(updateCompetencyProficiency(state.competencyFile, state.competencies[1].id, {
    level: 'evidence_limited', basis_evidence_ids: [evidenceProposal.evidence_items[1].id],
    uncertainty: 'Low-confidence evidence cannot validate improvement.', expires_at: '2027-03-02T06:40:00.000Z'
  }, { confirmed: true, at: '2026-12-02T07:10:00.000Z' }), /requires new observed practice/);
});

test('supports one-question mode and rejects invalid modes, rubric weights, duration, and transcript order', async t => {
  const state = await fixture(t);
  await assert.rejects(createRubric(state.mockFile, {
    ...rubricInput(), idempotency_key: 'invalid-rubric-weight',
    dimensions: [{ key: 'reasoning', label: 'Reasoning', description: 'Synthetic.', weight: 90, observable_signals: ['Reasoning.'] }]
  }), /weights must total 100/);
  const rubric = (await createRubric(state.mockFile, rubricInput())).rubric;
  const one = await previewMock(state.mockFile, state.campaignFile, state.competencyFile, state.requirementFile, state.practiceFile, mockInput(state, rubric.id, 'one_question', [0]));
  const started = await startMock(state.mockFile, state.campaignFile, state.competencyFile, state.requirementFile, state.practiceFile, one, { confirmed: true });
  await assert.rejects(appendMockTurn(state.mockFile, started.session.id, {
    idempotency_key: 'candidate-first', speaker: 'candidate', question_id: one.questions[0].id, content: 'Synthetic candidate response.'
  }), /begin with an interviewer/);
  await appendMockTurn(state.mockFile, started.session.id, {
    idempotency_key: 'valid-interviewer-first', speaker: 'interviewer', question_id: one.questions[0].id, content: 'Synthetic interviewer question.'
  });
  await assert.rejects(previewMock(state.mockFile, state.campaignFile, state.competencyFile, state.requirementFile, state.practiceFile, {
    ...mockInput(state, rubric.id), duration_minutes: 20
  }), /exceed the configured duration/);
  await assert.rejects(previewMock(state.mockFile, state.campaignFile, state.competencyFile, state.requirementFile, state.practiceFile, {
    ...mockInput(state, rubric.id, 'full_session', [0])
  }), /at least two questions/);
});
