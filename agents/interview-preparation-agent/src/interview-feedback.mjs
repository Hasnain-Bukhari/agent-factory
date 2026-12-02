import path from 'node:path';
import { createHash } from 'node:crypto';
import { readCampaignRegistry } from './campaigns.mjs';
import { appendJsonl, createStableId, readJson, readJsonl, updateJson, writeJson } from './storage.mjs';

const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}';
const ID = Object.freeze({
  proposal: new RegExp(`^feedback-proposal_${UUID}$`),
  feedback: new RegExp(`^feedback_${UUID}$`),
  entry: new RegExp(`^feedback-entry_${UUID}$`),
  campaign: new RegExp(`^campaign_${UUID}$`),
  audit: new RegExp(`^audit_${UUID}$`)
});
const ENTRY_TYPES = new Set(['recollection', 'direct_feedback', 'outcome', 'stage_change']);
const SOURCE_KINDS = new Set(['owner_recollection', 'interviewer', 'recruiter', 'company_system']);
const DIRECT_SOURCE_KINDS = new Set(['interviewer', 'recruiter']);
const CHANNELS = new Set(['verbal', 'email', 'chat', 'portal', 'phone', 'video', 'in_person', 'other']);
const OUTCOMES = new Set(['pending', 'advanced', 'rejected', 'offer', 'withdrawn', 'cancelled', 'unknown']);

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

function text(value, label, maximum, nullable = false) {
  if (nullable && value === null) return null;
  if (typeof value !== 'string') throw new Error(`${label} must be text.`);
  const normalized = value.trim();
  if (!normalized || normalized.length > maximum || /\p{C}/u.test(normalized)) throw new Error(`${label} is invalid.`);
  return normalized;
}

function rawText(value, label) {
  if (typeof value !== 'string' || !value.trim() || value.length > 20_000
    || /\p{C}/u.test(value.replace(/[\n\r\t]/gu, ''))) {
    throw new Error(`${label} is invalid.`);
  }
  return value;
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

function same(left, right) {
  return JSON.stringify(left) === JSON.stringify(right);
}

function digest(value) {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

function validateSource(value) {
  object(value, 'Interview feedback source');
  exact(value, ['kind', 'label', 'channel'], 'Interview feedback source');
  if (!SOURCE_KINDS.has(value.kind)) throw new Error('Interview feedback source kind is invalid.');
  text(value.label, 'Interview feedback source label', 500);
  if (!CHANNELS.has(value.channel)) throw new Error('Interview feedback source channel is invalid.');
  return structuredClone(value);
}

function validateEntry(value) {
  object(value, 'Interview feedback entry');
  exact(value, [
    'id', 'type', 'raw_text', 'source', 'observed_at', 'outcome', 'from_stage', 'to_stage'
  ], 'Interview feedback entry');
  stable(value.id, 'entry', 'Interview feedback entry ID');
  if (!ENTRY_TYPES.has(value.type)) throw new Error('Interview feedback entry type is invalid.');
  rawText(value.raw_text, 'Interview feedback raw text');
  const source = validateSource(value.source);
  timestamp(value.observed_at, 'Interview feedback observed_at');

  if (value.type === 'recollection') {
    if (source.kind !== 'owner_recollection') throw new Error('Recollection entries require an owner recollection source.');
    if (value.outcome !== null || value.from_stage !== null || value.to_stage !== null) throw new Error('Recollection entry details are invalid.');
  } else if (value.type === 'direct_feedback') {
    if (!DIRECT_SOURCE_KINDS.has(source.kind)) throw new Error('Direct feedback requires an interviewer or recruiter source.');
    if (value.outcome !== null || value.from_stage !== null || value.to_stage !== null) throw new Error('Direct feedback entry details are invalid.');
  } else if (value.type === 'outcome') {
    if (!OUTCOMES.has(value.outcome)) throw new Error('Interview outcome is invalid.');
    if (value.from_stage !== null || value.to_stage !== null) throw new Error('Outcome entry stage details are invalid.');
  } else {
    text(value.from_stage, 'Previous interview stage', 300, true);
    text(value.to_stage, 'New interview stage', 300);
    if (value.from_stage === value.to_stage) throw new Error('Interview stage change must change the stage.');
    if (value.outcome !== null) throw new Error('Stage-change outcome detail must be null.');
  }
  return structuredClone(value);
}

export function validateInterviewFeedbackProposal(value) {
  object(value, 'Interview feedback proposal');
  exact(value, [
    'schema_version', 'id', 'feedback_id', 'campaign_id', 'campaign_updated_at', 'campaign_digest',
    'company', 'interview_at', 'entries', 'created_at'
  ], 'Interview feedback proposal');
  if (value.schema_version !== 1) throw new Error('Unsupported interview feedback proposal version.');
  stable(value.id, 'proposal', 'Interview feedback proposal ID');
  stable(value.feedback_id, 'feedback', 'Interview feedback ID');
  stable(value.campaign_id, 'campaign', 'Interview feedback campaign ID');
  timestamp(value.campaign_updated_at, 'Interview feedback campaign_updated_at');
  if (typeof value.campaign_digest !== 'string' || !/^[0-9a-f]{64}$/.test(value.campaign_digest)) throw new Error('Interview feedback campaign digest is invalid.');
  text(value.company, 'Interview feedback company', 300);
  const interviewAt = timestamp(value.interview_at, 'Interview feedback interview_at');
  if (!Array.isArray(value.entries) || !value.entries.length || value.entries.length > 100) throw new Error('Interview feedback entries are invalid.');
  const entries = value.entries.map(validateEntry);
  unique(entries.map(item => item.id), 'Interview feedback entry IDs');
  const createdAt = timestamp(value.created_at, 'Interview feedback created_at');
  if (Date.parse(interviewAt) > Date.parse(createdAt)) throw new Error('Interview feedback cannot be created before the interview.');
  if (Date.parse(value.campaign_updated_at) > Date.parse(createdAt)) throw new Error('Interview feedback cannot predate its campaign review.');
  if (entries.some(item => Date.parse(item.observed_at) < Date.parse(interviewAt))) throw new Error('Interview feedback observations cannot precede the interview.');
  if (entries.some(item => Date.parse(item.observed_at) > Date.parse(createdAt))) throw new Error('Interview feedback cannot include future observations.');
  return { ...structuredClone(value), entries };
}

function validateRecord(value) {
  object(value, 'Interview feedback record');
  exact(value, ['proposal', 'status', 'approved_at'], 'Interview feedback record');
  const proposal = validateInterviewFeedbackProposal(value.proposal);
  if (value.status !== 'approved') throw new Error('Interview feedback record status is invalid.');
  const approvedAt = timestamp(value.approved_at, 'Interview feedback approved_at');
  if (Date.parse(approvedAt) < Date.parse(proposal.created_at)) throw new Error('Interview feedback approval cannot precede its proposal.');
  return { proposal, status: 'approved', approved_at: approvedAt };
}

export function validateInterviewFeedbackRegistry(value) {
  object(value, 'Interview feedback registry');
  exact(value, ['version', 'records', 'updated_at'], 'Interview feedback registry');
  if (value.version !== 1 || !Array.isArray(value.records)) throw new Error('Unsupported interview feedback registry version.');
  const records = value.records.map(validateRecord);
  unique(records.map(item => item.proposal.id), 'Interview feedback proposal IDs');
  unique(records.map(item => item.proposal.feedback_id), 'Interview feedback IDs');
  timestamp(value.updated_at, 'Interview feedback registry updated_at');
  return { version: 1, records, updated_at: value.updated_at };
}

export const defaultInterviewFeedbackRegistry = () => ({ version: 1, records: [], updated_at: new Date().toISOString() });
export const interviewFeedbackRegistryFile = memoryDir => path.join(memoryDir, 'interview-feedback.json');
export const interviewFeedbackAuditFile = memoryDir => path.join(memoryDir, 'interview-feedback-audit.jsonl');

export async function initializeInterviewFeedbackRegistry(memoryDir) {
  const file = interviewFeedbackRegistryFile(memoryDir);
  const current = await readJson(file, null);
  if (current === null) await writeJson(file, defaultInterviewFeedbackRegistry());
  else validateInterviewFeedbackRegistry(current);
  return file;
}

export async function readInterviewFeedbackRegistry(file) {
  return validateInterviewFeedbackRegistry(await readJson(file));
}

function verifyCampaign(proposal, campaign) {
  if (campaign.type === 'general' || !campaign.companies.includes(proposal.company)) {
    throw new Error('Interview feedback company is outside the linked campaign.');
  }
  if (proposal.campaign_updated_at !== campaign.updated_at || proposal.campaign_digest !== digest(campaign)) {
    throw new Error('The linked campaign changed after interview feedback review.');
  }
}

export async function previewInterviewFeedback(campaignFile, competencyFile, requirementFile, input, { at } = {}) {
  object(input, 'Interview feedback input');
  exact(input, ['campaign_id', 'company', 'interview_at', 'entries'], 'Interview feedback input');
  stable(input.campaign_id, 'campaign', 'Interview feedback campaign ID');
  text(input.company, 'Interview feedback company', 300);
  timestamp(input.interview_at, 'Interview feedback interview_at');
  if (!Array.isArray(input.entries) || !input.entries.length || input.entries.length > 100) throw new Error('Interview feedback entries are invalid.');
  const registry = await readCampaignRegistry(campaignFile, competencyFile, requirementFile);
  const campaign = registry.campaigns.find(item => item.id === input.campaign_id);
  if (!campaign) throw new Error('Interview feedback references an unknown campaign.');
  if (campaign.type === 'general' || !campaign.companies.includes(input.company)) throw new Error('Interview feedback company is outside the linked campaign.');
  const entries = input.entries.map((entry, index) => {
    object(entry, `Interview feedback input entry ${index + 1}`);
    exact(entry, ['type', 'raw_text', 'source', 'observed_at', 'outcome', 'from_stage', 'to_stage'], `Interview feedback input entry ${index + 1}`);
    return validateEntry({ id: createStableId('feedback-entry'), ...structuredClone(entry) });
  });
  const proposal = validateInterviewFeedbackProposal({
    schema_version: 1,
    id: createStableId('feedback-proposal'),
    feedback_id: createStableId('feedback'),
    campaign_id: campaign.id,
    campaign_updated_at: campaign.updated_at,
    campaign_digest: digest(campaign),
    company: input.company,
    interview_at: input.interview_at,
    entries,
    created_at: eventTime(at)
  });
  verifyCampaign(proposal, campaign);
  return proposal;
}

export async function saveInterviewFeedback(file, campaignFile, competencyFile, requirementFile, proposalValue, { confirmed = false, at } = {}) {
  if (confirmed !== true) throw new Error('Saving interview feedback requires explicit owner confirmation.');
  const proposal = validateInterviewFeedbackProposal(proposalValue);
  const approvedAt = eventTime(at);
  if (Date.parse(approvedAt) < Date.parse(proposal.created_at)) throw new Error('Interview feedback approval cannot precede its proposal.');
  const campaigns = await readCampaignRegistry(campaignFile, competencyFile, requirementFile);
  const campaign = campaigns.campaigns.find(item => item.id === proposal.campaign_id);
  if (!campaign) throw new Error('Interview feedback references an unknown campaign.');
  verifyCampaign(proposal, campaign);

  let replay = false;
  const updated = await updateJson(file, defaultInterviewFeedbackRegistry(), current => {
    const registry = validateInterviewFeedbackRegistry(current);
    const existing = registry.records.find(item => item.proposal.id === proposal.id || item.proposal.feedback_id === proposal.feedback_id);
    if (existing) {
      if (!same(existing.proposal, proposal)) throw new Error('Interview feedback ID is already linked to different content.');
      replay = true;
      return registry;
    }
    registry.records.push(validateRecord({ proposal, status: 'approved', approved_at: approvedAt }));
    registry.updated_at = approvedAt;
    return validateInterviewFeedbackRegistry(registry);
  });
  const record = updated.records.find(item => item.proposal.feedback_id === proposal.feedback_id);
  if (!replay) {
    await appendJsonl(interviewFeedbackAuditFile(path.dirname(file)), {
      id: createStableId('audit'),
      action: 'interview_feedback.approved',
      target_type: 'feedback',
      target_id: proposal.feedback_id,
      occurred_at: approvedAt,
      details: {
        campaign_id: proposal.campaign_id,
        company: proposal.company,
        entry_ids: proposal.entries.map(item => item.id),
        entry_types: proposal.entries.map(item => item.type)
      }
    });
  }
  return { status: replay ? 'already_saved' : 'saved', record };
}

export async function listInterviewFeedback(file, { campaignId, company, entryType } = {}) {
  if (campaignId !== undefined) stable(campaignId, 'campaign', 'Interview feedback filter campaign ID');
  if (company !== undefined) text(company, 'Interview feedback filter company', 300);
  if (entryType !== undefined && !ENTRY_TYPES.has(entryType)) throw new Error('Interview feedback filter entry type is invalid.');
  return (await readInterviewFeedbackRegistry(file)).records.filter(record => (
    (campaignId === undefined || record.proposal.campaign_id === campaignId)
    && (company === undefined || record.proposal.company === company)
    && (entryType === undefined || record.proposal.entries.some(entry => entry.type === entryType))
  )).map(record => structuredClone(record));
}

export async function getInterviewFeedback(file, feedbackId) {
  stable(feedbackId, 'feedback', 'Interview feedback ID');
  const record = (await readInterviewFeedbackRegistry(file)).records.find(item => item.proposal.feedback_id === feedbackId);
  if (!record) throw new Error('Interview feedback was not found.');
  return structuredClone(record);
}

export async function listInterviewFeedbackAudit(file) {
  const events = await readJsonl(interviewFeedbackAuditFile(path.dirname(file)));
  for (const event of events) {
    object(event, 'Interview feedback audit event');
    exact(event, ['id', 'action', 'target_type', 'target_id', 'occurred_at', 'details'], 'Interview feedback audit event');
    stable(event.id, 'audit', 'Interview feedback audit ID');
    if (event.action !== 'interview_feedback.approved' || event.target_type !== 'feedback') throw new Error('Interview feedback audit event is invalid.');
    stable(event.target_id, 'feedback', 'Interview feedback audit target ID');
    timestamp(event.occurred_at, 'Interview feedback audit occurred_at');
    object(event.details, 'Interview feedback audit details');
    exact(event.details, ['campaign_id', 'company', 'entry_ids', 'entry_types'], 'Interview feedback audit details');
    stable(event.details.campaign_id, 'campaign', 'Interview feedback audit campaign ID');
    text(event.details.company, 'Interview feedback audit company', 300);
    if (!Array.isArray(event.details.entry_ids) || !event.details.entry_ids.length) throw new Error('Interview feedback audit entry IDs are invalid.');
    event.details.entry_ids.forEach(id => stable(id, 'entry', 'Interview feedback audit entry ID'));
    if (!Array.isArray(event.details.entry_types) || event.details.entry_types.length !== event.details.entry_ids.length
      || event.details.entry_types.some(type => !ENTRY_TYPES.has(type))) throw new Error('Interview feedback audit entry types are invalid.');
  }
  unique(events.map(item => item.id), 'Interview feedback audit IDs');
  return structuredClone(events);
}
