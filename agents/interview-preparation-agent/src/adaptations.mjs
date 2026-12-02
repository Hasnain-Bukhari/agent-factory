import path from 'node:path';
import { createHash } from 'node:crypto';
import { getInterviewFeedback } from './interview-feedback.mjs';
import { readPlanRegistry } from './plans.mjs';
import { appendJsonl, createStableId, readJson, readJsonl, updateJson, writeJson } from './storage.mjs';

const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}';
const ID = Object.freeze({
  proposal: new RegExp(`^adaptation-proposal_${UUID}$`), action: new RegExp(`^adaptation-action_${UUID}$`),
  feedback: new RegExp(`^feedback_${UUID}$`), entry: new RegExp(`^feedback-entry_${UUID}$`),
  campaign: new RegExp(`^campaign_${UUID}$`), plan: new RegExp(`^plan_${UUID}$`),
  planProposal: new RegExp(`^proposal_${UUID}$`), task: new RegExp(`^task_${UUID}$`), audit: new RegExp(`^audit_${UUID}$`)
});
const ACTION_TYPES = new Set(['plan_change', 'strategy_change']);
const SCOPES = new Set(['campaign', 'global']);
const DECISIONS = new Set(['accepted', 'rejected']);

function object(value, label) { if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`${label} must be an object.`); return value; }
function exact(value, fields, label) { const actual = Object.keys(value).sort(); const expected = [...fields].sort(); if (actual.length !== expected.length || actual.some((key, index) => key !== expected[index])) throw new Error(`${label} contains unsupported or missing fields.`); }
function text(value, label, maximum) { if (typeof value !== 'string') throw new Error(`${label} must be text.`); const normalized = value.trim(); if (!normalized || normalized.length > maximum || /\p{C}/u.test(normalized)) throw new Error(`${label} is invalid.`); return normalized; }
function timestamp(value, label) { if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T/.test(value) || !Number.isFinite(Date.parse(value))) throw new Error(`${label} must be an ISO date-time.`); return value; }
function eventTime(value = new Date()) { return timestamp(value instanceof Date ? value.toISOString() : value, 'Mutation time'); }
function stable(value, kind, label) { if (typeof value !== 'string' || !ID[kind].test(value)) throw new Error(`${label} is invalid.`); return value; }
function unique(values, label) { if (new Set(values).size !== values.length) throw new Error(`${label} must not contain duplicates.`); }
function digest(value) { return createHash('sha256').update(JSON.stringify(value)).digest('hex'); }
function same(left, right) { return JSON.stringify(left) === JSON.stringify(right); }

function idArray(value, kind, label, minimum = 0) {
  if (!Array.isArray(value) || value.length < minimum || value.length > 100) throw new Error(`${label} are invalid.`);
  const result = value.map(item => stable(item, kind, `${label} item`)); unique(result, label); return result;
}

function validateAction(value) {
  object(value, 'Adaptation action');
  exact(value, ['id', 'type', 'scope', 'statement', 'rationale', 'campaign_id', 'plan_id', 'task_ids', 'feedback_entry_ids'], 'Adaptation action');
  stable(value.id, 'action', 'Adaptation action ID');
  if (!ACTION_TYPES.has(value.type)) throw new Error('Adaptation action type is invalid.');
  if (!SCOPES.has(value.scope)) throw new Error('Adaptation action scope is invalid.');
  text(value.statement, 'Adaptation action statement', 4000); text(value.rationale, 'Adaptation action rationale', 4000);
  stable(value.campaign_id, 'campaign', 'Adaptation action campaign ID');
  idArray(value.feedback_entry_ids, 'entry', 'Adaptation action feedback entry IDs', 1);
  if (value.type === 'plan_change') {
    if (value.scope !== 'campaign') throw new Error('Plan changes must be campaign-scoped.');
    stable(value.plan_id, 'plan', 'Adaptation action plan ID'); idArray(value.task_ids, 'task', 'Adaptation action task IDs', 1);
  } else {
    if (value.plan_id !== null || !Array.isArray(value.task_ids) || value.task_ids.length) throw new Error('Strategy changes cannot directly reference plan tasks.');
  }
  return structuredClone(value);
}

function validatePlanVersion(value) {
  object(value, 'Adaptation plan version'); exact(value, ['plan_id', 'proposal_id', 'approved_at', 'digest'], 'Adaptation plan version');
  stable(value.plan_id, 'plan', 'Adaptation plan version plan ID'); stable(value.proposal_id, 'planProposal', 'Adaptation plan version proposal ID');
  timestamp(value.approved_at, 'Adaptation plan version approved_at');
  if (typeof value.digest !== 'string' || !/^[0-9a-f]{64}$/.test(value.digest)) throw new Error('Adaptation plan version digest is invalid.');
  return structuredClone(value);
}

export function validateAdaptationProposal(value) {
  object(value, 'Adaptation proposal');
  exact(value, ['schema_version', 'id', 'feedback_id', 'feedback_approved_at', 'feedback_digest', 'title', 'actions', 'plan_versions', 'created_at'], 'Adaptation proposal');
  if (value.schema_version !== 1) throw new Error('Unsupported adaptation proposal version.');
  stable(value.id, 'proposal', 'Adaptation proposal ID'); stable(value.feedback_id, 'feedback', 'Adaptation proposal feedback ID');
  timestamp(value.feedback_approved_at, 'Adaptation proposal feedback_approved_at');
  if (typeof value.feedback_digest !== 'string' || !/^[0-9a-f]{64}$/.test(value.feedback_digest)) throw new Error('Adaptation feedback digest is invalid.');
  text(value.title, 'Adaptation proposal title', 300);
  if (!Array.isArray(value.actions) || !value.actions.length || value.actions.length > 100) throw new Error('Adaptation proposal actions are invalid.');
  const actions = value.actions.map(validateAction); unique(actions.map(item => item.id), 'Adaptation action IDs');
  if (!Array.isArray(value.plan_versions) || value.plan_versions.length > 100) throw new Error('Adaptation plan versions are invalid.');
  const planVersions = value.plan_versions.map(validatePlanVersion); unique(planVersions.map(item => item.plan_id), 'Adaptation plan version IDs');
  const referencedPlans = [...new Set(actions.filter(item => item.type === 'plan_change').map(item => item.plan_id))].sort();
  if (!same(referencedPlans, planVersions.map(item => item.plan_id).sort())) throw new Error('Adaptation plan versions must cover every referenced plan exactly once.');
  const createdAt = timestamp(value.created_at, 'Adaptation proposal created_at');
  if (Date.parse(createdAt) < Date.parse(value.feedback_approved_at)) throw new Error('Adaptation proposal cannot precede feedback approval.');
  return { ...structuredClone(value), actions, plan_versions: planVersions };
}

function validateRecord(value) {
  object(value, 'Adaptation record'); exact(value, ['proposal', 'status', 'decided_at', 'decision_reason'], 'Adaptation record');
  const proposal = validateAdaptationProposal(value.proposal);
  if (!DECISIONS.has(value.status)) throw new Error('Adaptation decision is invalid.');
  const decidedAt = timestamp(value.decided_at, 'Adaptation decided_at');
  if (Date.parse(decidedAt) < Date.parse(proposal.created_at)) throw new Error('Adaptation decision cannot precede its proposal.');
  text(value.decision_reason, 'Adaptation decision reason', 2000);
  return { proposal, status: value.status, decided_at: decidedAt, decision_reason: value.decision_reason };
}

export function validateAdaptationRegistry(value) {
  object(value, 'Adaptation registry'); exact(value, ['version', 'records', 'updated_at'], 'Adaptation registry');
  if (value.version !== 1 || !Array.isArray(value.records)) throw new Error('Unsupported adaptation registry version.');
  const records = value.records.map(validateRecord); unique(records.map(item => item.proposal.id), 'Adaptation proposal IDs');
  timestamp(value.updated_at, 'Adaptation registry updated_at'); return { version: 1, records, updated_at: value.updated_at };
}

export const defaultAdaptationRegistry = () => ({ version: 1, records: [], updated_at: new Date().toISOString() });
export const adaptationRegistryFile = memoryDir => path.join(memoryDir, 'improvement', 'adaptations.json');
export const adaptationAuditFile = memoryDir => path.join(memoryDir, 'improvement', 'adaptation-audit.jsonl');

export async function initializeAdaptationRegistry(memoryDir) {
  const file = adaptationRegistryFile(memoryDir); const current = await readJson(file, null);
  if (current === null) await writeJson(file, defaultAdaptationRegistry()); else validateAdaptationRegistry(current); return file;
}

export async function readAdaptationRegistry(file) { return validateAdaptationRegistry(await readJson(file)); }

async function sourceState(feedbackFile, planFile, feedbackId) {
  const [feedback, plans] = await Promise.all([getInterviewFeedback(feedbackFile, feedbackId), readPlanRegistry(planFile)]);
  return { feedback, plans, plansById: new Map(plans.plans.map(item => [item.proposal.plan_id, item])) };
}

function verifyProposal(proposal, state) {
  if (proposal.feedback_approved_at !== state.feedback.approved_at || proposal.feedback_digest !== digest(state.feedback.proposal)) throw new Error('Approved interview feedback changed after adaptation review.');
  const entryIds = new Set(state.feedback.proposal.entries.map(item => item.id));
  for (const action of proposal.actions) {
    if (action.campaign_id !== state.feedback.proposal.campaign_id || action.feedback_entry_ids.some(id => !entryIds.has(id))) throw new Error('Adaptation action is outside its approved feedback evidence.');
    if (action.type === 'plan_change') {
      const plan = state.plansById.get(action.plan_id);
      if (!plan || !plan.proposal.campaign_ids.includes(action.campaign_id)) throw new Error('Adaptation action references a plan outside the feedback campaign.');
      const tasks = new Set(plan.proposal.tasks.map(item => item.id));
      if (action.task_ids.some(id => !tasks.has(id))) throw new Error('Adaptation action references an unknown plan task.');
    }
  }
  for (const version of proposal.plan_versions) {
    const plan = state.plansById.get(version.plan_id);
    if (!plan || version.proposal_id !== plan.proposal.id || version.approved_at !== plan.approved_at || version.digest !== digest(plan.proposal)) throw new Error('An approved plan changed after adaptation review.');
  }
}

export async function previewAdaptation(feedbackFile, planFile, input, { at } = {}) {
  object(input, 'Adaptation input'); exact(input, ['feedback_id', 'title', 'actions'], 'Adaptation input');
  stable(input.feedback_id, 'feedback', 'Adaptation input feedback ID'); text(input.title, 'Adaptation input title', 300);
  if (!Array.isArray(input.actions) || !input.actions.length || input.actions.length > 100) throw new Error('Adaptation input actions are invalid.');
  const state = await sourceState(feedbackFile, planFile, input.feedback_id);
  const actions = input.actions.map((action, index) => {
    object(action, `Adaptation input action ${index + 1}`);
    exact(action, ['type', 'scope', 'statement', 'rationale', 'campaign_id', 'plan_id', 'task_ids', 'feedback_entry_ids'], `Adaptation input action ${index + 1}`);
    return validateAction({ id: createStableId('adaptation-action'), ...structuredClone(action) });
  });
  const planIds = [...new Set(actions.filter(item => item.type === 'plan_change').map(item => item.plan_id))].sort();
  const proposal = validateAdaptationProposal({
    schema_version: 1, id: createStableId('adaptation-proposal'), feedback_id: input.feedback_id,
    feedback_approved_at: state.feedback.approved_at, feedback_digest: digest(state.feedback.proposal), title: input.title, actions,
    plan_versions: planIds.map(planId => { const record = state.plansById.get(planId); if (!record) throw new Error('Adaptation input references an unknown plan.'); return { plan_id: planId, proposal_id: record.proposal.id, approved_at: record.approved_at, digest: digest(record.proposal) }; }),
    created_at: eventTime(at)
  });
  verifyProposal(proposal, state); return proposal;
}

export async function decideAdaptation(file, feedbackFile, planFile, proposalValue, decision, reason, { confirmed = false, at } = {}) {
  if (confirmed !== true) throw new Error('Deciding an adaptation requires explicit owner confirmation.');
  if (!DECISIONS.has(decision)) throw new Error('Adaptation decision must be accepted or rejected.');
  const proposal = validateAdaptationProposal(proposalValue); text(reason, 'Adaptation decision reason', 2000);
  const decidedAt = eventTime(at); if (Date.parse(decidedAt) < Date.parse(proposal.created_at)) throw new Error('Adaptation decision cannot precede its proposal.');
  const state = await sourceState(feedbackFile, planFile, proposal.feedback_id); verifyProposal(proposal, state);
  let replay = false;
  const updated = await updateJson(file, defaultAdaptationRegistry(), current => {
    const registry = validateAdaptationRegistry(current); const existing = registry.records.find(item => item.proposal.id === proposal.id);
    if (existing) {
      if (!same(existing.proposal, proposal) || existing.status !== decision || existing.decision_reason !== reason.trim()) throw new Error('Adaptation proposal already has a different decision.');
      replay = true; return registry;
    }
    registry.records.push(validateRecord({ proposal, status: decision, decided_at: decidedAt, decision_reason: reason.trim() })); registry.updated_at = decidedAt;
    return validateAdaptationRegistry(registry);
  });
  const record = updated.records.find(item => item.proposal.id === proposal.id);
  if (!replay) await appendJsonl(adaptationAuditFile(path.dirname(path.dirname(file))), { id: createStableId('audit'), action: `adaptation.${decision}`, target_type: 'adaptation_proposal', target_id: proposal.id, occurred_at: decidedAt, details: { feedback_id: proposal.feedback_id, action_ids: proposal.actions.map(item => item.id) } });
  return { status: replay ? 'already_decided' : decision, record };
}

export async function listAdaptations(file, { status, feedbackId } = {}) {
  if (status !== undefined && !DECISIONS.has(status)) throw new Error('Adaptation status filter is invalid.');
  if (feedbackId !== undefined) stable(feedbackId, 'feedback', 'Adaptation feedback filter ID');
  return (await readAdaptationRegistry(file)).records.filter(item => (status === undefined || item.status === status) && (feedbackId === undefined || item.proposal.feedback_id === feedbackId)).map(item => structuredClone(item));
}

async function acceptedActions(file, type) {
  return (await readAdaptationRegistry(file)).records.filter(item => item.status === 'accepted').flatMap(record => record.proposal.actions.filter(action => action.type === type).map(action => ({ ...structuredClone(action), proposal_id: record.proposal.id, feedback_id: record.proposal.feedback_id, accepted_at: record.decided_at })));
}

export const listAcceptedStrategies = file => acceptedActions(file, 'strategy_change');
export const listAcceptedPlanChanges = file => acceptedActions(file, 'plan_change');

export async function listAdaptationAudit(file) {
  const events = await readJsonl(adaptationAuditFile(path.dirname(path.dirname(file))));
  for (const event of events) {
    object(event, 'Adaptation audit event'); exact(event, ['id', 'action', 'target_type', 'target_id', 'occurred_at', 'details'], 'Adaptation audit event');
    stable(event.id, 'audit', 'Adaptation audit ID'); if (!['adaptation.accepted', 'adaptation.rejected'].includes(event.action) || event.target_type !== 'adaptation_proposal') throw new Error('Adaptation audit event is invalid.');
    stable(event.target_id, 'proposal', 'Adaptation audit target ID'); timestamp(event.occurred_at, 'Adaptation audit occurred_at'); object(event.details, 'Adaptation audit details');
  }
  unique(events.map(item => item.id), 'Adaptation audit IDs'); return structuredClone(events);
}
