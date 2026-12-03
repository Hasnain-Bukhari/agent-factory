import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const runFile = promisify(execFile);
const agentDir = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const cli = path.join(agentDir, 'interview-preparation.mjs');

async function run(memoryDir, args) {
  const result = await runFile(process.execPath, [cli, ...args], {
    cwd: agentDir,
    env: { ...process.env, INTERVIEW_PREPARATION_MEMORY_DIR: memoryDir }
  });
  return JSON.parse(result.stdout);
}

function requirementInput(competencyId, company) {
  return {
    original_text: `Synthetic ${company} API compatibility requirement.`,
    normalization: { key: 'api-compatibility', method: 'owner_supplied', rationale: 'Synthetic shared mapping.' },
    scope: { company, role: 'Backend Engineer', level: 'Senior', stage: 'Technical interview' },
    source: { kind: 'owner', title: `${company} synthetic note`, publisher: company, locator: null, retrieved_at: '2026-12-01T00:00:00.000Z' },
    confidence: 'high',
    freshness: { observed_at: '2026-12-01T00:00:00.000Z', expires_at: '2027-03-01T00:00:00.000Z' },
    competency_ids: [competencyId], uncertainty: null
  };
}

test('planning and diagnostic/mock CLI preserve reviewed proposals, confirmation, and raw responses', async t => {
  const memoryDir = await mkdtemp(path.join(os.tmpdir(), 'interview-preparation-workflow-cli-'));
  t.after(() => rm(memoryDir, { recursive: true, force: true }));
  await run(memoryDir, ['init']);
  assert.equal((await run(memoryDir, ['resource:registry'])).version, 1);
  assert.deepEqual(await run(memoryDir, ['resource:list']), []);
  await assert.rejects(run(memoryDir, ['resource:inspect', '--url', 'https://docs.example.test/guide']), error => {
    assert.match(error.stderr, /explicit owner confirmation/);
    return true;
  });
  const competency = await run(memoryDir, ['competency:create', '--json', JSON.stringify({
    module: 'backend-engineering', name: 'API compatibility', aliases: []
  })]);
  const alpha = await run(memoryDir, ['requirement:add', '--json', JSON.stringify(requirementInput(competency.id, 'Synthetic Alpha'))]);
  const beta = await run(memoryDir, ['requirement:add', '--json', JSON.stringify(requirementInput(competency.id, 'Synthetic Beta'))]);
  const campaign = await run(memoryDir, ['campaign:create', '--json', JSON.stringify({
    name: 'Synthetic combined campaign', type: 'multi_company', companies: ['Synthetic Alpha', 'Synthetic Beta'],
    role: 'Backend Engineer', level: 'Senior', requirement_ids: [alpha.id, beta.id], competency_ids: [competency.id]
  })]);
  for (const [value, prefix] of [[competency.id, 'competency'], [alpha.id, 'requirement'], [beta.id, 'requirement'], [campaign.id, 'campaign']]) {
    assert.match(value, new RegExp(`^${prefix}_[0-9a-f-]{36}$`));
  }
  await run(memoryDir, ['campaign:transition', '--id', campaign.id, '--status', 'active']);
  const proposal = await run(memoryDir, ['plan:preview', '--json', JSON.stringify({
    title: 'Synthetic CLI plan', campaign_ids: [campaign.id],
    window_start: '2026-12-03T08:00:00.000Z', window_end: '2026-12-05T12:00:00.000Z', available_minutes: 180,
    interview_deadlines: [{ campaign_id: campaign.id, deadline: '2026-12-05T10:00:00.000Z', authority: 'owner_confirmed', source_note: 'Synthetic confirmed date.' }],
    learning_preferences: [], assumptions: [], unresolved_risks: [],
    tasks: [{
      key: 'shared-api', title: 'Shared API practice', purpose: 'Create bounded observed practice evidence.',
      module: 'backend-engineering', scope: 'shared', company: null, campaign_ids: [campaign.id],
      requirement_ids: [alpha.id, beta.id], competency_ids: [competency.id], priority: 'critical',
      start_at: '2026-12-03T08:00:00.000Z', due_at: '2026-12-03T10:00:00.000Z', estimated_minutes: 120,
      expected_evidence: 'practice_result', completion_criteria: ['Complete one timed synthetic exercise.'],
      prerequisite_keys: [], deferred_risk: null
    }]
  })]);
  assert.equal((await run(memoryDir, ['plan:list'])).length, 0);
  await assert.rejects(run(memoryDir, ['plan:save', '--json', JSON.stringify(proposal)]), error => {
    assert.match(error.stderr, /explicit owner confirmation/);
    return true;
  });
  const saved = await run(memoryDir, ['plan:save', '--json', JSON.stringify(proposal), '--confirm']);
  assert.match(proposal.id, /^proposal_[0-9a-f-]{36}$/);
  assert.equal(saved.status, 'saved');
  assert.equal((await run(memoryDir, ['plan:view', '--id', proposal.plan_id])).proposal.id, proposal.id);
  assert.equal((await run(memoryDir, ['plan:list'])).length, 1);
  assert.deepEqual((await run(memoryDir, ['plan:audit'])).map(item => item.action), ['plan.approved']);
  assert.equal((await run(memoryDir, ['task-progress:registry'])).version, 1);
  assert.equal((await run(memoryDir, ['schedule:registry'])).version, 1);
  const task = proposal.tasks[0];
  const progress = await run(memoryDir, ['task-progress:record', '--plan', proposal.plan_id, '--task', task.id, '--json', JSON.stringify({
    idempotency_key: 'synthetic-cli-defer-1', status: 'deferred', remaining_minutes: 45, note: 'Synthetic interruption.'
  })]);
  assert.equal(progress.status, 'recorded');
  assert.equal((await run(memoryDir, ['task-progress:list', '--task', task.id])).length, 1);
  assert.equal((await run(memoryDir, ['schedule:view'])).items[0].status, 'deferred');
  const carry = await run(memoryDir, ['schedule:carry-forward:preview', '--json', JSON.stringify({
    title: 'Synthetic CLI carry-forward', window_start: '2026-12-04T08:00:00.000Z',
    window_end: '2026-12-04T10:00:00.000Z', available_minutes: 60,
    adjustments: [{
      task_id: task.id, start_at: '2026-12-04T08:00:00.000Z', due_at: '2026-12-04T09:00:00.000Z',
      remaining_minutes: 45, priority: 'critical', rationale: 'Finish the synthetic exercise.', deferred_risk: null
    }], assumptions: [], unresolved_risks: []
  })]);
  await assert.rejects(run(memoryDir, ['schedule:carry-forward:save', '--json', JSON.stringify(carry)]), error => {
    assert.match(error.stderr, /explicit owner confirmation/);
    return true;
  });
  assert.equal((await run(memoryDir, ['schedule:carry-forward:save', '--json', JSON.stringify(carry), '--confirm'])).status, 'saved');
  assert.equal((await run(memoryDir, ['schedule:carry-forward:list'])).length, 1);
  assert.deepEqual((await run(memoryDir, ['schedule:audit'])).map(item => item.action), [
    'task.progress_recorded', 'schedule.carry_forward_approved'
  ]);
  assert.equal((await run(memoryDir, ['practice:registry'])).version, 1);
  const exercise = (await run(memoryDir, ['exercise:create', '--json', JSON.stringify({
    idempotency_key: 'synthetic-cli-exercise-1', title: 'Synthetic API diagnostic', module: 'backend-engineering',
    format: 'technical_discussion', difficulty: 'intermediate', prompt: 'Explain a synthetic compatibility trade-off.',
    constraints: ['Use only synthetic examples.'], expected_minutes: 15, campaign_ids: [campaign.id],
    requirement_ids: [alpha.id, beta.id], competency_ids: [competency.id],
    source: { kind: 'synthetic_fixture', label: 'CLI synthetic fixture' }
  })])).exercise;
  const diagnostic = await run(memoryDir, ['diagnostic:preview', '--json', JSON.stringify({
    title: 'Synthetic CLI diagnostic', purpose: 'targeted_check', campaign_ids: [campaign.id],
    exercise_ids: [exercise.id], competency_ids: [competency.id], available_minutes: 15,
    instructions: ['Submit a raw response without self-scoring.']
  })]);
  await assert.rejects(run(memoryDir, ['diagnostic:start', '--json', JSON.stringify(diagnostic)]), error => {
    assert.match(error.stderr, /explicit owner confirmation/);
    return true;
  });
  const session = (await run(memoryDir, ['diagnostic:start', '--json', JSON.stringify(diagnostic), '--confirm'])).session;
  await run(memoryDir, ['diagnostic:respond', '--session', session.id, '--json', JSON.stringify({
    idempotency_key: 'synthetic-cli-response-1', exercise_id: exercise.id, raw_response: 'Raw synthetic diagnostic response.'
  })]);
  assert.equal((await run(memoryDir, ['diagnostic:complete', '--session', session.id])).status, 'completed');
  assert.equal((await run(memoryDir, ['diagnostic:view', '--session', session.id])).responses[0].raw_response, 'Raw synthetic diagnostic response.');
  assert.deepEqual((await run(memoryDir, ['practice:audit'])).map(item => item.action), [
    'exercise.created', 'diagnostic.started', 'diagnostic.response_submitted', 'diagnostic.completed'
  ]);
  assert.equal((await run(memoryDir, ['mock:registry'])).version, 1);
  const rubric = (await run(memoryDir, ['rubric:create', '--json', JSON.stringify({
    idempotency_key: 'synthetic-cli-rubric-1', name: 'Synthetic CLI rubric', modules: ['backend-engineering'],
    scale: { minimum: 1, maximum: 5, anchors: [1, 2, 3, 4, 5].map(score => ({ score, label: `Synthetic anchor ${score}` })) },
    dimensions: [{ key: 'reasoning', label: 'Reasoning', description: 'Synthetic observable reasoning.', weight: 100, observable_signals: ['States a trade-off.'] }]
  })])).rubric;
  const mock = await run(memoryDir, ['mock:preview', '--json', JSON.stringify({
    title: 'Synthetic CLI mock', mode: 'one_question', role: 'Backend Engineer', seniority: 'Senior', company: null,
    stage: 'Technical mock', realism: 'standard', duration_minutes: 15, campaign_ids: [campaign.id], competency_ids: [competency.id],
    questions: [{ exercise_id: exercise.id, interviewer_prompt: 'Ask the synthetic API question.', follow_up_prompts: [] }],
    interviewer_behavior: { tone: 'Professional.', pacing: 'One question.', follow_up_policy: 'Configured only.', clarification_policy: 'Clarify wording only.', hint_policy: 'No hints.' },
    rubric_id: rubric.id
  })]);
  const mockSession = (await run(memoryDir, ['mock:start', '--json', JSON.stringify(mock), '--confirm'])).session;
  await run(memoryDir, ['mock:turn', '--session', mockSession.id, '--json', JSON.stringify({
    idempotency_key: 'synthetic-cli-interviewer-turn', speaker: 'interviewer', question_id: mock.questions[0].id, content: mock.questions[0].interviewer_prompt
  })]);
  await run(memoryDir, ['mock:turn', '--session', mockSession.id, '--json', JSON.stringify({
    idempotency_key: 'synthetic-cli-candidate-turn', speaker: 'candidate', question_id: mock.questions[0].id, content: 'Raw synthetic mock response.'
  })]);
  assert.equal((await run(memoryDir, ['mock:complete', '--session', mockSession.id])).status, 'completed');
  const interviewerView = await run(memoryDir, ['mock:interviewer-view', '--session', mockSession.id]);
  assert.equal('rubric_id' in interviewerView.configuration, false);
  assert.equal((await run(memoryDir, ['mock:rubric-view', '--session', mockSession.id])).rubric.id, rubric.id);
  assert.equal((await run(memoryDir, ['assessment:registry'])).version, 1);
  const candidateTurn = interviewerView.turns.find(turn => turn.speaker === 'candidate');
  const assessment = await run(memoryDir, ['assessment:preview', '--json', JSON.stringify({
    source_type: 'mock', session_id: mockSession.id, rubric_id: rubric.id,
    dimension_results: [{
      dimension_key: 'reasoning', score: 4,
      evidence_refs: [{ record_type: 'mock_candidate_turn', record_id: candidateTurn.id, excerpt: 'Raw synthetic mock response.' }],
      rationale: 'The exact cited response is the observable basis for this synthetic score.', uncertainty: 'Only one short response is available.'
    }],
    findings: [{
      kind: 'feedback', statement: 'Add explicit trade-offs to the response.', priority: 'high', competency_ids: [competency.id],
      evidence_refs: [{ record_type: 'mock_candidate_turn', record_id: candidateTurn.id, excerpt: 'Raw synthetic mock response.' }], uncertainty: null
    }],
    overall_summary: 'A bounded assessment of one short synthetic response.',
    global_uncertainties: ['One response cannot demonstrate consistency.']
  })]);
  assert.equal(assessment.weighted_score, 4);
  await assert.rejects(run(memoryDir, ['assessment:save', '--json', JSON.stringify(assessment)]), error => {
    assert.match(error.stderr, /explicit owner confirmation/);
    return true;
  });
  assert.equal((await run(memoryDir, ['assessment:save', '--json', JSON.stringify(assessment), '--confirm'])).status, 'saved');
  assert.equal((await run(memoryDir, ['assessment:list', '--source', 'mock', '--session', mockSession.id])).length, 1);
  assert.equal((await run(memoryDir, ['assessment:view', '--id', assessment.id])).proposal.id, assessment.id);
  assert.deepEqual((await run(memoryDir, ['assessment:audit'])).map(item => item.action), ['assessment.approved']);
  assert.equal((await run(memoryDir, ['assessment:evidence:registry'])).version, 1);
  const evidenceProposal = await run(memoryDir, ['assessment:evidence:preview', '--json', JSON.stringify({
    assessment_id: assessment.id,
    selections: [{
      finding_id: assessment.findings[0].id, competency_id: competency.id,
      confidence: 'medium', expires_at: '2027-03-02T00:00:00.000Z'
    }]
  })]);
  await assert.rejects(run(memoryDir, ['assessment:evidence:save', '--json', JSON.stringify(evidenceProposal)]), error => {
    assert.match(error.stderr, /explicit owner confirmation/);
    return true;
  });
  assert.equal((await run(memoryDir, ['assessment:evidence:save', '--json', JSON.stringify(evidenceProposal), '--confirm'])).status, 'saved');
  assert.equal((await run(memoryDir, ['assessment:evidence:list', '--assessment', assessment.id])).length, 1);
  assert.deepEqual((await run(memoryDir, ['assessment:evidence:audit'])).map(item => item.action), ['assessment_evidence.approved']);
  const projectedEvidence = evidenceProposal.evidence_items[0];
  assert.match(mockSession.id, /^mock-session_[0-9a-f-]{36}$/);
  assert.match(projectedEvidence.id, /^evidence_[0-9a-f-]{36}$/);
  const proficiency = await run(memoryDir, ['competency:proficiency', '--id', competency.id, '--json', JSON.stringify({
    level: 'evidence_limited', basis_evidence_ids: [projectedEvidence.id],
    uncertainty: 'One approved synthetic mock assessment.', expires_at: projectedEvidence.expires_at
  }), '--confirm']);
  assert.equal(proficiency.proficiency.level, 'evidence_limited');
  assert.equal((await run(memoryDir, ['feedback:registry'])).version, 1);
  const feedback = await run(memoryDir, ['feedback:preview', '--json', JSON.stringify({
    campaign_id: campaign.id, company: 'Synthetic Alpha', interview_at: '2026-12-01T10:00:00.000Z',
    entries: [{
      type: 'stage_change', raw_text: 'Synthetic recruiter reported a final conversation next.',
      source: { kind: 'recruiter', label: 'Synthetic recruiter', channel: 'email' },
      observed_at: '2026-12-01T11:00:00.000Z', outcome: null,
      from_stage: 'Technical interview', to_stage: 'Final conversation'
    }]
  })]);
  assert.match(feedback.feedback_id, /^feedback_[0-9a-f-]{36}$/);
  await assert.rejects(run(memoryDir, ['feedback:save', '--json', JSON.stringify(feedback)]), error => {
    assert.match(error.stderr, /explicit owner confirmation/);
    return true;
  });
  assert.equal((await run(memoryDir, ['feedback:save', '--json', JSON.stringify(feedback), '--confirm'])).status, 'saved');
  assert.equal((await run(memoryDir, ['feedback:list', '--campaign', campaign.id, '--type', 'stage_change'])).length, 1);
  assert.equal((await run(memoryDir, ['feedback:view', '--id', feedback.feedback_id])).proposal.company, 'Synthetic Alpha');
  assert.deepEqual((await run(memoryDir, ['feedback:audit'])).map(item => item.action), ['interview_feedback.approved']);
  assert.equal((await run(memoryDir, ['feedback:inference:registry'])).version, 1);
  const inference = await run(memoryDir, ['feedback:inference:preview', '--json', JSON.stringify({
    feedback_id: feedback.feedback_id,
    inferences: [{
      statement: 'The reported next stage may require additional final-conversation preparation.',
      evidence_refs: [{
        entry_id: feedback.entries[0].id,
        excerpt: 'final conversation next'
      }],
      uncertainty: 'The entry does not describe the final conversation format.',
      confidence: 'medium'
    }]
  })]);
  await assert.rejects(run(memoryDir, ['feedback:inference:save', '--json', JSON.stringify(inference)]), error => {
    assert.match(error.stderr, /explicit owner confirmation/);
    return true;
  });
  assert.equal((await run(memoryDir, ['feedback:inference:save', '--json', JSON.stringify(inference), '--confirm'])).status, 'saved');
  assert.equal((await run(memoryDir, ['feedback:inference:list', '--feedback', feedback.feedback_id])).length, 1);
  const classified = await run(memoryDir, ['feedback:classified-view', '--id', feedback.feedback_id]);
  assert.equal(classified.raw_entries.length, 1);
  assert.equal(classified.facts.length, 1);
  assert.deepEqual(classified.recollections, []);
  assert.equal(classified.inferences[0].classification, 'agent_inference');
  assert.deepEqual((await run(memoryDir, ['feedback:inference:audit'])).map(item => item.action), ['feedback_inference.approved']);
  assert.equal((await run(memoryDir, ['adaptation:registry'])).version, 1);
  const adaptationInput = {
    feedback_id: feedback.feedback_id, title: 'Synthetic CLI adaptation', actions: [{
      type: 'plan_change', scope: 'campaign', statement: 'Emphasize the reported final-stage format in this task.',
      rationale: 'The exact cited stage-change entry is the bounded basis.', campaign_id: campaign.id,
      plan_id: proposal.plan_id, task_ids: [proposal.tasks[0].id], feedback_entry_ids: [feedback.entries[0].id]
    }]
  };
  const rejectedAdaptation = await run(memoryDir, ['adaptation:preview', '--json', JSON.stringify(adaptationInput)]);
  await run(memoryDir, ['adaptation:decide', '--decision', 'rejected', '--reason', 'Keep current task unchanged.', '--json', JSON.stringify(rejectedAdaptation), '--confirm']);
  assert.deepEqual(await run(memoryDir, ['adaptation:plan-changes']), []);
  const acceptedAdaptation = await run(memoryDir, ['adaptation:preview', '--json', JSON.stringify(adaptationInput)]);
  await assert.rejects(run(memoryDir, ['adaptation:decide', '--decision', 'accepted', '--reason', 'Apply reviewed overlay.', '--json', JSON.stringify(acceptedAdaptation)]), error => {
    assert.match(error.stderr, /explicit owner confirmation/);
    return true;
  });
  await run(memoryDir, ['adaptation:decide', '--decision', 'accepted', '--reason', 'Apply reviewed overlay.', '--json', JSON.stringify(acceptedAdaptation), '--confirm']);
  assert.equal((await run(memoryDir, ['adaptation:plan-changes'])).length, 1);
  assert.equal((await run(memoryDir, ['adaptation:list', '--status', 'rejected', '--feedback', feedback.feedback_id])).length, 1);
  assert.deepEqual((await run(memoryDir, ['adaptation:audit'])).map(item => item.action), ['adaptation.rejected', 'adaptation.accepted']);
  const context = await run(memoryDir, ['context:retrieve', '--json', JSON.stringify({
    campaign_id: campaign.id, query: 'final conversation', at: '2027-01-01T00:00:00.000Z',
    limits: { files: 7, records: 40, excerpt_chars: 100, age_days: 60 }
  })]);
  assert.equal(context.campaign.id, campaign.id);
  assert.ok(context.requirements.some(item => item.id === alpha.id));
  assert.ok(context.sessions.some(item => item.id === mockSession.id));
  assert.ok(context.notes.some(item => item.id === feedback.entries[0].id));
  assert.ok(!JSON.stringify(context).includes('Raw synthetic mock response.'));
});
