import path from 'node:path';
import { appendJsonl, createStableId, readJson, readJsonl, updateJson, writeJson } from './storage.mjs';
import { readCampaignRegistry } from './campaigns.mjs';
import { PREPARATION_MODULES, readCompetencyProfile } from './competencies.mjs';
import { readPracticeRegistry } from './practice.mjs';

const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}';
const ID = Object.freeze({
  rubric: new RegExp(`^rubric_${UUID}$`), mock: new RegExp(`^mock_${UUID}$`),
  question: new RegExp(`^mock-question_${UUID}$`), session: new RegExp(`^mock-session_${UUID}$`),
  turn: new RegExp(`^mock-turn_${UUID}$`), exercise: new RegExp(`^exercise_${UUID}$`),
  campaign: new RegExp(`^campaign_${UUID}$`), competency: new RegExp(`^competency_${UUID}$`), audit: new RegExp(`^audit_${UUID}$`)
});
const MODULES = new Set(PREPARATION_MODULES);
const MODES = new Set(['one_question', 'full_session']);
const REALISM = new Set(['coached', 'standard', 'high_pressure']);
const SPEAKERS = new Set(['interviewer', 'candidate']);
const KEY = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$/;
const DIMENSION_KEY = /^[a-z0-9]+(?:_[a-z0-9]+)*$/;

function object(value, label) { if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`${label} must be an object.`); return value; }
function exact(value, fields, label) { const actual = Object.keys(value).sort(); const expected = [...fields].sort(); if (actual.length !== expected.length || actual.some((key, index) => key !== expected[index])) throw new Error(`${label} contains unsupported or missing fields.`); }
function text(value, label, maximum, nullable = false) { if (nullable && value === null) return null; if (typeof value !== 'string') throw new Error(`${label} must be text.`); const normalized = value.trim(); if (!normalized || normalized.length > maximum || /\p{C}/u.test(normalized)) throw new Error(`${label} is invalid.`); return normalized; }
function timestamp(value, label, nullable = false) { if (nullable && value === null) return null; if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T/.test(value) || !Number.isFinite(Date.parse(value))) throw new Error(`${label} must be an ISO date-time.`); return value; }
function eventTime(value = new Date()) { return timestamp(value instanceof Date ? value.toISOString() : value, 'Mutation time'); }
function stable(value, kind, label) { if (typeof value !== 'string' || !ID[kind].test(value)) throw new Error(`${label} is invalid.`); return value; }
function unique(values, label) { if (new Set(values).size !== values.length) throw new Error(`${label} must not contain duplicates.`); }
function ids(value, kind, label, { minimum = 1, maximum = 100 } = {}) { if (!Array.isArray(value) || value.length < minimum || value.length > maximum) throw new Error(`${label} are invalid.`); value.forEach(item => stable(item, kind, `${label} item`)); unique(value, label); return structuredClone(value); }
function strings(value, label, maximum = 30, itemMaximum = 2000) { if (!Array.isArray(value) || value.length > maximum) throw new Error(`${label} are invalid.`); const result = value.map((item, index) => text(item, `${label} item ${index + 1}`, itemMaximum)); unique(result, label); return result; }
function positive(value, label, maximum) { if (!Number.isSafeInteger(value) || value < 1 || value > maximum) throw new Error(`${label} is invalid.`); return value; }
function same(left, right) { return JSON.stringify(left) === JSON.stringify(right); }

function validateDimension(value) {
  object(value, 'Rubric dimension'); exact(value, ['key', 'label', 'description', 'weight', 'observable_signals'], 'Rubric dimension');
  if (typeof value.key !== 'string' || !DIMENSION_KEY.test(value.key) || value.key.length > 100) throw new Error('Rubric dimension key is invalid.');
  text(value.label, 'Rubric dimension label', 200); text(value.description, 'Rubric dimension description', 2000);
  positive(value.weight, 'Rubric dimension weight', 100); const signals = strings(value.observable_signals, 'Rubric observable signals', 20, 1000); if (!signals.length) throw new Error('Rubric dimensions require observable signals.');
  return structuredClone(value);
}

export function validateRubric(value) {
  object(value, 'Mock rubric'); exact(value, ['id', 'idempotency_key', 'name', 'modules', 'scale', 'dimensions', 'created_at'], 'Mock rubric');
  stable(value.id, 'rubric', 'Mock rubric ID'); if (typeof value.idempotency_key !== 'string' || !KEY.test(value.idempotency_key)) throw new Error('Mock rubric idempotency key is invalid.');
  text(value.name, 'Mock rubric name', 300); if (!Array.isArray(value.modules) || !value.modules.length || value.modules.length > PREPARATION_MODULES.length) throw new Error('Mock rubric modules are invalid.');
  value.modules.forEach(module => { if (!MODULES.has(module)) throw new Error('Mock rubric module is invalid.'); }); unique(value.modules, 'Mock rubric modules');
  object(value.scale, 'Mock rubric scale'); exact(value.scale, ['minimum', 'maximum', 'anchors'], 'Mock rubric scale');
  if (value.scale.minimum !== 1 || value.scale.maximum !== 5 || !Array.isArray(value.scale.anchors) || value.scale.anchors.length !== 5) throw new Error('Mock rubric scale must define anchors 1 through 5.');
  const anchors = value.scale.anchors.map(anchor => { object(anchor, 'Mock rubric anchor'); exact(anchor, ['score', 'label'], 'Mock rubric anchor'); positive(anchor.score, 'Mock rubric anchor score', 5); text(anchor.label, 'Mock rubric anchor label', 500); return structuredClone(anchor); });
  if (!same(anchors.map(item => item.score), [1, 2, 3, 4, 5])) throw new Error('Mock rubric scale anchors must cover 1 through 5.');
  if (!Array.isArray(value.dimensions) || !value.dimensions.length || value.dimensions.length > 20) throw new Error('Mock rubric dimensions are invalid.');
  const dimensions = value.dimensions.map(validateDimension); unique(dimensions.map(item => item.key), 'Mock rubric dimension keys');
  if (dimensions.reduce((sum, item) => sum + item.weight, 0) !== 100) throw new Error('Mock rubric dimension weights must total 100.');
  timestamp(value.created_at, 'Mock rubric created_at'); return structuredClone(value);
}

function validateBehavior(value) {
  object(value, 'Mock interviewer behavior'); exact(value, ['tone', 'pacing', 'follow_up_policy', 'clarification_policy', 'hint_policy'], 'Mock interviewer behavior');
  text(value.tone, 'Mock interviewer tone', 500); text(value.pacing, 'Mock interviewer pacing', 500); text(value.follow_up_policy, 'Mock follow-up policy', 1000); text(value.clarification_policy, 'Mock clarification policy', 1000); text(value.hint_policy, 'Mock hint policy', 1000); return structuredClone(value);
}

function validateQuestion(value) {
  object(value, 'Mock question'); exact(value, ['id', 'sequence', 'exercise_id', 'interviewer_prompt', 'follow_up_prompts'], 'Mock question');
  stable(value.id, 'question', 'Mock question ID'); positive(value.sequence, 'Mock question sequence', 20); stable(value.exercise_id, 'exercise', 'Mock exercise ID');
  text(value.interviewer_prompt, 'Mock interviewer prompt', 20_000); strings(value.follow_up_prompts, 'Mock follow-up prompts', 10, 5000); return structuredClone(value);
}

function validateCompetencySnapshot(value) {
  object(value, 'Mock competency snapshot'); exact(value, ['competency_id', 'updated_at'], 'Mock competency snapshot'); stable(value.competency_id, 'competency', 'Mock snapshot competency ID'); timestamp(value.updated_at, 'Mock snapshot competency updated_at'); return structuredClone(value);
}

function validateExerciseSnapshot(value) {
  object(value, 'Mock exercise snapshot'); exact(value, ['exercise_id', 'created_at'], 'Mock exercise snapshot'); stable(value.exercise_id, 'exercise', 'Mock snapshot exercise ID'); timestamp(value.created_at, 'Mock snapshot exercise created_at'); return structuredClone(value);
}

export function validateMockProposal(value) {
  object(value, 'Mock proposal');
  exact(value, ['schema_version', 'id', 'title', 'mode', 'role', 'seniority', 'company', 'stage', 'realism', 'duration_minutes', 'campaign_ids', 'competency_ids', 'questions', 'interviewer_behavior', 'rubric_id', 'rubric_created_at', 'competency_snapshot', 'exercise_snapshot', 'created_at'], 'Mock proposal');
  if (value.schema_version !== 1) throw new Error('Unsupported mock proposal version.'); stable(value.id, 'mock', 'Mock proposal ID'); text(value.title, 'Mock title', 300);
  if (!MODES.has(value.mode)) throw new Error('Mock mode is invalid.'); text(value.role, 'Mock role', 300); text(value.seniority, 'Mock seniority', 200); text(value.company, 'Mock company', 300, true); text(value.stage, 'Mock stage', 300);
  if (!REALISM.has(value.realism)) throw new Error('Mock realism is invalid.'); positive(value.duration_minutes, 'Mock duration minutes', 480);
  ids(value.campaign_ids, 'campaign', 'Mock campaign IDs'); ids(value.competency_ids, 'competency', 'Mock competency IDs');
  if (!Array.isArray(value.questions) || !value.questions.length || value.questions.length > 20) throw new Error('Mock questions are invalid.'); const questions = value.questions.map(validateQuestion);
  unique(questions.map(item => item.id), 'Mock question IDs'); unique(questions.map(item => item.sequence), 'Mock question sequences'); unique(questions.map(item => item.exercise_id), 'Mock exercise IDs');
  if (questions.some((item, index) => item.sequence !== index + 1)) throw new Error('Mock question sequence must be contiguous.');
  if (value.mode === 'one_question' && questions.length !== 1) throw new Error('One-question mocks require exactly one question.');
  if (value.mode === 'full_session' && questions.length < 2) throw new Error('Full-session mocks require at least two questions.');
  validateBehavior(value.interviewer_behavior); stable(value.rubric_id, 'rubric', 'Mock rubric ID'); timestamp(value.rubric_created_at, 'Mock rubric created_at');
  if (!Array.isArray(value.competency_snapshot) || !Array.isArray(value.exercise_snapshot)) throw new Error('Mock snapshots are invalid.');
  const competencySnapshot = value.competency_snapshot.map(validateCompetencySnapshot); const exerciseSnapshot = value.exercise_snapshot.map(validateExerciseSnapshot);
  unique(competencySnapshot.map(item => item.competency_id), 'Mock snapshot competency IDs'); unique(exerciseSnapshot.map(item => item.exercise_id), 'Mock snapshot exercise IDs');
  if (!same(competencySnapshot.map(item => item.competency_id).sort(), [...value.competency_ids].sort()) || !same(exerciseSnapshot.map(item => item.exercise_id).sort(), questions.map(item => item.exercise_id).sort())) throw new Error('Mock snapshots must cover the selected competencies and exercises.');
  timestamp(value.created_at, 'Mock proposal created_at'); return structuredClone(value);
}

function validateTurn(value) {
  object(value, 'Mock transcript turn'); exact(value, ['id', 'idempotency_key', 'speaker', 'question_id', 'content', 'occurred_at'], 'Mock transcript turn');
  stable(value.id, 'turn', 'Mock turn ID'); if (typeof value.idempotency_key !== 'string' || !KEY.test(value.idempotency_key)) throw new Error('Mock turn idempotency key is invalid.');
  if (!SPEAKERS.has(value.speaker)) throw new Error('Mock turn speaker is invalid.'); stable(value.question_id, 'question', 'Mock turn question ID'); text(value.content, 'Mock turn content', 50_000); timestamp(value.occurred_at, 'Mock turn occurred_at'); return structuredClone(value);
}

function validateSession(value) {
  object(value, 'Mock session'); exact(value, ['id', 'proposal', 'rubric_snapshot', 'status', 'started_at', 'completed_at', 'turns'], 'Mock session');
  stable(value.id, 'session', 'Mock session ID'); const proposal = validateMockProposal(value.proposal); const rubric = validateRubric(value.rubric_snapshot);
  if (rubric.id !== proposal.rubric_id || rubric.created_at !== proposal.rubric_created_at) throw new Error('Mock session rubric snapshot does not match its proposal.');
  if (!['active', 'completed'].includes(value.status)) throw new Error('Mock session status is invalid.'); const started = timestamp(value.started_at, 'Mock session started_at'); const completed = timestamp(value.completed_at, 'Mock session completed_at', true);
  if (Date.parse(started) < Date.parse(proposal.created_at) || ((value.status === 'completed') !== (completed !== null))) throw new Error('Mock session lifecycle is inconsistent.');
  if (!Array.isArray(value.turns)) throw new Error('Mock transcript is invalid.'); const turns = value.turns.map(validateTurn); unique(turns.map(item => item.id), 'Mock turn IDs'); unique(turns.map(item => item.idempotency_key), 'Mock turn idempotency keys');
  const questionIds = new Set(proposal.questions.map(item => item.id)); if (turns.some(item => !questionIds.has(item.question_id))) throw new Error('Mock transcript turn is outside its questions.');
  if (value.status === 'completed' && proposal.questions.some(question => !turns.some(turn => turn.question_id === question.id && turn.speaker === 'candidate'))) throw new Error('Completed mocks require a candidate response for every question.');
  return { id: value.id, proposal, rubric_snapshot: rubric, status: value.status, started_at: started, completed_at: completed, turns };
}

export function validateMockRegistry(value) {
  object(value, 'Mock registry'); exact(value, ['version', 'rubrics', 'sessions', 'updated_at'], 'Mock registry');
  if (value.version !== 1 || !Array.isArray(value.rubrics) || !Array.isArray(value.sessions)) throw new Error('Unsupported mock registry version.');
  const rubrics = value.rubrics.map(validateRubric); const sessions = value.sessions.map(validateSession);
  unique(rubrics.map(item => item.id), 'Mock rubric IDs'); unique(rubrics.map(item => item.idempotency_key), 'Mock rubric idempotency keys'); unique(sessions.map(item => item.id), 'Mock session IDs');
  timestamp(value.updated_at, 'Mock registry updated_at'); return { version: 1, rubrics, sessions, updated_at: value.updated_at };
}

export const defaultMockRegistry = () => ({ version: 1, rubrics: [], sessions: [], updated_at: new Date().toISOString() });
export const mockRegistryFile = memoryDir => path.join(memoryDir, 'mocks.json');
export const mockAuditFile = memoryDir => path.join(memoryDir, 'mock-audit.jsonl');
export async function initializeMockRegistry(memoryDir) { const file = mockRegistryFile(memoryDir); const current = await readJson(file, null); if (current === null) await writeJson(file, defaultMockRegistry()); else validateMockRegistry(current); return file; }
export async function readMockRegistry(file) { return validateMockRegistry(await readJson(file)); }

export async function createRubric(file, input, { at } = {}) {
  object(input, 'Mock rubric input'); exact(input, ['idempotency_key', 'name', 'modules', 'scale', 'dimensions'], 'Mock rubric input'); const rubric = validateRubric({ id: createStableId('rubric'), ...structuredClone(input), created_at: eventTime(at) }); let replay = false;
  const updated = await updateJson(file, defaultMockRegistry(), current => { const registry = validateMockRegistry(current); const existing = registry.rubrics.find(item => item.idempotency_key === rubric.idempotency_key); if (existing) { const shaped = { ...rubric, id: existing.id, created_at: existing.created_at }; if (!same(existing, shaped)) throw new Error('Mock rubric idempotency key already exists with different content.'); replay = true; return registry; } registry.rubrics.push(rubric); registry.updated_at = rubric.created_at; return validateMockRegistry(registry); });
  const saved = updated.rubrics.find(item => item.idempotency_key === rubric.idempotency_key); if (!replay) await audit(file, 'rubric.created', 'rubric', saved.id, saved.created_at, { modules: saved.modules }); return { status: replay ? 'already_created' : 'created', rubric: saved };
}
export async function listRubrics(file) { return (await readMockRegistry(file)).rubrics.map(item => structuredClone(item)); }

async function state(campaignFile, competencyFile, requirementFile, practiceFile) {
  const [campaigns, profile, practice] = await Promise.all([readCampaignRegistry(campaignFile, competencyFile, requirementFile), readCompetencyProfile(competencyFile), readPracticeRegistry(practiceFile)]);
  return { campaigns: new Map(campaigns.campaigns.map(item => [item.id, item])), competencies: new Map(profile.competencies.map(item => [item.id, item])), exercises: new Map(practice.exercises.map(item => [item.id, item])) };
}
function competencySnapshot(idsValue, current) { return idsValue.map(id => ({ competency_id: id, updated_at: current.competencies.get(id).updated_at })); }
function exerciseSnapshot(questions, current) { return questions.map(item => ({ exercise_id: item.exercise_id, created_at: current.exercises.get(item.exercise_id).created_at })); }

function verifyProposal(proposal, registry, current) {
  const rubric = registry.rubrics.find(item => item.id === proposal.rubric_id); if (!rubric || rubric.created_at !== proposal.rubric_created_at) throw new Error('Mock rubric changed after review.');
  const campaigns = proposal.campaign_ids.map(id => current.campaigns.get(id)); if (campaigns.some(item => !item || item.status !== 'active')) throw new Error('Mock campaigns changed after review.');
  const competencies = proposal.competency_ids.map(id => current.competencies.get(id)); if (competencies.some(item => !item)) throw new Error('Mock competency changed after review.');
  const exercises = proposal.questions.map(item => current.exercises.get(item.exercise_id)); if (exercises.some(item => !item)) throw new Error('Mock exercise changed after review.');
  if (!same(proposal.competency_snapshot, competencySnapshot(proposal.competency_ids, current)) || !same(proposal.exercise_snapshot, exerciseSnapshot(proposal.questions, current))) throw new Error('Mock basis changed after review; create a new proposal.');
  if (exercises.reduce((sum, item) => sum + item.expected_minutes, 0) > proposal.duration_minutes) throw new Error('Mock questions exceed the configured duration.');
  if (exercises.some(item => item.campaign_ids.every(id => !proposal.campaign_ids.includes(id)))) throw new Error('Mock exercise is outside its campaigns.');
  const covered = new Set(exercises.flatMap(item => item.competency_ids)); if (proposal.competency_ids.some(id => !covered.has(id))) throw new Error('Every mock competency requires a question.');
  if (exercises.some(item => !rubric.modules.includes(item.module))) throw new Error('Mock rubric does not cover every question module.');
  if (proposal.company !== null && campaigns.every(campaign => !campaign.companies.includes(proposal.company))) throw new Error('Mock company is outside its campaigns.');
}

export async function previewMock(file, campaignFile, competencyFile, requirementFile, practiceFile, input, { at } = {}) {
  object(input, 'Mock input'); exact(input, ['title', 'mode', 'role', 'seniority', 'company', 'stage', 'realism', 'duration_minutes', 'campaign_ids', 'competency_ids', 'questions', 'interviewer_behavior', 'rubric_id'], 'Mock input');
  const [registry, current] = await Promise.all([readMockRegistry(file), state(campaignFile, competencyFile, requirementFile, practiceFile)]);
  const questions = input.questions.map((item, index) => ({ id: createStableId('mock-question'), sequence: index + 1, ...structuredClone(item) }));
  const rubric = registry.rubrics.find(item => item.id === input.rubric_id); if (!rubric) throw new Error('Mock references an unknown rubric.');
  const proposal = validateMockProposal({ schema_version: 1, ...structuredClone(input), id: createStableId('mock'), questions, rubric_created_at: rubric.created_at, competency_snapshot: competencySnapshot(input.competency_ids, current), exercise_snapshot: exerciseSnapshot(questions, current), created_at: eventTime(at) });
  verifyProposal(proposal, registry, current); return proposal;
}

export async function startMock(file, campaignFile, competencyFile, requirementFile, practiceFile, proposalValue, { confirmed = false, at } = {}) {
  if (confirmed !== true) throw new Error('Starting a mock requires explicit owner confirmation.'); const proposal = validateMockProposal(proposalValue); const startedAt = eventTime(at);
  const [before, current] = await Promise.all([readMockRegistry(file), state(campaignFile, competencyFile, requirementFile, practiceFile)]); verifyProposal(proposal, before, current); let replay = false;
  const updated = await updateJson(file, defaultMockRegistry(), registryValue => { const registry = validateMockRegistry(registryValue); const existing = registry.sessions.find(item => item.proposal.id === proposal.id); if (existing) { if (!same(existing.proposal, proposal)) throw new Error('Mock proposal ID already exists with different content.'); replay = true; return registry; } verifyProposal(proposal, registry, current); const rubric = registry.rubrics.find(item => item.id === proposal.rubric_id); registry.sessions.push(validateSession({ id: createStableId('mock-session'), proposal, rubric_snapshot: rubric, status: 'active', started_at: startedAt, completed_at: null, turns: [] })); registry.updated_at = startedAt; return validateMockRegistry(registry); });
  const session = updated.sessions.find(item => item.proposal.id === proposal.id); if (!replay) await audit(file, 'mock.started', 'mock_session', session.id, startedAt, { mock_id: proposal.id, rubric_id: proposal.rubric_id }); return { status: replay ? 'already_started' : 'started', session: interviewerView(session) };
}

export async function appendMockTurn(file, sessionId, input, { at } = {}) {
  stable(sessionId, 'session', 'Mock session ID'); object(input, 'Mock turn input'); exact(input, ['idempotency_key', 'speaker', 'question_id', 'content'], 'Mock turn input'); const occurredAt = eventTime(at);
  const turn = validateTurn({ id: createStableId('mock-turn'), ...structuredClone(input), occurred_at: occurredAt }); let replay = false;
  const updated = await updateJson(file, defaultMockRegistry(), current => { const registry = validateMockRegistry(current); const session = registry.sessions.find(item => item.id === sessionId); if (!session) throw new Error(`Unknown mock session: ${sessionId}`); if (session.status !== 'active') throw new Error('Completed mocks cannot accept transcript turns.'); const existing = session.turns.find(item => item.idempotency_key === turn.idempotency_key); if (existing) { const shaped = { ...turn, id: existing.id, occurred_at: existing.occurred_at }; if (!same(existing, shaped)) throw new Error('Mock turn idempotency key already exists with different content.'); replay = true; return registry; } if (!session.proposal.questions.some(item => item.id === turn.question_id)) throw new Error('Mock turn is outside its questions.'); const prior = session.turns.at(-1); if (!prior && turn.speaker !== 'interviewer') throw new Error('A mock must begin with an interviewer turn.'); if (prior && prior.speaker === turn.speaker) throw new Error('Mock transcript speakers must alternate.'); if (prior && turn.speaker === 'candidate' && prior.question_id !== turn.question_id) throw new Error('A candidate turn must answer the current interviewer question.'); if (prior && Date.parse(turn.occurred_at) < Date.parse(prior.occurred_at)) throw new Error('Mock transcript turns cannot be recorded out of order.'); session.turns.push(turn); registry.updated_at = occurredAt; return validateMockRegistry(registry); });
  const saved = updated.sessions.find(item => item.id === sessionId).turns.find(item => item.idempotency_key === turn.idempotency_key); if (!replay) await audit(file, 'mock.turn_appended', 'mock_turn', saved.id, occurredAt, { session_id: sessionId, speaker: saved.speaker, question_id: saved.question_id }); return { status: replay ? 'already_appended' : 'appended', turn: saved };
}

export async function completeMock(file, sessionId, { at } = {}) {
  stable(sessionId, 'session', 'Mock session ID'); const completedAt = eventTime(at); let replay = false;
  const updated = await updateJson(file, defaultMockRegistry(), current => { const registry = validateMockRegistry(current); const session = registry.sessions.find(item => item.id === sessionId); if (!session) throw new Error(`Unknown mock session: ${sessionId}`); if (session.status === 'completed') { replay = true; return registry; } if (session.proposal.questions.some(question => !session.turns.some(turn => turn.question_id === question.id && turn.speaker === 'candidate'))) throw new Error('Every mock question requires a candidate response before completion.'); session.status = 'completed'; session.completed_at = completedAt; registry.updated_at = completedAt; return validateMockRegistry(registry); });
  const session = updated.sessions.find(item => item.id === sessionId); if (!replay) await audit(file, 'mock.completed', 'mock_session', sessionId, completedAt, { mock_id: session.proposal.id }); return { status: replay ? 'already_completed' : 'completed', session: interviewerView(session) };
}

function interviewerView(session) {
  const { rubric_id, rubric_created_at, competency_snapshot, exercise_snapshot, ...configuration } = structuredClone(session.proposal);
  return { id: session.id, status: session.status, started_at: session.started_at, completed_at: session.completed_at, configuration, turns: structuredClone(session.turns) };
}
export async function getMockInterviewerView(file, sessionId) { stable(sessionId, 'session', 'Mock session ID'); const session = (await readMockRegistry(file)).sessions.find(item => item.id === sessionId); if (!session) throw new Error(`Unknown mock session: ${sessionId}`); return interviewerView(session); }
export async function getMockRubricView(file, sessionId) { stable(sessionId, 'session', 'Mock session ID'); const session = (await readMockRegistry(file)).sessions.find(item => item.id === sessionId); if (!session) throw new Error(`Unknown mock session: ${sessionId}`); return { session_id: session.id, mock_id: session.proposal.id, rubric: structuredClone(session.rubric_snapshot) }; }
export async function listMockSessions(file) { return (await readMockRegistry(file)).sessions.map(interviewerView); }

async function audit(file, action, targetType, targetId, occurredAt, details) { await appendJsonl(mockAuditFile(path.dirname(file)), { id: createStableId('audit'), action, target_type: targetType, target_id: targetId, occurred_at: occurredAt, details }); }
export async function listMockAudit(file) { const events = await readJsonl(mockAuditFile(path.dirname(file))); const actions = new Set(['rubric.created', 'mock.started', 'mock.turn_appended', 'mock.completed']); for (const event of events) { object(event, 'Mock audit event'); exact(event, ['id', 'action', 'target_type', 'target_id', 'occurred_at', 'details'], 'Mock audit event'); stable(event.id, 'audit', 'Mock audit event ID'); if (!actions.has(event.action)) throw new Error('Mock audit action is invalid.'); timestamp(event.occurred_at, 'Mock audit occurred_at'); object(event.details, 'Mock audit details'); } unique(events.map(item => item.id), 'Mock audit event IDs'); return structuredClone(events); }
