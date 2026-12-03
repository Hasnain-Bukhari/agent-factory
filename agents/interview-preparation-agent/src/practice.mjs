import path from 'node:path';
import { appendJsonl, createStableId, readJson, readJsonl, updateJson, writeJson } from './storage.mjs';
import { readCampaignRegistry } from './campaigns.mjs';
import { PREPARATION_MODULES, readCompetencyProfile } from './competencies.mjs';
import { readRequirementRegistry } from './requirements.mjs';

const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}';
const ID = Object.freeze({
  exercise: new RegExp(`^exercise_${UUID}$`), diagnostic: new RegExp(`^diagnostic_${UUID}$`),
  session: new RegExp(`^session_${UUID}$`), response: new RegExp(`^response_${UUID}$`),
  campaign: new RegExp(`^campaign_${UUID}$`), competency: new RegExp(`^competency_${UUID}$`),
  requirement: new RegExp(`^requirement_${UUID}$`), audit: new RegExp(`^audit_${UUID}$`)
});
const MODULES = new Set(PREPARATION_MODULES);
const FORMATS = new Set(['coding', 'design', 'technical_discussion', 'troubleshooting', 'behavioral', 'knowledge_check']);
const DIFFICULTIES = new Set(['introductory', 'intermediate', 'advanced']);
const PURPOSES = new Set(['initial_baseline', 'reassessment', 'targeted_check']);
const SOURCES = new Set(['owner_supplied', 'agent_proposed', 'synthetic_fixture']);
const KEY = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$/;
export const MODULE_EXERCISE_FORMATS = Object.freeze({
  'coding-and-dsa': ['coding', 'technical_discussion', 'knowledge_check'],
  'system-design': ['design', 'technical_discussion', 'knowledge_check'],
  'backend-engineering': ['coding', 'design', 'technical_discussion', 'troubleshooting', 'knowledge_check'],
  'distributed-systems': ['design', 'technical_discussion', 'troubleshooting', 'knowledge_check'],
  'cloud-and-platform': ['design', 'technical_discussion', 'troubleshooting', 'knowledge_check'],
  'ai-and-agentic-engineering': ['coding', 'design', 'technical_discussion', 'troubleshooting', 'knowledge_check'],
  'behavioral-and-leadership': ['behavioral', 'technical_discussion', 'knowledge_check'],
  'languages-and-frameworks': ['coding', 'technical_discussion', 'troubleshooting', 'knowledge_check']
});

function object(value, label) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`${label} must be an object.`);
  return value;
}
function exact(value, keys, label) {
  const actual = Object.keys(value).sort(); const expected = [...keys].sort();
  if (actual.length !== expected.length || actual.some((key, index) => key !== expected[index])) throw new Error(`${label} contains unsupported or missing fields.`);
}
function text(value, label, maximum) {
  if (typeof value !== 'string') throw new Error(`${label} must be text.`);
  const normalized = value.trim();
  if (!normalized || normalized.length > maximum || /\p{C}/u.test(normalized)) throw new Error(`${label} is invalid.`);
  return normalized;
}
function timestamp(value, label, nullable = false) {
  if (nullable && value === null) return null;
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T/.test(value) || !Number.isFinite(Date.parse(value))) throw new Error(`${label} must be an ISO date-time.`);
  return value;
}
function eventTime(value = new Date()) { return timestamp(value instanceof Date ? value.toISOString() : value, 'Mutation time'); }
function stable(value, kind, label) { if (typeof value !== 'string' || !ID[kind].test(value)) throw new Error(`${label} is invalid.`); return value; }
function unique(values, label) { if (new Set(values).size !== values.length) throw new Error(`${label} must not contain duplicates.`); }
function ids(value, kind, label, minimum = 1) {
  if (!Array.isArray(value) || value.length < minimum || value.length > 100) throw new Error(`${label} are invalid.`);
  value.forEach(item => stable(item, kind, `${label} item`)); unique(value, label); return structuredClone(value);
}
function strings(value, label, maximum = 20) {
  if (!Array.isArray(value) || value.length > maximum) throw new Error(`${label} are invalid.`);
  const result = value.map((item, index) => text(item, `${label} item ${index + 1}`, 2000)); unique(result, label); return result;
}
function positive(value, label, maximum) { if (!Number.isSafeInteger(value) || value < 1 || value > maximum) throw new Error(`${label} is invalid.`); return value; }
function same(left, right) { return JSON.stringify(left) === JSON.stringify(right); }

export function validateExercise(value) {
  object(value, 'Exercise');
  exact(value, ['id', 'idempotency_key', 'title', 'module', 'format', 'difficulty', 'prompt', 'constraints', 'expected_minutes', 'campaign_ids', 'requirement_ids', 'competency_ids', 'source', 'created_at'], 'Exercise');
  stable(value.id, 'exercise', 'Exercise ID');
  if (typeof value.idempotency_key !== 'string' || !KEY.test(value.idempotency_key)) throw new Error('Exercise idempotency key is invalid.');
  text(value.title, 'Exercise title', 300);
  if (!MODULES.has(value.module)) throw new Error('Exercise module is invalid.');
  if (!FORMATS.has(value.format) || !MODULE_EXERCISE_FORMATS[value.module].includes(value.format)) throw new Error('Exercise format does not match its module.');
  if (!DIFFICULTIES.has(value.difficulty)) throw new Error('Exercise difficulty is invalid.');
  text(value.prompt, 'Exercise prompt', 20_000); strings(value.constraints, 'Exercise constraints', 30);
  positive(value.expected_minutes, 'Exercise expected minutes', 240);
  ids(value.campaign_ids, 'campaign', 'Exercise campaign IDs'); ids(value.requirement_ids, 'requirement', 'Exercise requirement IDs'); ids(value.competency_ids, 'competency', 'Exercise competency IDs');
  object(value.source, 'Exercise source'); exact(value.source, ['kind', 'label'], 'Exercise source');
  if (!SOURCES.has(value.source.kind)) throw new Error('Exercise source kind is invalid.'); text(value.source.label, 'Exercise source label', 500);
  timestamp(value.created_at, 'Exercise created_at'); return structuredClone(value);
}

function validateSnapshot(value) {
  object(value, 'Diagnostic competency snapshot');
  exact(value, ['competency_id', 'updated_at', 'proficiency_level', 'last_assessed_at'], 'Diagnostic competency snapshot');
  stable(value.competency_id, 'competency', 'Diagnostic snapshot competency ID'); timestamp(value.updated_at, 'Diagnostic snapshot updated_at');
  text(value.proficiency_level, 'Diagnostic snapshot proficiency level', 100); timestamp(value.last_assessed_at, 'Diagnostic snapshot last_assessed_at', true);
  return structuredClone(value);
}

export function validateDiagnosticProposal(value) {
  object(value, 'Diagnostic proposal');
  exact(value, ['schema_version', 'id', 'title', 'purpose', 'campaign_ids', 'exercise_ids', 'competency_ids', 'available_minutes', 'instructions', 'competency_snapshot', 'created_at'], 'Diagnostic proposal');
  if (value.schema_version !== 1) throw new Error('Unsupported diagnostic proposal version.'); stable(value.id, 'diagnostic', 'Diagnostic proposal ID');
  text(value.title, 'Diagnostic title', 300); if (!PURPOSES.has(value.purpose)) throw new Error('Diagnostic purpose is invalid.');
  ids(value.campaign_ids, 'campaign', 'Diagnostic campaign IDs'); ids(value.exercise_ids, 'exercise', 'Diagnostic exercise IDs'); ids(value.competency_ids, 'competency', 'Diagnostic competency IDs');
  positive(value.available_minutes, 'Diagnostic available minutes', 480); strings(value.instructions, 'Diagnostic instructions', 30);
  if (!Array.isArray(value.competency_snapshot) || !value.competency_snapshot.length || value.competency_snapshot.length > 100) throw new Error('Diagnostic competency snapshot is invalid.');
  const snapshots = value.competency_snapshot.map(validateSnapshot); unique(snapshots.map(item => item.competency_id), 'Diagnostic snapshot competency IDs');
  if (!same([...value.competency_ids].sort(), snapshots.map(item => item.competency_id).sort())) throw new Error('Diagnostic snapshot must cover every selected competency.');
  timestamp(value.created_at, 'Diagnostic created_at'); return structuredClone(value);
}

function validateResponse(value) {
  object(value, 'Diagnostic response'); exact(value, ['id', 'idempotency_key', 'exercise_id', 'raw_response', 'submitted_at'], 'Diagnostic response');
  stable(value.id, 'response', 'Diagnostic response ID');
  if (typeof value.idempotency_key !== 'string' || !KEY.test(value.idempotency_key)) throw new Error('Diagnostic response idempotency key is invalid.');
  stable(value.exercise_id, 'exercise', 'Diagnostic response exercise ID'); text(value.raw_response, 'Diagnostic raw response', 50_000); timestamp(value.submitted_at, 'Diagnostic response submitted_at');
  return structuredClone(value);
}

function validateSession(value) {
  object(value, 'Diagnostic session'); exact(value, ['id', 'proposal', 'status', 'started_at', 'completed_at', 'responses'], 'Diagnostic session');
  stable(value.id, 'session', 'Diagnostic session ID'); const proposal = validateDiagnosticProposal(value.proposal);
  if (!['active', 'completed'].includes(value.status)) throw new Error('Diagnostic session status is invalid.');
  const started = timestamp(value.started_at, 'Diagnostic session started_at'); const completed = timestamp(value.completed_at, 'Diagnostic session completed_at', true);
  if (Date.parse(started) < Date.parse(proposal.created_at)) throw new Error('Diagnostic session cannot start before its proposal.');
  if ((value.status === 'completed') !== (completed !== null)) throw new Error('Diagnostic completion state is inconsistent.');
  if (!Array.isArray(value.responses)) throw new Error('Diagnostic responses are invalid.'); const responses = value.responses.map(validateResponse);
  unique(responses.map(item => item.id), 'Diagnostic response IDs'); unique(responses.map(item => item.idempotency_key), 'Diagnostic response idempotency keys'); unique(responses.map(item => item.exercise_id), 'Diagnostic response exercise IDs');
  if (responses.some(item => !proposal.exercise_ids.includes(item.exercise_id))) throw new Error('Diagnostic response is outside its proposal.');
  if (value.status === 'completed' && responses.length !== proposal.exercise_ids.length) throw new Error('Completed diagnostics require one response per exercise.');
  return { id: value.id, proposal, status: value.status, started_at: started, completed_at: completed, responses };
}

export function validatePracticeRegistry(value) {
  object(value, 'Practice registry'); exact(value, ['version', 'exercises', 'sessions', 'updated_at'], 'Practice registry');
  if (value.version !== 1 || !Array.isArray(value.exercises) || !Array.isArray(value.sessions)) throw new Error('Unsupported practice registry version.');
  const exercises = value.exercises.map(validateExercise); const sessions = value.sessions.map(validateSession);
  unique(exercises.map(item => item.id), 'Exercise IDs'); unique(exercises.map(item => item.idempotency_key), 'Exercise idempotency keys'); unique(sessions.map(item => item.id), 'Diagnostic session IDs');
  timestamp(value.updated_at, 'Practice registry updated_at'); return { version: 1, exercises, sessions, updated_at: value.updated_at };
}

export const defaultPracticeRegistry = () => ({ version: 1, exercises: [], sessions: [], updated_at: new Date().toISOString() });
export const practiceRegistryFile = memoryDir => path.join(memoryDir, 'practice.json');
export const practiceAuditFile = memoryDir => path.join(memoryDir, 'practice-audit.jsonl');
export async function initializePracticeRegistry(memoryDir) {
  const file = practiceRegistryFile(memoryDir); const current = await readJson(file, null);
  if (current === null) await writeJson(file, defaultPracticeRegistry()); else validatePracticeRegistry(current); return file;
}
export async function readPracticeRegistry(file) { return validatePracticeRegistry(await readJson(file)); }

async function linkedState(campaignFile, competencyFile, requirementFile) {
  const [campaigns, profile, requirements] = await Promise.all([
    readCampaignRegistry(campaignFile, competencyFile, requirementFile), readCompetencyProfile(competencyFile), readRequirementRegistry(requirementFile, competencyFile)
  ]);
  return { campaigns: new Map(campaigns.campaigns.map(item => [item.id, item])), competencies: new Map(profile.competencies.map(item => [item.id, item])), requirements: new Map(requirements.requirements.map(item => [item.id, item])) };
}

function validateExerciseLinks(exercise, state) {
  const campaigns = exercise.campaign_ids.map(id => state.campaigns.get(id));
  if (campaigns.some(item => !item || item.status !== 'active')) throw new Error('Exercises require active campaigns.');
  for (const id of exercise.competency_ids) {
    const competency = state.competencies.get(id); if (!competency) throw new Error(`Unknown exercise competency: ${id}`);
    if (competency.module !== exercise.module) throw new Error('Exercise module must match every linked competency.');
    if (campaigns.some(campaign => !campaign.competency_ids.includes(id))) throw new Error('Exercise competency is outside a linked campaign.');
  }
  for (const id of exercise.requirement_ids) {
    if (!state.requirements.has(id)) throw new Error(`Unknown exercise requirement: ${id}`);
    if (campaigns.every(campaign => !campaign.requirement_ids.includes(id))) throw new Error('Exercise requirement is outside its linked campaigns.');
  }
}

export async function createExercise(file, campaignFile, competencyFile, requirementFile, input, { at } = {}) {
  object(input, 'Exercise input'); exact(input, ['idempotency_key', 'title', 'module', 'format', 'difficulty', 'prompt', 'constraints', 'expected_minutes', 'campaign_ids', 'requirement_ids', 'competency_ids', 'source'], 'Exercise input');
  const exercise = validateExercise({ id: createStableId('exercise'), ...structuredClone(input), created_at: eventTime(at) });
  validateExerciseLinks(exercise, await linkedState(campaignFile, competencyFile, requirementFile)); let replay = false;
  const registry = await updateJson(file, defaultPracticeRegistry(), current => {
    const value = validatePracticeRegistry(current); const existing = value.exercises.find(item => item.idempotency_key === exercise.idempotency_key);
    if (existing) { const shaped = { ...exercise, id: existing.id, created_at: existing.created_at }; if (!same(existing, shaped)) throw new Error('Exercise idempotency key already exists with different content.'); replay = true; return value; }
    value.exercises.push(exercise); value.updated_at = exercise.created_at; return validatePracticeRegistry(value);
  });
  const saved = registry.exercises.find(item => item.idempotency_key === exercise.idempotency_key);
  if (!replay) await audit(file, 'exercise.created', 'exercise', saved.id, saved.created_at, { module: saved.module, campaign_ids: saved.campaign_ids });
  return { status: replay ? 'already_created' : 'created', exercise: saved };
}
export async function listExercises(file, { module, campaignId } = {}) {
  if (module !== undefined && !MODULES.has(module)) throw new Error('Exercise module filter is invalid.'); if (campaignId !== undefined) stable(campaignId, 'campaign', 'Exercise campaign filter');
  return (await readPracticeRegistry(file)).exercises.filter(item => (module === undefined || item.module === module) && (campaignId === undefined || item.campaign_ids.includes(campaignId))).map(item => structuredClone(item));
}

function snapshotFor(competency) { return { competency_id: competency.id, updated_at: competency.updated_at, proficiency_level: competency.proficiency.level, last_assessed_at: competency.last_assessed_at }; }
export async function previewDiagnostic(file, campaignFile, competencyFile, requirementFile, input, { at } = {}) {
  object(input, 'Diagnostic input'); exact(input, ['title', 'purpose', 'campaign_ids', 'exercise_ids', 'competency_ids', 'available_minutes', 'instructions'], 'Diagnostic input');
  const [registry, state] = await Promise.all([readPracticeRegistry(file), linkedState(campaignFile, competencyFile, requirementFile)]);
  const exercises = input.exercise_ids.map(id => registry.exercises.find(item => item.id === id)); if (exercises.some(item => !item)) throw new Error('Diagnostic references an unknown exercise.');
  const campaigns = input.campaign_ids.map(id => state.campaigns.get(id)); if (campaigns.some(item => !item || item.status !== 'active')) throw new Error('Diagnostics require active campaigns.');
  if (exercises.some(item => item.campaign_ids.every(id => !input.campaign_ids.includes(id)))) throw new Error('Diagnostic exercise is outside its campaigns.');
  const covered = new Set(exercises.flatMap(item => item.competency_ids)); if (input.competency_ids.some(id => !covered.has(id))) throw new Error('Every diagnostic competency requires an exercise.');
  if (exercises.reduce((sum, item) => sum + item.expected_minutes, 0) > input.available_minutes) throw new Error('Diagnostic exercises exceed available time.');
  const competencies = input.competency_ids.map(id => state.competencies.get(id)); if (competencies.some(item => !item)) throw new Error('Diagnostic references an unknown competency.');
  return validateDiagnosticProposal({ schema_version: 1, id: createStableId('diagnostic'), ...structuredClone(input), competency_snapshot: competencies.map(snapshotFor), created_at: eventTime(at) });
}

function verifyProposal(proposal, registry, state) {
  const exercises = proposal.exercise_ids.map(id => registry.exercises.find(item => item.id === id)); if (exercises.some(item => !item)) throw new Error('Diagnostic exercise changed after review.');
  if (exercises.reduce((sum, item) => sum + item.expected_minutes, 0) > proposal.available_minutes) throw new Error('Diagnostic exercises exceed available time.');
  const current = proposal.competency_ids.map(id => state.competencies.get(id)); if (current.some(item => !item)) throw new Error('Diagnostic competency changed after review.');
  if (!same(proposal.competency_snapshot, current.map(snapshotFor))) throw new Error('Diagnostic competency state changed after review; create a new proposal.');
  if (proposal.campaign_ids.some(id => state.campaigns.get(id)?.status !== 'active')) throw new Error('Diagnostic campaign changed after review.');
}

export async function startDiagnostic(file, campaignFile, competencyFile, requirementFile, proposalValue, { confirmed = false, at } = {}) {
  if (confirmed !== true) throw new Error('Starting a diagnostic requires explicit owner confirmation.'); const proposal = validateDiagnosticProposal(proposalValue); const startedAt = eventTime(at);
  const [before, state] = await Promise.all([readPracticeRegistry(file), linkedState(campaignFile, competencyFile, requirementFile)]); verifyProposal(proposal, before, state);
  let replay = false; const updated = await updateJson(file, defaultPracticeRegistry(), current => {
    const registry = validatePracticeRegistry(current); const existing = registry.sessions.find(item => item.proposal.id === proposal.id);
    if (existing) { if (!same(existing.proposal, proposal)) throw new Error('Diagnostic proposal ID already exists with different content.'); replay = true; return registry; }
    verifyProposal(proposal, registry, state); registry.sessions.push(validateSession({ id: createStableId('session'), proposal, status: 'active', started_at: startedAt, completed_at: null, responses: [] })); registry.updated_at = startedAt; return validatePracticeRegistry(registry);
  });
  const session = updated.sessions.find(item => item.proposal.id === proposal.id); if (!replay) await audit(file, 'diagnostic.started', 'session', session.id, startedAt, { diagnostic_id: proposal.id, exercise_ids: proposal.exercise_ids });
  return { status: replay ? 'already_started' : 'started', session };
}

export async function submitDiagnosticResponse(file, sessionId, input, { at } = {}) {
  stable(sessionId, 'session', 'Diagnostic session ID'); object(input, 'Diagnostic response input'); exact(input, ['idempotency_key', 'exercise_id', 'raw_response'], 'Diagnostic response input');
  const submittedAt = eventTime(at); const candidate = validateResponse({ id: createStableId('response'), ...structuredClone(input), submitted_at: submittedAt }); let replay = false;
  const updated = await updateJson(file, defaultPracticeRegistry(), current => {
    const registry = validatePracticeRegistry(current); const session = registry.sessions.find(item => item.id === sessionId); if (!session) throw new Error(`Unknown diagnostic session: ${sessionId}`);
    if (session.status !== 'active') throw new Error('Completed diagnostics cannot accept responses.'); const keyed = session.responses.find(item => item.idempotency_key === candidate.idempotency_key);
    if (keyed) { const shaped = { ...candidate, id: keyed.id, submitted_at: keyed.submitted_at }; if (!same(keyed, shaped)) throw new Error('Diagnostic response idempotency key already exists with different content.'); replay = true; return registry; }
    if (!session.proposal.exercise_ids.includes(candidate.exercise_id)) throw new Error('Diagnostic response is outside its proposal.'); if (session.responses.some(item => item.exercise_id === candidate.exercise_id)) throw new Error('The exercise already has a raw response.');
    session.responses.push(candidate); registry.updated_at = submittedAt; return validatePracticeRegistry(registry);
  });
  const response = updated.sessions.find(item => item.id === sessionId).responses.find(item => item.idempotency_key === candidate.idempotency_key);
  if (!replay) await audit(file, 'diagnostic.response_submitted', 'response', response.id, submittedAt, { session_id: sessionId, exercise_id: response.exercise_id });
  return { status: replay ? 'already_submitted' : 'submitted', response };
}

export async function completeDiagnostic(file, sessionId, { at } = {}) {
  stable(sessionId, 'session', 'Diagnostic session ID'); const completedAt = eventTime(at); let replay = false;
  const updated = await updateJson(file, defaultPracticeRegistry(), current => {
    const registry = validatePracticeRegistry(current); const session = registry.sessions.find(item => item.id === sessionId); if (!session) throw new Error(`Unknown diagnostic session: ${sessionId}`);
    if (session.status === 'completed') { replay = true; return registry; } if (session.responses.length !== session.proposal.exercise_ids.length) throw new Error('Every diagnostic exercise requires a raw response before completion.');
    session.status = 'completed'; session.completed_at = completedAt; registry.updated_at = completedAt; return validatePracticeRegistry(registry);
  });
  const session = updated.sessions.find(item => item.id === sessionId); if (!replay) await audit(file, 'diagnostic.completed', 'session', sessionId, completedAt, { diagnostic_id: session.proposal.id, response_ids: session.responses.map(item => item.id) });
  return { status: replay ? 'already_completed' : 'completed', session };
}
export async function listDiagnosticSessions(file) { return (await readPracticeRegistry(file)).sessions.map(item => structuredClone(item)); }
export async function getDiagnosticSession(file, sessionId) { stable(sessionId, 'session', 'Diagnostic session ID'); const session = (await readPracticeRegistry(file)).sessions.find(item => item.id === sessionId); if (!session) throw new Error(`Unknown diagnostic session: ${sessionId}`); return structuredClone(session); }

async function audit(file, action, targetType, targetId, occurredAt, details) { await appendJsonl(practiceAuditFile(path.dirname(file)), { id: createStableId('audit'), action, target_type: targetType, target_id: targetId, occurred_at: occurredAt, details }); }
export async function listPracticeAudit(file) {
  const events = await readJsonl(practiceAuditFile(path.dirname(file))); const actions = new Set(['exercise.created', 'diagnostic.started', 'diagnostic.response_submitted', 'diagnostic.completed']);
  for (const value of events) { object(value, 'Practice audit event'); exact(value, ['id', 'action', 'target_type', 'target_id', 'occurred_at', 'details'], 'Practice audit event'); stable(value.id, 'audit', 'Practice audit event ID'); if (!actions.has(value.action)) throw new Error('Practice audit action is invalid.'); timestamp(value.occurred_at, 'Practice audit occurred_at'); object(value.details, 'Practice audit details'); }
  unique(events.map(item => item.id), 'Practice audit event IDs'); return structuredClone(events);
}
