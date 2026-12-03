import path from 'node:path';
import { createHash } from 'node:crypto';
import { getInterviewFeedback } from './interview-feedback.mjs';
import { appendJsonl, createStableId, readJson, readJsonl, updateJson, writeJson } from './storage.mjs';

const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}';
const ID = Object.freeze({
  proposal: new RegExp(`^inference-proposal_${UUID}$`),
  inference: new RegExp(`^inference_${UUID}$`),
  feedback: new RegExp(`^feedback_${UUID}$`),
  entry: new RegExp(`^feedback-entry_${UUID}$`),
  audit: new RegExp(`^audit_${UUID}$`)
});
const CONFIDENCE = new Set(['low', 'medium', 'high']);
const FACT_TYPES = new Set(['direct_feedback', 'outcome', 'stage_change']);

function object(value, label) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`${label} must be an object.`);
  return value;
}

function exact(value, fields, label) {
  const actual = Object.keys(value).sort();
  const expected = [...fields].sort();
  if (actual.length !== expected.length || actual.some((key, index) => key !== expected[index])) {
    throw new Error(`${label} contains unsupported or missing fields.`);
  }
}

function text(value, label, maximum) {
  if (typeof value !== 'string') throw new Error(`${label} must be text.`);
  const normalized = value.trim();
  if (!normalized || normalized.length > maximum || /\p{C}/u.test(normalized)) throw new Error(`${label} is invalid.`);
  return normalized;
}

function timestamp(value, label) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T/.test(value) || !Number.isFinite(Date.parse(value))) {
    throw new Error(`${label} must be an ISO date-time.`);
  }
  return value;
}

function eventTime(value = new Date()) {
  return timestamp(value instanceof Date ? value.toISOString() : value, 'Mutation time');
}

function stable(value, kind, label) {
  if (typeof value !== 'string' || !ID[kind].test(value)) throw new Error(`${label} is invalid.`);
  return value;
}

function unique(values, label) {
  if (new Set(values).size !== values.length) throw new Error(`${label} must not contain duplicates.`);
}

function digest(value) {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

function same(left, right) {
  return JSON.stringify(left) === JSON.stringify(right);
}

function validateEvidenceRef(value) {
  object(value, 'Feedback inference evidence reference');
  exact(value, ['entry_id', 'excerpt'], 'Feedback inference evidence reference');
  stable(value.entry_id, 'entry', 'Feedback inference entry ID');
  text(value.excerpt, 'Feedback inference excerpt', 2000);
  return structuredClone(value);
}

function validateInference(value) {
  object(value, 'Feedback inference');
  exact(value, ['id', 'type', 'statement', 'evidence_refs', 'uncertainty', 'confidence'], 'Feedback inference');
  stable(value.id, 'inference', 'Feedback inference ID');
  if (value.type !== 'agent_inference') throw new Error('Feedback inference type must be agent_inference.');
  text(value.statement, 'Feedback inference statement', 4000);
  if (!Array.isArray(value.evidence_refs) || !value.evidence_refs.length || value.evidence_refs.length > 100) {
    throw new Error('Feedback inference evidence references are invalid.');
  }
  const refs = value.evidence_refs.map(validateEvidenceRef);
  unique(refs.map(item => `${item.entry_id}\u0000${item.excerpt}`), 'Feedback inference evidence references');
  text(value.uncertainty, 'Feedback inference uncertainty', 2000);
  if (!CONFIDENCE.has(value.confidence)) throw new Error('Feedback inference confidence is invalid.');
  return { ...structuredClone(value), evidence_refs: refs };
}

export function validateFeedbackInferenceProposal(value) {
  object(value, 'Feedback inference proposal');
  exact(value, [
    'schema_version', 'id', 'feedback_id', 'feedback_approved_at', 'feedback_digest', 'inferences', 'created_at'
  ], 'Feedback inference proposal');
  if (value.schema_version !== 1) throw new Error('Unsupported feedback inference proposal version.');
  stable(value.id, 'proposal', 'Feedback inference proposal ID');
  stable(value.feedback_id, 'feedback', 'Feedback inference feedback ID');
  timestamp(value.feedback_approved_at, 'Feedback inference feedback_approved_at');
  if (typeof value.feedback_digest !== 'string' || !/^[0-9a-f]{64}$/.test(value.feedback_digest)) {
    throw new Error('Feedback inference digest is invalid.');
  }
  if (!Array.isArray(value.inferences) || !value.inferences.length || value.inferences.length > 100) {
    throw new Error('Feedback inferences are invalid.');
  }
  const inferences = value.inferences.map(validateInference);
  unique(inferences.map(item => item.id), 'Feedback inference IDs');
  const createdAt = timestamp(value.created_at, 'Feedback inference created_at');
  if (Date.parse(createdAt) < Date.parse(value.feedback_approved_at)) {
    throw new Error('Feedback inference proposal cannot precede feedback approval.');
  }
  return { ...structuredClone(value), inferences };
}

function validateRecord(value) {
  object(value, 'Feedback inference record');
  exact(value, ['proposal', 'status', 'approved_at'], 'Feedback inference record');
  const proposal = validateFeedbackInferenceProposal(value.proposal);
  if (value.status !== 'approved') throw new Error('Feedback inference record status is invalid.');
  const approvedAt = timestamp(value.approved_at, 'Feedback inference approved_at');
  if (Date.parse(approvedAt) < Date.parse(proposal.created_at)) {
    throw new Error('Feedback inference approval cannot precede its proposal.');
  }
  return { proposal, status: 'approved', approved_at: approvedAt };
}

export function validateFeedbackInferenceRegistry(value) {
  object(value, 'Feedback inference registry');
  exact(value, ['version', 'records', 'updated_at'], 'Feedback inference registry');
  if (value.version !== 1 || !Array.isArray(value.records)) throw new Error('Unsupported feedback inference registry version.');
  const records = value.records.map(validateRecord);
  unique(records.map(item => item.proposal.id), 'Feedback inference proposal IDs');
  unique(records.flatMap(item => item.proposal.inferences.map(inference => inference.id)), 'Feedback inference IDs');
  timestamp(value.updated_at, 'Feedback inference registry updated_at');
  return { version: 1, records, updated_at: value.updated_at };
}

export const defaultFeedbackInferenceRegistry = () => ({ version: 1, records: [], updated_at: new Date().toISOString() });
export const feedbackInferenceRegistryFile = memoryDir => path.join(memoryDir, 'interview-inferences.json');
export const feedbackInferenceAuditFile = memoryDir => path.join(memoryDir, 'interview-inference-audit.jsonl');

export async function initializeFeedbackInferenceRegistry(memoryDir) {
  const file = feedbackInferenceRegistryFile(memoryDir);
  const current = await readJson(file, null);
  if (current === null) await writeJson(file, defaultFeedbackInferenceRegistry());
  else validateFeedbackInferenceRegistry(current);
  return file;
}

export async function readFeedbackInferenceRegistry(file) {
  return validateFeedbackInferenceRegistry(await readJson(file));
}

function verifyProposal(proposal, feedbackRecord) {
  if (proposal.feedback_approved_at !== feedbackRecord.approved_at
    || proposal.feedback_digest !== digest(feedbackRecord.proposal)) {
    throw new Error('Approved interview feedback changed after inference review.');
  }
  const entries = new Map(feedbackRecord.proposal.entries.map(item => [item.id, item]));
  for (const inference of proposal.inferences) {
    for (const ref of inference.evidence_refs) {
      const entry = entries.get(ref.entry_id);
      if (!entry || !entry.raw_text.includes(ref.excerpt)) {
        throw new Error('Feedback inference citation does not match the approved raw feedback.');
      }
    }
  }
}

export async function previewFeedbackInferences(feedbackFile, input, { at } = {}) {
  object(input, 'Feedback inference input');
  exact(input, ['feedback_id', 'inferences'], 'Feedback inference input');
  stable(input.feedback_id, 'feedback', 'Feedback inference input feedback ID');
  if (!Array.isArray(input.inferences) || !input.inferences.length || input.inferences.length > 100) {
    throw new Error('Feedback inference input items are invalid.');
  }
  const feedbackRecord = await getInterviewFeedback(feedbackFile, input.feedback_id);
  const inferences = input.inferences.map((inference, index) => {
    object(inference, `Feedback inference input item ${index + 1}`);
    exact(inference, ['statement', 'evidence_refs', 'uncertainty', 'confidence'], `Feedback inference input item ${index + 1}`);
    return validateInference({ id: createStableId('inference'), type: 'agent_inference', ...structuredClone(inference) });
  });
  const proposal = validateFeedbackInferenceProposal({
    schema_version: 1,
    id: createStableId('inference-proposal'),
    feedback_id: input.feedback_id,
    feedback_approved_at: feedbackRecord.approved_at,
    feedback_digest: digest(feedbackRecord.proposal),
    inferences,
    created_at: eventTime(at)
  });
  verifyProposal(proposal, feedbackRecord);
  return proposal;
}

export async function saveFeedbackInferences(file, feedbackFile, proposalValue, { confirmed = false, at } = {}) {
  if (confirmed !== true) throw new Error('Saving feedback inferences requires explicit owner confirmation.');
  const proposal = validateFeedbackInferenceProposal(proposalValue);
  const approvedAt = eventTime(at);
  if (Date.parse(approvedAt) < Date.parse(proposal.created_at)) {
    throw new Error('Feedback inference approval cannot precede its proposal.');
  }
  const feedbackRecord = await getInterviewFeedback(feedbackFile, proposal.feedback_id);
  verifyProposal(proposal, feedbackRecord);
  let replay = false;
  const updated = await updateJson(file, defaultFeedbackInferenceRegistry(), current => {
    const registry = validateFeedbackInferenceRegistry(current);
    const existing = registry.records.find(item => item.proposal.id === proposal.id);
    if (existing) {
      if (!same(existing.proposal, proposal)) throw new Error('Feedback inference proposal ID is linked to different content.');
      replay = true;
      return registry;
    }
    registry.records.push(validateRecord({ proposal, status: 'approved', approved_at: approvedAt }));
    registry.updated_at = approvedAt;
    return validateFeedbackInferenceRegistry(registry);
  });
  const record = updated.records.find(item => item.proposal.id === proposal.id);
  if (!replay) {
    await appendJsonl(feedbackInferenceAuditFile(path.dirname(file)), {
      id: createStableId('audit'),
      action: 'feedback_inference.approved',
      target_type: 'inference_proposal',
      target_id: proposal.id,
      occurred_at: approvedAt,
      details: { feedback_id: proposal.feedback_id, inference_ids: proposal.inferences.map(item => item.id) }
    });
  }
  return { status: replay ? 'already_saved' : 'saved', record };
}

export async function listFeedbackInferences(file, { feedbackId } = {}) {
  if (feedbackId !== undefined) stable(feedbackId, 'feedback', 'Feedback inference filter feedback ID');
  return (await readFeedbackInferenceRegistry(file)).records.filter(item => (
    feedbackId === undefined || item.proposal.feedback_id === feedbackId
  )).map(item => structuredClone(item));
}

export async function getClassifiedFeedbackView(feedbackFile, inferenceFile, feedbackId) {
  const [feedback, inferenceRecords] = await Promise.all([
    getInterviewFeedback(feedbackFile, feedbackId),
    listFeedbackInferences(inferenceFile, { feedbackId })
  ]);
  const rawEntries = feedback.proposal.entries.map(item => structuredClone(item));
  return {
    feedback_id: feedbackId,
    campaign_id: feedback.proposal.campaign_id,
    company: feedback.proposal.company,
    raw_entries: rawEntries,
    facts: rawEntries.filter(item => (
      FACT_TYPES.has(item.type) && item.source.kind !== 'owner_recollection'
    )).map(entry => ({ classification: 'sourced_fact', entry })),
    recollections: rawEntries.filter(item => (
      item.type === 'recollection' || item.source.kind === 'owner_recollection'
    )).map(entry => ({ classification: 'owner_recollection', entry })),
    inferences: inferenceRecords.flatMap(record => record.proposal.inferences.map(inference => ({
      classification: 'agent_inference',
      proposal_id: record.proposal.id,
      approved_at: record.approved_at,
      inference: structuredClone(inference)
    })))
  };
}

export async function listFeedbackInferenceAudit(file) {
  const events = await readJsonl(feedbackInferenceAuditFile(path.dirname(file)));
  for (const event of events) {
    object(event, 'Feedback inference audit event');
    exact(event, ['id', 'action', 'target_type', 'target_id', 'occurred_at', 'details'], 'Feedback inference audit event');
    stable(event.id, 'audit', 'Feedback inference audit ID');
    if (event.action !== 'feedback_inference.approved' || event.target_type !== 'inference_proposal') {
      throw new Error('Feedback inference audit event is invalid.');
    }
    stable(event.target_id, 'proposal', 'Feedback inference audit target ID');
    timestamp(event.occurred_at, 'Feedback inference audit occurred_at');
    object(event.details, 'Feedback inference audit details');
    exact(event.details, ['feedback_id', 'inference_ids'], 'Feedback inference audit details');
    stable(event.details.feedback_id, 'feedback', 'Feedback inference audit feedback ID');
    if (!Array.isArray(event.details.inference_ids) || !event.details.inference_ids.length) {
      throw new Error('Feedback inference audit inference IDs are invalid.');
    }
    event.details.inference_ids.forEach(id => stable(id, 'inference', 'Feedback inference audit inference ID'));
  }
  unique(events.map(item => item.id), 'Feedback inference audit IDs');
  return structuredClone(events);
}
