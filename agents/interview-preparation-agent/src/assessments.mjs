import path from 'node:path';
import { createHash } from 'node:crypto';
import { appendJsonl, createStableId, readJson, readJsonl, updateJson, writeJson } from './storage.mjs';
import { readMockRegistry } from './mocks.mjs';
import { readPracticeRegistry } from './practice.mjs';

const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}';
const ID = Object.freeze({
  assessment: new RegExp(`^assessment_${UUID}$`), finding: new RegExp(`^finding_${UUID}$`),
  rubric: new RegExp(`^rubric_${UUID}$`), competency: new RegExp(`^competency_${UUID}$`),
  diagnosticSession: new RegExp(`^session_${UUID}$`), mockSession: new RegExp(`^mock-session_${UUID}$`),
  response: new RegExp(`^response_${UUID}$`), mockTurn: new RegExp(`^mock-turn_${UUID}$`), audit: new RegExp(`^audit_${UUID}$`)
});
const SOURCE_TYPES = new Set(['diagnostic', 'mock']);
const RECORD_TYPES = new Set(['diagnostic_response', 'mock_candidate_turn']);
const FINDING_KINDS = new Set(['strength', 'recurring_mistake', 'feedback']);
const PRIORITIES = new Set(['high', 'medium', 'low']);
const DIMENSION_KEY = /^[a-z0-9]+(?:_[a-z0-9]+)*$/;

function object(value, label) { if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`${label} must be an object.`); return value; }
function exact(value, fields, label) { const actual = Object.keys(value).sort(); const expected = [...fields].sort(); if (actual.length !== expected.length || actual.some((key, index) => key !== expected[index])) throw new Error(`${label} contains unsupported or missing fields.`); }
function text(value, label, maximum, nullable = false) { if (nullable && value === null) return null; if (typeof value !== 'string') throw new Error(`${label} must be text.`); const normalized = value.trim(); if (!normalized || normalized.length > maximum || /\p{C}/u.test(normalized)) throw new Error(`${label} is invalid.`); return normalized; }
function timestamp(value, label) { if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T/.test(value) || !Number.isFinite(Date.parse(value))) throw new Error(`${label} must be an ISO date-time.`); return value; }
function eventTime(value = new Date()) { return timestamp(value instanceof Date ? value.toISOString() : value, 'Mutation time'); }
function stable(value, kind, label) { if (typeof value !== 'string' || !ID[kind].test(value)) throw new Error(`${label} is invalid.`); return value; }
function unique(values, label) { if (new Set(values).size !== values.length) throw new Error(`${label} must not contain duplicates.`); }
function ids(value, kind, label, minimum = 1) { if (!Array.isArray(value) || value.length < minimum || value.length > 100) throw new Error(`${label} are invalid.`); value.forEach(item => stable(item, kind, `${label} item`)); unique(value, label); return structuredClone(value); }
function strings(value, label, maximum = 50) { if (!Array.isArray(value) || value.length > maximum) throw new Error(`${label} are invalid.`); const result = value.map((item, index) => text(item, `${label} item ${index + 1}`, 2000)); unique(result, label); return result; }
function same(left, right) { return JSON.stringify(left) === JSON.stringify(right); }
function digest(value) { return createHash('sha256').update(JSON.stringify(value)).digest('hex'); }

function validateEvidenceRef(value) {
  object(value, 'Assessment evidence reference'); exact(value, ['record_type', 'record_id', 'excerpt'], 'Assessment evidence reference');
  if (!RECORD_TYPES.has(value.record_type)) throw new Error('Assessment evidence record type is invalid.');
  stable(value.record_id, value.record_type === 'diagnostic_response' ? 'response' : 'mockTurn', 'Assessment evidence record ID');
  text(value.excerpt, 'Assessment evidence excerpt', 1000); return structuredClone(value);
}

function validateDimensionResult(value) {
  object(value, 'Assessment dimension result'); exact(value, ['dimension_key', 'score', 'evidence_refs', 'rationale', 'uncertainty'], 'Assessment dimension result');
  if (typeof value.dimension_key !== 'string' || !DIMENSION_KEY.test(value.dimension_key) || value.dimension_key.length > 100) throw new Error('Assessment dimension key is invalid.');
  if (value.score !== null && (!Number.isSafeInteger(value.score) || value.score < 1 || value.score > 5)) throw new Error('Assessment dimension score is invalid.');
  if (!Array.isArray(value.evidence_refs) || value.evidence_refs.length > 50) throw new Error('Assessment dimension evidence references are invalid.'); const refs = value.evidence_refs.map(validateEvidenceRef);
  if (value.score !== null && !refs.length) throw new Error('Scored assessment dimensions require cited evidence.');
  text(value.rationale, 'Assessment dimension rationale', 4000); text(value.uncertainty, 'Assessment dimension uncertainty', 2000, true);
  if (value.score === null && value.uncertainty === null) throw new Error('Unscored assessment dimensions require uncertainty.');
  return structuredClone(value);
}

function validateFinding(value) {
  object(value, 'Assessment finding'); exact(value, ['id', 'kind', 'statement', 'priority', 'competency_ids', 'evidence_refs', 'uncertainty'], 'Assessment finding');
  stable(value.id, 'finding', 'Assessment finding ID'); if (!FINDING_KINDS.has(value.kind)) throw new Error('Assessment finding kind is invalid.');
  text(value.statement, 'Assessment finding statement', 4000); if (value.priority !== null && !PRIORITIES.has(value.priority)) throw new Error('Assessment finding priority is invalid.');
  if (value.kind === 'feedback' && value.priority === null) throw new Error('Feedback findings require priority.'); if (value.kind !== 'feedback' && value.priority !== null) throw new Error('Only feedback findings can have priority.');
  ids(value.competency_ids, 'competency', 'Assessment finding competency IDs');
  if (!Array.isArray(value.evidence_refs) || !value.evidence_refs.length || value.evidence_refs.length > 50) throw new Error('Assessment findings require cited evidence.'); value.evidence_refs.map(validateEvidenceRef);
  text(value.uncertainty, 'Assessment finding uncertainty', 2000, true); return structuredClone(value);
}

function validateSource(value) {
  object(value, 'Assessment source'); exact(value, ['type', 'session_id', 'content_digest', 'completed_at'], 'Assessment source');
  if (!SOURCE_TYPES.has(value.type)) throw new Error('Assessment source type is invalid.'); stable(value.session_id, value.type === 'diagnostic' ? 'diagnosticSession' : 'mockSession', 'Assessment source session ID');
  if (typeof value.content_digest !== 'string' || !/^[0-9a-f]{64}$/.test(value.content_digest)) throw new Error('Assessment source digest is invalid.'); timestamp(value.completed_at, 'Assessment source completed_at'); return structuredClone(value);
}

export function validateAssessmentProposal(value) {
  object(value, 'Assessment proposal');
  exact(value, ['schema_version', 'id', 'source', 'rubric_id', 'rubric_created_at', 'competency_ids', 'dimension_results', 'weighted_score', 'findings', 'overall_summary', 'global_uncertainties', 'created_at'], 'Assessment proposal');
  if (value.schema_version !== 1) throw new Error('Unsupported assessment proposal version.'); stable(value.id, 'assessment', 'Assessment proposal ID'); validateSource(value.source);
  stable(value.rubric_id, 'rubric', 'Assessment rubric ID'); timestamp(value.rubric_created_at, 'Assessment rubric created_at'); ids(value.competency_ids, 'competency', 'Assessment competency IDs');
  if (!Array.isArray(value.dimension_results) || !value.dimension_results.length || value.dimension_results.length > 20) throw new Error('Assessment dimension results are invalid.'); const results = value.dimension_results.map(validateDimensionResult); unique(results.map(item => item.dimension_key), 'Assessment dimension keys');
  if (value.weighted_score !== null && (typeof value.weighted_score !== 'number' || !Number.isFinite(value.weighted_score) || value.weighted_score < 1 || value.weighted_score > 5)) throw new Error('Assessment weighted score is invalid.');
  if (!Array.isArray(value.findings) || value.findings.length > 100) throw new Error('Assessment findings are invalid.'); const findings = value.findings.map(validateFinding); unique(findings.map(item => item.id), 'Assessment finding IDs');
  text(value.overall_summary, 'Assessment overall summary', 6000); strings(value.global_uncertainties, 'Assessment global uncertainties', 50); timestamp(value.created_at, 'Assessment created_at'); return structuredClone(value);
}

function validateRecord(value) { object(value, 'Assessment record'); exact(value, ['proposal', 'status', 'approved_at'], 'Assessment record'); const proposal = validateAssessmentProposal(value.proposal); if (value.status !== 'approved') throw new Error('Assessment record status is invalid.'); const approvedAt = timestamp(value.approved_at, 'Assessment approved_at'); if (Date.parse(approvedAt) < Date.parse(proposal.created_at)) throw new Error('Assessment approval cannot precede its proposal.'); return { proposal, status: 'approved', approved_at: approvedAt }; }
export function validateAssessmentRegistry(value) { object(value, 'Assessment registry'); exact(value, ['version', 'assessments', 'updated_at'], 'Assessment registry'); if (value.version !== 1 || !Array.isArray(value.assessments)) throw new Error('Unsupported assessment registry version.'); const assessments = value.assessments.map(validateRecord); unique(assessments.map(item => item.proposal.id), 'Assessment IDs'); timestamp(value.updated_at, 'Assessment registry updated_at'); return { version: 1, assessments, updated_at: value.updated_at }; }
export const defaultAssessmentRegistry = () => ({ version: 1, assessments: [], updated_at: new Date().toISOString() });
export const assessmentRegistryFile = memoryDir => path.join(memoryDir, 'assessments.json');
export const assessmentAuditFile = memoryDir => path.join(memoryDir, 'assessment-audit.jsonl');
export async function initializeAssessmentRegistry(memoryDir) { const file = assessmentRegistryFile(memoryDir); const current = await readJson(file, null); if (current === null) await writeJson(file, defaultAssessmentRegistry()); else validateAssessmentRegistry(current); return file; }
export async function readAssessmentRegistry(file) { return validateAssessmentRegistry(await readJson(file)); }

function sourceState(sourceType, sessionId, practice, mocks) {
  if (sourceType === 'diagnostic') {
    stable(sessionId, 'diagnosticSession', 'Diagnostic assessment session ID'); const session = practice.sessions.find(item => item.id === sessionId); if (!session || session.status !== 'completed') throw new Error('Assessments require a completed diagnostic session.');
    const exercises = new Map(practice.exercises.map(item => [item.id, item]));
    const selectedExercises = session.proposal.exercise_ids.map(exerciseId => {
      const exercise = exercises.get(exerciseId); if (!exercise) throw new Error('Diagnostic assessment references an unavailable exercise.'); return exercise;
    });
    const exerciseById = new Map(selectedExercises.map(item => [item.id, item]));
    const records = new Map(session.responses.map(response => [response.id, { type: 'diagnostic_response', content: response.raw_response, competency_ids: exerciseById.get(response.exercise_id).competency_ids }]));
    return { session, records, modules: [...new Set(selectedExercises.map(item => item.module))], competency_ids: session.proposal.competency_ids, completed_at: session.completed_at, content: session.responses };
  }
  stable(sessionId, 'mockSession', 'Mock assessment session ID'); const session = mocks.sessions.find(item => item.id === sessionId); if (!session || session.status !== 'completed') throw new Error('Assessments require a completed mock session.');
  const exercises = new Map(practice.exercises.map(item => [item.id, item]));
  const selectedExercises = session.proposal.questions.map(question => {
    const exercise = exercises.get(question.exercise_id); if (!exercise) throw new Error('Mock assessment references an unavailable exercise.'); return exercise;
  });
  const questionCompetencies = new Map(session.proposal.questions.map((question, index) => [question.id, selectedExercises[index].competency_ids]));
  const candidateTurns = session.turns.filter(turn => turn.speaker === 'candidate');
  const records = new Map(candidateTurns.map(turn => [turn.id, { type: 'mock_candidate_turn', content: turn.content, competency_ids: questionCompetencies.get(turn.question_id) }]));
  return { session, records, modules: [...new Set(selectedExercises.map(item => item.module))], competency_ids: session.proposal.competency_ids, completed_at: session.completed_at, content: candidateTurns };
}

function validateReferences(proposal, source) {
  const all = [...proposal.dimension_results.flatMap(item => item.evidence_refs), ...proposal.findings.flatMap(item => item.evidence_refs)];
  for (const ref of all) { const record = source.records.get(ref.record_id); if (!record || record.type !== ref.record_type) throw new Error('Assessment evidence reference is outside its source session.'); if (!record.content.includes(ref.excerpt)) throw new Error('Assessment evidence excerpt does not match the stored raw response.'); }
  for (const finding of proposal.findings) for (const ref of finding.evidence_refs) { const record = source.records.get(ref.record_id); if (!finding.competency_ids.some(id => record.competency_ids.includes(id))) throw new Error('Assessment finding evidence does not support its linked competency.'); }
  for (const finding of proposal.findings.filter(item => item.kind === 'recurring_mistake')) if (new Set(finding.evidence_refs.map(item => item.record_id)).size < 2) throw new Error('Recurring mistakes require at least two distinct cited observations.');
}

function expectedWeightedScore(results, rubric) {
  if (results.some(item => item.score === null)) return null; const weights = new Map(rubric.dimensions.map(item => [item.key, item.weight]));
  return Number((results.reduce((sum, item) => sum + item.score * weights.get(item.dimension_key), 0) / 100).toFixed(2));
}

function verifyProposal(proposal, practice, mocks) {
  const rubric = mocks.rubrics.find(item => item.id === proposal.rubric_id); if (!rubric || rubric.created_at !== proposal.rubric_created_at) throw new Error('Assessment rubric changed after review.');
  const source = sourceState(proposal.source.type, proposal.source.session_id, practice, mocks);
  if (proposal.source.content_digest !== digest(source.content) || proposal.source.completed_at !== source.completed_at) throw new Error('Assessment source changed after review; create a new proposal.');
  if (source.modules.some(module => !rubric.modules.includes(module))) throw new Error('Assessment rubric must cover every source module.');
  if (!same([...proposal.competency_ids].sort(), [...source.competency_ids].sort())) throw new Error('Assessment competencies must match the source session.');
  const resultKeys = proposal.dimension_results.map(item => item.dimension_key).sort(); const rubricKeys = rubric.dimensions.map(item => item.key).sort(); if (!same(resultKeys, rubricKeys)) throw new Error('Assessment must cover every rubric dimension exactly once.');
  if (proposal.weighted_score !== expectedWeightedScore(proposal.dimension_results, rubric)) throw new Error('Assessment weighted score does not match its rubric results.'); validateReferences(proposal, source); return { rubric, source };
}

function normalizeInput(input, rubric, source, at) {
  const findings = input.findings.map(item => ({ id: createStableId('finding'), ...structuredClone(item) }));
  const results = structuredClone(input.dimension_results); return validateAssessmentProposal({
    schema_version: 1, id: createStableId('assessment'),
    source: { type: input.source_type, session_id: input.session_id, content_digest: digest(source.content), completed_at: source.completed_at },
    rubric_id: rubric.id, rubric_created_at: rubric.created_at, competency_ids: structuredClone(source.competency_ids),
    dimension_results: results, weighted_score: expectedWeightedScore(results, rubric), findings,
    overall_summary: input.overall_summary, global_uncertainties: structuredClone(input.global_uncertainties), created_at: at
  });
}

export async function previewAssessment(practiceFile, mockFile, input, { at } = {}) {
  object(input, 'Assessment input'); exact(input, ['source_type', 'session_id', 'rubric_id', 'dimension_results', 'findings', 'overall_summary', 'global_uncertainties'], 'Assessment input');
  if (!SOURCE_TYPES.has(input.source_type)) throw new Error('Assessment source type is invalid.'); stable(input.rubric_id, 'rubric', 'Assessment rubric ID');
  const [practice, mocks] = await Promise.all([readPracticeRegistry(practiceFile), readMockRegistry(mockFile)]); const rubric = mocks.rubrics.find(item => item.id === input.rubric_id); if (!rubric) throw new Error('Assessment references an unknown rubric.');
  const source = sourceState(input.source_type, input.session_id, practice, mocks); if (input.source_type === 'mock' && source.session.rubric_snapshot.id !== rubric.id) throw new Error('Mock assessments must use the session rubric snapshot.');
  const proposal = normalizeInput(input, rubric, source, eventTime(at)); verifyProposal(proposal, practice, mocks); return proposal;
}

export async function saveAssessment(file, practiceFile, mockFile, proposalValue, { confirmed = false, at } = {}) {
  if (confirmed !== true) throw new Error('Saving an assessment requires explicit owner confirmation.'); const proposal = validateAssessmentProposal(proposalValue); const approvedAt = eventTime(at);
  const [practice, mocks, before] = await Promise.all([readPracticeRegistry(practiceFile), readMockRegistry(mockFile), readAssessmentRegistry(file)]); const existing = before.assessments.find(item => item.proposal.id === proposal.id);
  if (existing) { if (!same(existing.proposal, proposal)) throw new Error('Assessment ID already exists with different content.'); return { status: 'already_saved', assessment: existing }; }
  verifyProposal(proposal, practice, mocks); const updated = await updateJson(file, defaultAssessmentRegistry(), current => { const registry = validateAssessmentRegistry(current); const concurrent = registry.assessments.find(item => item.proposal.id === proposal.id); if (concurrent) { if (!same(concurrent.proposal, proposal)) throw new Error('Assessment ID already exists with different content.'); return registry; } registry.assessments.push(validateRecord({ proposal, status: 'approved', approved_at: approvedAt })); registry.updated_at = approvedAt; return validateAssessmentRegistry(registry); });
  const assessment = updated.assessments.find(item => item.proposal.id === proposal.id); await appendJsonl(assessmentAuditFile(path.dirname(file)), { id: createStableId('audit'), action: 'assessment.approved', target_type: 'assessment', target_id: proposal.id, occurred_at: approvedAt, details: { source_type: proposal.source.type, session_id: proposal.source.session_id, weighted_score: proposal.weighted_score } }); return { status: 'saved', assessment };
}

export async function listAssessments(file, { sourceType, sessionId } = {}) { if (sourceType !== undefined && !SOURCE_TYPES.has(sourceType)) throw new Error('Assessment source filter is invalid.'); if (sessionId !== undefined) { if (sourceType === undefined) { if (!ID.diagnosticSession.test(sessionId) && !ID.mockSession.test(sessionId)) throw new Error('Assessment session filter is invalid.'); } else stable(sessionId, sourceType === 'diagnostic' ? 'diagnosticSession' : 'mockSession', 'Assessment session filter'); } return (await readAssessmentRegistry(file)).assessments.filter(item => (sourceType === undefined || item.proposal.source.type === sourceType) && (sessionId === undefined || item.proposal.source.session_id === sessionId)).map(item => structuredClone(item)); }
export async function getAssessment(file, assessmentId) { stable(assessmentId, 'assessment', 'Assessment ID'); const record = (await readAssessmentRegistry(file)).assessments.find(item => item.proposal.id === assessmentId); if (!record) throw new Error(`Unknown assessment: ${assessmentId}`); return structuredClone(record); }
export async function listAssessmentAudit(file) { const events = await readJsonl(assessmentAuditFile(path.dirname(file))); for (const event of events) { object(event, 'Assessment audit event'); exact(event, ['id', 'action', 'target_type', 'target_id', 'occurred_at', 'details'], 'Assessment audit event'); stable(event.id, 'audit', 'Assessment audit event ID'); if (event.action !== 'assessment.approved' || event.target_type !== 'assessment') throw new Error('Assessment audit event is invalid.'); stable(event.target_id, 'assessment', 'Assessment audit target ID'); timestamp(event.occurred_at, 'Assessment audit occurred_at'); object(event.details, 'Assessment audit details'); exact(event.details, ['source_type', 'session_id', 'weighted_score'], 'Assessment audit details'); if (!SOURCE_TYPES.has(event.details.source_type)) throw new Error('Assessment audit source type is invalid.'); stable(event.details.session_id, event.details.source_type === 'diagnostic' ? 'diagnosticSession' : 'mockSession', 'Assessment audit session ID'); if (event.details.weighted_score !== null && (typeof event.details.weighted_score !== 'number' || !Number.isFinite(event.details.weighted_score) || event.details.weighted_score < 1 || event.details.weighted_score > 5)) throw new Error('Assessment audit weighted score is invalid.'); } unique(events.map(item => item.id), 'Assessment audit event IDs'); return structuredClone(events); }
