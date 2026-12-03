import path from 'node:path';
import {
  appendJsonl,
  createStableId,
  readJson,
  readJsonl,
  updateJson,
  writeJson
} from './storage.mjs';
import { readCompetencyProfile } from './competencies.mjs';
import { readRequirementRegistry } from './requirements.mjs';

const CAMPAIGN_ID = /^campaign_[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const REQUIREMENT_ID = /^requirement_[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const COMPETENCY_ID = /^competency_[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const AUDIT_ID = /^audit_[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const TYPES = new Set(['general', 'single_company', 'multi_company']);
const STATUSES = new Set(['draft', 'active', 'paused', 'completed', 'archived']);
const TRANSITIONS = Object.freeze({
  draft: new Set(['active', 'archived']),
  active: new Set(['paused', 'completed', 'archived']),
  paused: new Set(['active', 'completed', 'archived']),
  completed: new Set(['active', 'archived']),
  archived: new Set()
});
const AUDIT_ACTIONS = new Set(['campaign.created', 'campaign.links_updated', 'campaign.transitioned']);

function object(value, label) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`${label} must be an object.`);
  return value;
}

function exactKeys(value, expected, label) {
  const actual = Object.keys(value).sort();
  const wanted = [...expected].sort();
  if (actual.length !== wanted.length || actual.some((key, index) => key !== wanted[index])) {
    throw new Error(`${label} contains unsupported or missing fields.`);
  }
}

function text(value, label, maximum) {
  if (typeof value !== 'string') throw new Error(`${label} must be text.`);
  const normalized = value.trim();
  if (!normalized || normalized.length > maximum || /\p{C}/u.test(normalized)) throw new Error(`${label} is invalid.`);
  return normalized;
}

function nullableText(value, label, maximum) {
  return value === null ? null : text(value, label, maximum);
}

function timestamp(value, label, nullable = false) {
  if (nullable && value === null) return null;
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T/.test(value) || !Number.isFinite(Date.parse(value))) {
    throw new Error(`${label} must be an ISO date-time.`);
  }
  return value;
}

function eventTime(value = new Date()) {
  const normalized = value instanceof Date ? value.toISOString() : value;
  return timestamp(normalized, 'Mutation time');
}

function stableId(value, pattern, label) {
  if (typeof value !== 'string' || !pattern.test(value)) throw new Error(`${label} is invalid.`);
  return value;
}

function unique(values, label) {
  if (new Set(values).size !== values.length) throw new Error(`${label} must not contain duplicates.`);
}

function stringArray(value, label, maximum, itemMaximum, pattern) {
  if (!Array.isArray(value) || value.length > maximum) throw new Error(`${label} are invalid.`);
  const normalized = value.map((item, index) => pattern
    ? stableId(item, pattern, `${label} item ${index + 1}`)
    : text(item, `${label} item ${index + 1}`, itemMaximum));
  unique(normalized, label);
  return normalized;
}

function validateCompanies(type, companies) {
  const normalized = stringArray(companies, 'Campaign companies', 50, 300);
  if (type === 'general' && normalized.length !== 0) throw new Error('General campaigns cannot have companies.');
  if (type === 'single_company' && normalized.length !== 1) throw new Error('Single-company campaigns require exactly one company.');
  if (type === 'multi_company' && normalized.length < 2) throw new Error('Multi-company campaigns require at least two companies.');
  return normalized;
}

export function validateCampaign(value) {
  object(value, 'Campaign');
  exactKeys(value, [
    'id', 'name', 'type', 'companies', 'role', 'level', 'requirement_ids', 'competency_ids',
    'status', 'created_at', 'updated_at'
  ], 'Campaign');
  stableId(value.id, CAMPAIGN_ID, 'Campaign ID');
  text(value.name, 'Campaign name', 300);
  if (!TYPES.has(value.type)) throw new Error('Campaign type is invalid.');
  validateCompanies(value.type, value.companies);
  text(value.role, 'Campaign role', 300);
  nullableText(value.level, 'Campaign level', 200);
  stringArray(value.requirement_ids, 'Campaign requirement IDs', 1000, 0, REQUIREMENT_ID);
  stringArray(value.competency_ids, 'Campaign competency IDs', 1000, 0, COMPETENCY_ID);
  if (!STATUSES.has(value.status)) throw new Error('Campaign status is invalid.');
  const created = timestamp(value.created_at, 'Campaign created_at');
  const updated = timestamp(value.updated_at, 'Campaign updated_at');
  if (Date.parse(updated) < Date.parse(created)) throw new Error('Campaign update cannot precede creation.');
  return structuredClone(value);
}

export function validateCampaignRegistry(value, knownRequirementIds, knownCompetencyIds) {
  object(value, 'Campaign registry');
  exactKeys(value, ['version', 'campaigns', 'updated_at'], 'Campaign registry');
  if (value.version !== 1) throw new Error('Unsupported campaign registry version.');
  if (!Array.isArray(value.campaigns)) throw new Error('Campaign registry collection is invalid.');
  const campaigns = value.campaigns.map(validateCampaign);
  unique(campaigns.map(item => item.id), 'Campaign IDs');
  for (const campaign of campaigns) {
    if (knownRequirementIds) {
      for (const id of campaign.requirement_ids) {
        if (!knownRequirementIds.has(id)) throw new Error(`Campaign ${campaign.id} references unknown requirement ${id}.`);
      }
    }
    if (knownCompetencyIds) {
      for (const id of campaign.competency_ids) {
        if (!knownCompetencyIds.has(id)) throw new Error(`Campaign ${campaign.id} references unknown competency ${id}.`);
      }
    }
  }
  timestamp(value.updated_at, 'Campaign registry updated_at');
  return { version: 1, campaigns, updated_at: value.updated_at };
}

export function defaultCampaignRegistry() {
  return { version: 1, campaigns: [], updated_at: new Date().toISOString() };
}

export function campaignRegistryFile(memoryDir) {
  return path.join(memoryDir, 'campaigns.json');
}

export function campaignAuditFile(memoryDir) {
  return path.join(memoryDir, 'campaign-audit.jsonl');
}

function auditFileFor(registryFile) {
  return campaignAuditFile(path.dirname(registryFile));
}

async function domainState(competencyFile, requirementFile) {
  const [profile, requirements] = await Promise.all([
    readCompetencyProfile(competencyFile),
    readRequirementRegistry(requirementFile, competencyFile)
  ]);
  return {
    profile,
    requirements,
    competencyIds: new Set(profile.competencies.map(item => item.id)),
    requirementIds: new Set(requirements.requirements.map(item => item.id))
  };
}

export async function initializeCampaignRegistry(memoryDir, competencyFile, requirementFile) {
  const file = campaignRegistryFile(memoryDir);
  const existing = await readJson(file, null);
  if (existing === null) await writeJson(file, defaultCampaignRegistry());
  else {
    const state = await domainState(competencyFile, requirementFile);
    validateCampaignRegistry(existing, state.requirementIds, state.competencyIds);
  }
  return file;
}

export async function readCampaignRegistry(file, competencyFile, requirementFile) {
  const state = await domainState(competencyFile, requirementFile);
  return validateCampaignRegistry(await readJson(file), state.requirementIds, state.competencyIds);
}

function campaignInScope(campaign, requirement) {
  const company = requirement.scope.company;
  if (campaign.type === 'general') return company === null;
  return company === null || campaign.companies.includes(company);
}

function validateCampaignLinks(campaign, requirementRegistry, { requireActive = false } = {}) {
  const requirements = new Map(requirementRegistry.requirements.map(item => [item.id, item]));
  const competencyIds = new Set(campaign.competency_ids);
  for (const id of campaign.requirement_ids) {
    const linked = requirements.get(id);
    if (!linked) throw new Error(`Unknown campaign requirement: ${id}`);
    const requirement = requireActive ? resolveRequirement(id, requirements) : linked;
    if (requireActive && requirement.status !== 'active') throw new Error(`Campaign requirement must be active: ${id}`);
    if (!campaignInScope(campaign, requirement)) throw new Error(`Requirement ${id} is outside the campaign company scope.`);
    for (const linkedId of requirement.competency_ids) {
      if (!competencyIds.has(linkedId)) throw new Error(`Campaign must include linked competency ${linkedId}.`);
    }
  }
}

async function updateValidatedRegistry(file, competencyFile, requirementFile, update) {
  // Reject an already-damaged audit log before changing authoritative state.
  // This is a preflight, not a transaction across the two files.
  await readJsonl(auditFileFor(file));
  const state = await domainState(competencyFile, requirementFile);
  return updateJson(file, defaultCampaignRegistry(), current => {
    const registry = validateCampaignRegistry(current, state.requirementIds, state.competencyIds);
    return validateCampaignRegistry(update(registry, state), state.requirementIds, state.competencyIds);
  });
}

function campaignFromInput(id, input, occurredAt) {
  object(input, 'Campaign input');
  exactKeys(input, [
    'name', 'type', 'companies', 'role', 'level', 'requirement_ids', 'competency_ids'
  ], 'Campaign input');
  return validateCampaign({
    id,
    ...structuredClone(input),
    status: 'draft',
    created_at: occurredAt,
    updated_at: occurredAt
  });
}

async function auditMutation(file, action, targetId, occurredAt, details) {
  await appendJsonl(auditFileFor(file), {
    id: createStableId('audit'),
    action,
    target_type: 'campaign',
    target_id: targetId,
    occurred_at: occurredAt,
    details: structuredClone(details)
  });
}

export async function createCampaign(file, competencyFile, requirementFile, input, { at } = {}) {
  const occurredAt = eventTime(at);
  const campaignId = createStableId('campaign');
  const campaign = campaignFromInput(campaignId, input, occurredAt);
  const updated = await updateValidatedRegistry(file, competencyFile, requirementFile, (registry, state) => {
    validateCampaignLinks(campaign, state.requirements, { requireActive: true });
    registry.campaigns.push(campaign);
    registry.updated_at = occurredAt;
    return registry;
  });
  await auditMutation(file, 'campaign.created', campaignId, occurredAt, {
    type: campaign.type,
    companies: campaign.companies,
    requirement_ids: campaign.requirement_ids,
    competency_ids: campaign.competency_ids
  });
  return updated.campaigns.find(item => item.id === campaignId);
}

export async function updateCampaignLinks(file, competencyFile, requirementFile, campaignId, input, { at } = {}) {
  stableId(campaignId, CAMPAIGN_ID, 'Campaign ID');
  object(input, 'Campaign link update');
  exactKeys(input, ['requirement_ids', 'competency_ids'], 'Campaign link update');
  const requirementIds = stringArray(input.requirement_ids, 'Campaign requirement IDs', 1000, 0, REQUIREMENT_ID);
  const competencyIds = stringArray(input.competency_ids, 'Campaign competency IDs', 1000, 0, COMPETENCY_ID);
  const occurredAt = eventTime(at);
  const updated = await updateValidatedRegistry(file, competencyFile, requirementFile, (registry, state) => {
    const campaign = registry.campaigns.find(item => item.id === campaignId);
    if (!campaign) throw new Error(`Unknown campaign: ${campaignId}`);
    if (campaign.status === 'archived') throw new Error('Archived campaigns cannot be changed.');
    campaign.requirement_ids = requirementIds;
    campaign.competency_ids = competencyIds;
    validateCampaignLinks(campaign, state.requirements, { requireActive: true });
    campaign.updated_at = occurredAt;
    registry.updated_at = occurredAt;
    return registry;
  });
  await auditMutation(file, 'campaign.links_updated', campaignId, occurredAt, {
    requirement_ids: requirementIds,
    competency_ids: competencyIds
  });
  return updated.campaigns.find(item => item.id === campaignId);
}

export async function transitionCampaign(file, competencyFile, requirementFile, campaignId, targetStatus, { confirmed = false, at } = {}) {
  stableId(campaignId, CAMPAIGN_ID, 'Campaign ID');
  if (!STATUSES.has(targetStatus)) throw new Error('Campaign target status is invalid.');
  if (targetStatus === 'archived' && confirmed !== true) throw new Error('Campaign archival requires explicit confirmation.');
  const occurredAt = eventTime(at);
  let previousStatus;
  const updated = await updateValidatedRegistry(file, competencyFile, requirementFile, (registry, state) => {
    const campaign = registry.campaigns.find(item => item.id === campaignId);
    if (!campaign) throw new Error(`Unknown campaign: ${campaignId}`);
    previousStatus = campaign.status;
    if (!TRANSITIONS[previousStatus].has(targetStatus)) {
      throw new Error(`Campaign cannot transition from ${previousStatus} to ${targetStatus}.`);
    }
    if (targetStatus === 'active') {
      if (!campaign.requirement_ids.length || !campaign.competency_ids.length) {
        throw new Error('Active campaigns require linked requirements and competencies.');
      }
      validateCampaignLinks(campaign, state.requirements, { requireActive: true });
    }
    campaign.status = targetStatus;
    campaign.updated_at = occurredAt;
    registry.updated_at = occurredAt;
    return registry;
  });
  await auditMutation(file, 'campaign.transitioned', campaignId, occurredAt, {
    previous_status: previousStatus,
    status: targetStatus
  });
  return updated.campaigns.find(item => item.id === campaignId);
}

export async function listCampaigns(file, competencyFile, requirementFile, { status, type, includeArchived = false } = {}) {
  if (status !== undefined && !STATUSES.has(status)) throw new Error('Campaign status filter is invalid.');
  if (type !== undefined && !TYPES.has(type)) throw new Error('Campaign type filter is invalid.');
  if (typeof includeArchived !== 'boolean') throw new Error('includeArchived must be boolean.');
  const registry = await readCampaignRegistry(file, competencyFile, requirementFile);
  return registry.campaigns.filter(item => (
    (includeArchived || item.status !== 'archived')
    && (status === undefined || item.status === status)
    && (type === undefined || item.type === type)
  ));
}

function resolveRequirement(requirementId, requirementsById) {
  const seen = new Set();
  let current = requirementsById.get(requirementId);
  while (current?.status === 'corrected' && current.correction?.replaced_by_requirement_id) {
    if (seen.has(current.id)) throw new Error(`Requirement correction cycle detected at ${current.id}.`);
    seen.add(current.id);
    current = requirementsById.get(current.correction.replaced_by_requirement_id);
  }
  return current || null;
}

export async function getCampaignView(file, competencyFile, requirementFile, campaignId) {
  stableId(campaignId, CAMPAIGN_ID, 'Campaign ID');
  const [registry, state] = await Promise.all([
    readCampaignRegistry(file, competencyFile, requirementFile),
    domainState(competencyFile, requirementFile)
  ]);
  const campaign = registry.campaigns.find(item => item.id === campaignId);
  if (!campaign) throw new Error(`Unknown campaign: ${campaignId}`);
  const requirementsById = new Map(state.requirements.requirements.map(item => [item.id, item]));
  const active = [];
  const unavailable = [];
  for (const linkedId of campaign.requirement_ids) {
    const resolved = resolveRequirement(linkedId, requirementsById);
    if (!resolved || resolved.status !== 'active' || !campaignInScope(campaign, resolved)) {
      unavailable.push(linkedId);
    } else if (!active.some(item => item.id === resolved.id)) {
      active.push(resolved);
    }
  }
  const general = active.filter(item => item.scope.company === null);
  const companySpecific = campaign.companies.map(company => {
    const requirements = active.filter(item => item.scope.company === company);
    return {
      company,
      requirement_ids: requirements.map(item => item.id).sort(),
      competency_ids: [...new Set(requirements.flatMap(item => item.competency_ids))].sort()
    };
  });
  const competencyScopes = new Map();
  for (const requirement of active) {
    const scope = requirement.scope.company || '__general__';
    for (const id of requirement.competency_ids) {
      if (!competencyScopes.has(id)) competencyScopes.set(id, new Set());
      competencyScopes.get(id).add(scope);
    }
  }
  const sharedCompetencyIds = [...competencyScopes.entries()]
    .filter(([, scopes]) => scopes.has('__general__') || scopes.size > 1)
    .map(([id]) => id)
    .sort();
  const overlapCandidates = new Map();
  for (const requirement of active.filter(item => item.scope.company !== null)) {
    const competencyIds = [...requirement.competency_ids].sort();
    const key = `${requirement.normalization.key}\u0000${competencyIds.join(':')}`;
    if (!overlapCandidates.has(key)) {
      overlapCandidates.set(key, {
        normalization_key: requirement.normalization.key,
        competency_ids: competencyIds,
        requirement_ids: [],
        companies: new Set()
      });
    }
    const group = overlapCandidates.get(key);
    group.requirement_ids.push(requirement.id);
    group.companies.add(requirement.scope.company);
  }
  const sharedRequirementGroups = [...overlapCandidates.values()]
    .filter(group => group.companies.size > 1)
    .map(group => ({
      normalization_key: group.normalization_key,
      competency_ids: group.competency_ids,
      requirement_ids: group.requirement_ids.sort(),
      companies: [...group.companies].sort()
    }))
    .sort((left, right) => left.normalization_key.localeCompare(right.normalization_key));
  const competenciesById = new Map(state.profile.competencies.map(item => [item.id, item]));
  return {
    campaign: structuredClone(campaign),
    requirements: active.map(item => structuredClone(item)),
    competencies: campaign.competency_ids.map(id => structuredClone(competenciesById.get(id))),
    shared: {
      general_requirement_ids: general.map(item => item.id).sort(),
      requirement_groups: sharedRequirementGroups,
      competency_ids: sharedCompetencyIds
    },
    company_specific: companySpecific,
    unavailable_requirement_ids: unavailable.sort()
  };
}

function validateAuditEvent(value) {
  object(value, 'Campaign audit event');
  exactKeys(value, ['id', 'action', 'target_type', 'target_id', 'occurred_at', 'details'], 'Campaign audit event');
  stableId(value.id, AUDIT_ID, 'Campaign audit event ID');
  if (!AUDIT_ACTIONS.has(value.action)) throw new Error('Campaign audit action is invalid.');
  if (value.target_type !== 'campaign') throw new Error('Campaign audit target type is invalid.');
  stableId(value.target_id, CAMPAIGN_ID, 'Campaign audit target ID');
  timestamp(value.occurred_at, 'Campaign audit occurred_at');
  object(value.details, 'Campaign audit details');
  return structuredClone(value);
}

export async function listCampaignAudit(file) {
  const events = (await readJsonl(auditFileFor(file))).map(validateAuditEvent);
  unique(events.map(item => item.id), 'Campaign audit event IDs');
  return events;
}
