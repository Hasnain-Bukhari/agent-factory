import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import {
  appendJsonl,
  createStableId,
  readJson,
  readJsonl,
  updateJson,
  writeJson
} from './storage.mjs';
import { readCampaignRegistry } from './campaigns.mjs';
import { PREPARATION_MODULES, readCompetencyProfile } from './competencies.mjs';
import { readPlanRegistry } from './plans.mjs';
import { inspectResourceCandidate, validateResourceInspection } from './resource-inspector.mjs';
import { readRequirementRegistry } from './requirements.mjs';

const ID = Object.freeze({
  resource: /^resource_[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
  assignment: /^assignment_[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
  campaign: /^campaign_[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
  requirement: /^requirement_[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
  competency: /^competency_[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
  plan: /^plan_[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
  task: /^task_[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
  audit: /^audit_[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
});
const RESOURCE_TYPES = new Set(['documentation', 'paper', 'standard', 'course', 'article', 'repository', 'practice']);
const AUTHORITIES = new Set(['primary', 'secondary']);
const MODULES = new Set(PREPARATION_MODULES);
const FRESHNESS_POLICIES = new Set(['stable', 'time_sensitive', 'manual']);
const ACCESS_STATUSES = new Set(['accessible', 'refresh_failed']);
const AUDIT_ACTIONS = new Set(['resource.approved', 'resource.refreshed', 'resource.refresh_failed']);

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
  const normalized = value instanceof Date ? value.toISOString() : value;
  if (typeof normalized !== 'string' || !/^\d{4}-\d{2}-\d{2}T/.test(normalized) || !Number.isFinite(Date.parse(normalized))) {
    throw new Error(`${label} must be an ISO date-time.`);
  }
  return normalized;
}

function eventTime(value = new Date()) {
  return timestamp(value, 'Mutation time');
}

function stableId(value, kind, label) {
  if (typeof value !== 'string' || !ID[kind].test(value)) throw new Error(`${label} is invalid.`);
  return value;
}

function unique(values, label) {
  if (new Set(values).size !== values.length) throw new Error(`${label} must not contain duplicates.`);
}

function idArray(value, kind, label, { minimum = 0, maximum = 1000 } = {}) {
  if (!Array.isArray(value) || value.length < minimum || value.length > maximum) throw new Error(`${label} are invalid.`);
  const items = value.map(item => stableId(item, kind, `${label} item`));
  unique(items, label);
  return items;
}

function stringArray(value, label, { minimum = 0, maximum = 50, itemMaximum = 300 } = {}) {
  if (!Array.isArray(value) || value.length < minimum || value.length > maximum) throw new Error(`${label} are invalid.`);
  const items = value.map((item, index) => text(item, `${label} item ${index + 1}`, itemMaximum));
  unique(items, label);
  return items;
}

function positiveInteger(value, label, maximum) {
  if (!Number.isSafeInteger(value) || value < 1 || value > maximum) throw new Error(`${label} is invalid.`);
  return value;
}

function validateCitation(value) {
  object(value, 'Resource citation');
  exactKeys(value, ['title', 'publisher', 'locator', 'retrieved_at'], 'Resource citation');
  text(value.title, 'Resource citation title', 300);
  text(value.publisher, 'Resource citation publisher', 300);
  const locator = new URL(text(value.locator, 'Resource citation locator', 2000));
  if (locator.protocol !== 'https:' || locator.username || locator.password) throw new Error('Resource citation locator is invalid.');
  timestamp(value.retrieved_at, 'Resource citation retrieved_at');
  return structuredClone(value);
}

function validateRelevance(value) {
  object(value, 'Resource relevance');
  exactKeys(value, [
    'summary', 'modules', 'campaign_ids', 'requirement_ids', 'competency_ids', 'plan_id', 'task_ids'
  ], 'Resource relevance');
  text(value.summary, 'Resource relevance summary', 2000);
  const modules = stringArray(value.modules, 'Resource modules', { minimum: 1, maximum: PREPARATION_MODULES.length, itemMaximum: 100 });
  if (modules.some(module => !MODULES.has(module))) throw new Error('Resource relevance module is invalid.');
  idArray(value.campaign_ids, 'campaign', 'Resource campaign IDs', { minimum: 1, maximum: 50 });
  idArray(value.requirement_ids, 'requirement', 'Resource requirement IDs', { minimum: 1 });
  idArray(value.competency_ids, 'competency', 'Resource competency IDs', { minimum: 1 });
  stableId(value.plan_id, 'plan', 'Resource plan ID');
  idArray(value.task_ids, 'task', 'Resource task IDs', { minimum: 1 });
  return structuredClone(value);
}

function validateFreshness(value) {
  object(value, 'Resource freshness');
  exactKeys(value, ['policy', 'refresh_interval_days', 'refresh_after'], 'Resource freshness');
  if (!FRESHNESS_POLICIES.has(value.policy)) throw new Error('Resource freshness policy is invalid.');
  if (value.policy === 'time_sensitive') positiveInteger(value.refresh_interval_days, 'Resource refresh interval', 3650);
  else if (value.refresh_interval_days !== null) throw new Error('Stable and manual resources cannot have a refresh interval.');
  timestamp(value.refresh_after, 'Resource refresh_after', true);
  if (value.policy === 'time_sensitive' && value.refresh_after === null) throw new Error('Time-sensitive resources require refresh_after.');
  if (value.policy !== 'time_sensitive' && value.refresh_after !== null) throw new Error('Only time-sensitive resources can have refresh_after.');
  return structuredClone(value);
}

function validateAccess(value) {
  object(value, 'Resource access');
  exactKeys(value, ['status', 'checked_at', 'error'], 'Resource access');
  if (!ACCESS_STATUSES.has(value.status)) throw new Error('Resource access status is invalid.');
  timestamp(value.checked_at, 'Resource access checked_at');
  nullableText(value.error, 'Resource access error', 1000);
  if (value.status === 'accessible' && value.error !== null) throw new Error('Accessible resources cannot have an access error.');
  if (value.status === 'refresh_failed' && value.error === null) throw new Error('Failed resource refresh requires an error.');
  return structuredClone(value);
}

export function validateResource(value) {
  object(value, 'Resource');
  exactKeys(value, [
    'id', 'assignment_id', 'resource_type', 'authority', 'publisher', 'citation', 'relevance',
    'estimated_effort_minutes', 'freshness', 'access', 'inspection_history', 'created_at', 'updated_at'
  ], 'Resource');
  stableId(value.id, 'resource', 'Resource ID');
  stableId(value.assignment_id, 'assignment', 'Resource assignment ID');
  if (!RESOURCE_TYPES.has(value.resource_type)) throw new Error('Resource type is invalid.');
  if (!AUTHORITIES.has(value.authority)) throw new Error('Resource authority is invalid.');
  text(value.publisher, 'Resource publisher', 300);
  const citation = validateCitation(value.citation);
  const relevance = validateRelevance(value.relevance);
  positiveInteger(value.estimated_effort_minutes, 'Resource estimated effort', 100_000);
  const freshness = validateFreshness(value.freshness);
  const access = validateAccess(value.access);
  if (!Array.isArray(value.inspection_history) || !value.inspection_history.length || value.inspection_history.length > 20) {
    throw new Error('Resource inspection history is invalid.');
  }
  const inspections = value.inspection_history.map(validateResourceInspection);
  unique(inspections.map(item => item.id), 'Resource inspection IDs');
  const latest = inspections.at(-1);
  if (citation.locator !== latest.final_url || citation.retrieved_at !== latest.retrieved_at || citation.title !== latest.title) {
    throw new Error('Resource citation must match the latest successful inspection.');
  }
  if (access.status === 'accessible' && access.checked_at !== latest.retrieved_at) {
    throw new Error('Accessible resource status must match the latest successful inspection.');
  }
  const createdAt = timestamp(value.created_at, 'Resource created_at');
  const updatedAt = timestamp(value.updated_at, 'Resource updated_at');
  if (Date.parse(updatedAt) < Date.parse(createdAt)) throw new Error('Resource update cannot precede creation.');
  return {
    ...structuredClone(value), citation, relevance, freshness, access, inspection_history: inspections
  };
}

export function validateResourceRegistry(value) {
  object(value, 'Resource registry');
  exactKeys(value, ['version', 'resources', 'updated_at'], 'Resource registry');
  if (value.version !== 1) throw new Error('Unsupported resource registry version.');
  if (!Array.isArray(value.resources)) throw new Error('Resource registry collection is invalid.');
  const resources = value.resources.map(validateResource);
  unique(resources.map(item => item.id), 'Resource IDs');
  unique(resources.map(item => item.assignment_id), 'Resource assignment IDs');
  unique(resources.map(item => item.citation.locator), 'Resource canonical locators');
  timestamp(value.updated_at, 'Resource registry updated_at');
  return { version: 1, resources, updated_at: value.updated_at };
}

export function defaultResourceRegistry() {
  return { version: 1, resources: [], updated_at: new Date().toISOString() };
}

export function resourceRegistryFile(memoryDir) {
  return path.join(memoryDir, 'resource-index.json');
}

export function resourceAuditFile(memoryDir) {
  return path.join(memoryDir, 'resource-audit.jsonl');
}

export function resourceInspectionRegistryFile(memoryDir) {
  return path.join(memoryDir, 'resource-inspections.json');
}

function validateInspectionReceipt(value) {
  object(value, 'Resource inspection receipt');
  exactKeys(value, ['inspection', 'resource_id'], 'Resource inspection receipt');
  const inspection = validateResourceInspection(value.inspection);
  if (value.resource_id !== null) stableId(value.resource_id, 'resource', 'Inspection receipt resource ID');
  return { inspection, resource_id: value.resource_id };
}

export function validateInspectionRegistry(value) {
  object(value, 'Resource inspection registry');
  exactKeys(value, ['version', 'receipts', 'updated_at'], 'Resource inspection registry');
  if (value.version !== 1) throw new Error('Unsupported resource inspection registry version.');
  if (!Array.isArray(value.receipts) || value.receipts.length > 5000) throw new Error('Resource inspection receipts are invalid.');
  const receipts = value.receipts.map(validateInspectionReceipt);
  unique(receipts.map(item => item.inspection.id), 'Resource inspection receipt IDs');
  timestamp(value.updated_at, 'Resource inspection registry updated_at');
  return { version: 1, receipts, updated_at: value.updated_at };
}

function defaultInspectionRegistry() {
  return { version: 1, receipts: [], updated_at: new Date().toISOString() };
}

export async function initializeResourceRegistry(memoryDir) {
  const file = resourceRegistryFile(memoryDir);
  const existing = await readJson(file, null);
  if (existing === null) await writeJson(file, defaultResourceRegistry());
  else validateResourceRegistry(existing);
  return file;
}

export async function initializeResourceInspectionRegistry(memoryDir) {
  const file = resourceInspectionRegistryFile(memoryDir);
  const existing = await readJson(file, null);
  if (existing === null) await writeJson(file, defaultInspectionRegistry());
  else validateInspectionRegistry(existing);
  return file;
}

export async function inspectAndRecordResourceCandidate(inspectionFile, url, options = {}) {
  const inspection = validateResourceInspection(await inspectResourceCandidate(url, options));
  await updateJson(inspectionFile, defaultInspectionRegistry(), current => {
    const registry = validateInspectionRegistry(current);
    registry.receipts.push({ inspection, resource_id: null });
    registry.updated_at = inspection.retrieved_at;
    return validateInspectionRegistry(registry);
  });
  return inspection;
}

export async function readResourceRegistry(file) {
  return validateResourceRegistry(await readJson(file));
}

function validateApprovalInput(value) {
  object(value, 'Resource approval input');
  exactKeys(value, [
    'inspection', 'resource_type', 'authority', 'publisher', 'relevance', 'estimated_effort_minutes', 'freshness_policy'
  ], 'Resource approval input');
  const inspection = validateResourceInspection(value.inspection);
  if (!RESOURCE_TYPES.has(value.resource_type)) throw new Error('Resource type is invalid.');
  if (!AUTHORITIES.has(value.authority)) throw new Error('Resource authority is invalid.');
  text(value.publisher, 'Resource publisher', 300);
  const relevance = validateRelevance(value.relevance);
  positiveInteger(value.estimated_effort_minutes, 'Resource estimated effort', 100_000);
  object(value.freshness_policy, 'Resource freshness policy');
  exactKeys(value.freshness_policy, ['policy', 'refresh_interval_days'], 'Resource freshness policy');
  if (!FRESHNESS_POLICIES.has(value.freshness_policy.policy)) throw new Error('Resource freshness policy is invalid.');
  if (value.freshness_policy.policy === 'time_sensitive') {
    positiveInteger(value.freshness_policy.refresh_interval_days, 'Resource refresh interval', 3650);
  } else if (value.freshness_policy.refresh_interval_days !== null) {
    throw new Error('Stable and manual resources cannot have a refresh interval.');
  }
  return { ...structuredClone(value), inspection, relevance };
}

async function domainState(campaignFile, competencyFile, requirementFile, planFile) {
  const [campaigns, competencies, requirements, plans] = await Promise.all([
    readCampaignRegistry(campaignFile, competencyFile, requirementFile),
    readCompetencyProfile(competencyFile),
    readRequirementRegistry(requirementFile, competencyFile),
    readPlanRegistry(planFile)
  ]);
  return { campaigns, competencies, requirements, plans };
}

function validateAssignment(relevance, state) {
  const campaignById = new Map(state.campaigns.campaigns.map(item => [item.id, item]));
  const requirementById = new Map(state.requirements.requirements.map(item => [item.id, item]));
  const competencyById = new Map(state.competencies.competencies.map(item => [item.id, item]));
  const record = state.plans.plans.find(item => item.proposal.plan_id === relevance.plan_id);
  if (!record) throw new Error(`Unknown approved preparation plan: ${relevance.plan_id}`);
  const plan = record.proposal;
  const taskById = new Map(plan.tasks.map(item => [item.id, item]));
  for (const id of relevance.campaign_ids) {
    const campaign = campaignById.get(id);
    if (!campaign || campaign.status !== 'active' || !plan.campaign_ids.includes(id)) {
      throw new Error(`Resource campaign is unavailable or outside its plan: ${id}`);
    }
  }
  for (const id of relevance.requirement_ids) {
    if (requirementById.get(id)?.status !== 'active' || !plan.tasks.some(task => task.requirement_ids.includes(id))) {
      throw new Error(`Resource requirement is unavailable or outside its plan: ${id}`);
    }
  }
  for (const id of relevance.competency_ids) {
    const competency = competencyById.get(id);
    if (!competency || !plan.tasks.some(task => task.competency_ids.includes(id))) {
      throw new Error(`Resource competency is unavailable or outside its plan: ${id}`);
    }
    if (!relevance.modules.includes(competency.module)) throw new Error(`Resource modules do not cover competency ${id}.`);
  }
  for (const id of relevance.task_ids) {
    const task = taskById.get(id);
    if (!task) throw new Error(`Resource task is outside its plan: ${id}`);
    if (!relevance.modules.includes(task.module)) throw new Error(`Resource modules do not cover task ${id}.`);
    if (!task.campaign_ids.some(item => relevance.campaign_ids.includes(item))) throw new Error(`Resource task ${id} has no assigned campaign.`);
    if (!task.requirement_ids.some(item => relevance.requirement_ids.includes(item))) throw new Error(`Resource task ${id} has no assigned requirement.`);
    if (!task.competency_ids.some(item => relevance.competency_ids.includes(item))) throw new Error(`Resource task ${id} has no assigned competency.`);
  }
}

function refreshAfter(retrievedAt, policy) {
  if (policy.policy !== 'time_sensitive') return null;
  return new Date(Date.parse(retrievedAt) + policy.refresh_interval_days * 86_400_000).toISOString();
}

function same(left, right) {
  return isDeepStrictEqual(left, right);
}

async function audit(file, action, resourceId, occurredAt, details) {
  await appendJsonl(resourceAuditFile(path.dirname(file)), {
    id: createStableId('audit'), action, target_type: 'resource', target_id: resourceId,
    occurred_at: occurredAt, details: structuredClone(details)
  });
}

export async function approveInspectedResource(
  file, inspectionFile, campaignFile, competencyFile, requirementFile, planFile, inputValue, { confirmed = false, at } = {}
) {
  if (confirmed !== true) throw new Error('Saving and assigning a resource requires explicit owner confirmation.');
  const input = validateApprovalInput(inputValue);
  const occurredAt = eventTime(at);
  if (Date.parse(occurredAt) < Date.parse(input.inspection.retrieved_at)) throw new Error('Resource approval cannot precede inspection.');
  const inspectionRegistry = validateInspectionRegistry(await readJson(inspectionFile));
  const receipt = inspectionRegistry.receipts.find(item => item.inspection.id === input.inspection.id);
  if (!receipt || !same(receipt.inspection, input.inspection)) {
    throw new Error('Resource approval requires a matching recorded inspection receipt.');
  }
  const state = await domainState(campaignFile, competencyFile, requirementFile, planFile);
  validateAssignment(input.relevance, state);
  const candidate = validateResource({
    id: createStableId('resource'),
    assignment_id: createStableId('assignment'),
    resource_type: input.resource_type,
    authority: input.authority,
    publisher: input.publisher,
    citation: {
      title: input.inspection.title,
      publisher: input.publisher,
      locator: input.inspection.final_url,
      retrieved_at: input.inspection.retrieved_at
    },
    relevance: input.relevance,
    estimated_effort_minutes: input.estimated_effort_minutes,
    freshness: {
      ...input.freshness_policy,
      refresh_after: refreshAfter(input.inspection.retrieved_at, input.freshness_policy)
    },
    access: { status: 'accessible', checked_at: input.inspection.retrieved_at, error: null },
    inspection_history: [input.inspection],
    created_at: occurredAt,
    updated_at: occurredAt
  });
  let replay = false;
  const updated = await updateJson(file, defaultResourceRegistry(), current => {
    const registry = validateResourceRegistry(current);
    const existing = registry.resources.find(item => item.citation.locator === candidate.citation.locator);
    if (existing) {
      const comparableExisting = { ...existing, id: candidate.id, assignment_id: candidate.assignment_id, created_at: candidate.created_at, updated_at: candidate.updated_at };
      if (!same(comparableExisting, candidate)) throw new Error('Resource URL is already stored; use refresh instead of replacing it.');
      replay = true;
      return registry;
    }
    registry.resources.push(candidate);
    registry.updated_at = occurredAt;
    return validateResourceRegistry(registry);
  });
  const resource = updated.resources.find(item => item.citation.locator === candidate.citation.locator);
  await updateJson(inspectionFile, defaultInspectionRegistry(), current => {
    const receipts = validateInspectionRegistry(current);
    const stored = receipts.receipts.find(item => item.inspection.id === input.inspection.id);
    if (!stored || !same(stored.inspection, input.inspection)) {
      throw new Error('Recorded inspection receipt changed before assignment.');
    }
    if (stored.resource_id !== null && stored.resource_id !== resource.id) {
      throw new Error('Recorded inspection receipt is already assigned to another resource.');
    }
    stored.resource_id = resource.id;
    receipts.updated_at = occurredAt;
    return validateInspectionRegistry(receipts);
  });
  if (!replay) await audit(file, 'resource.approved', resource.id, occurredAt, {
    inspection_id: input.inspection.id,
    plan_id: resource.relevance.plan_id,
    task_ids: resource.relevance.task_ids
  });
  return { status: replay ? 'already_saved' : 'saved', resource };
}

export async function refreshResource(
  file, resourceId, { confirmed = false, at, resolver, transport, inspector = inspectResourceCandidate } = {}
) {
  if (confirmed !== true) throw new Error('Resource network refresh requires explicit owner confirmation.');
  stableId(resourceId, 'resource', 'Resource ID');
  const checkedAt = eventTime(at);
  const registry = await readResourceRegistry(file);
  const existing = registry.resources.find(item => item.id === resourceId);
  if (!existing) throw new Error(`Unknown resource: ${resourceId}`);
  let inspection;
  try {
    inspection = validateResourceInspection(await inspector(existing.citation.locator, {
      confirmed: true, at: checkedAt, resolver, transport
    }));
  } catch (error) {
    const message = String(error?.message || 'Resource refresh failed.').replace(/\p{C}/gu, ' ').trim().slice(0, 1000)
      || 'Resource refresh failed.';
    await updateJson(file, defaultResourceRegistry(), current => {
      const next = validateResourceRegistry(current);
      const resource = next.resources.find(item => item.id === resourceId);
      if (!resource) throw new Error(`Unknown resource: ${resourceId}`);
      resource.access = { status: 'refresh_failed', checked_at: checkedAt, error: message };
      resource.updated_at = checkedAt;
      next.updated_at = checkedAt;
      return validateResourceRegistry(next);
    });
    await audit(file, 'resource.refresh_failed', resourceId, checkedAt, { error: message });
    throw new Error(`Resource refresh failed: ${message}`);
  }
  if (inspection.retrieved_at !== checkedAt) throw new Error('Resource refresh receipt time does not match the confirmed check.');
  const updated = await updateJson(file, defaultResourceRegistry(), current => {
    const next = validateResourceRegistry(current);
    const resource = next.resources.find(item => item.id === resourceId);
    if (!resource) throw new Error(`Unknown resource: ${resourceId}`);
    if (Date.parse(inspection.retrieved_at) <= Date.parse(resource.inspection_history.at(-1).retrieved_at)) {
      throw new Error('Resource refresh must be newer than the last successful inspection.');
    }
    if (inspection.final_url !== resource.citation.locator) throw new Error('Resource refresh cannot silently change the canonical locator.');
    resource.inspection_history = [...resource.inspection_history, inspection].slice(-20);
    resource.citation = {
      title: inspection.title, publisher: resource.publisher,
      locator: inspection.final_url, retrieved_at: inspection.retrieved_at
    };
    resource.access = { status: 'accessible', checked_at: inspection.retrieved_at, error: null };
    resource.freshness.refresh_after = refreshAfter(inspection.retrieved_at, resource.freshness);
    resource.updated_at = checkedAt;
    next.updated_at = checkedAt;
    return validateResourceRegistry(next);
  });
  const resource = updated.resources.find(item => item.id === resourceId);
  await audit(file, 'resource.refreshed', resourceId, checkedAt, { inspection_id: inspection.id });
  return resource;
}

export async function listResources(file, {
  campaignId, taskId, module, accessStatus, refreshDueAt, limit = 100
} = {}) {
  if (campaignId !== undefined) stableId(campaignId, 'campaign', 'Resource campaign filter');
  if (taskId !== undefined) stableId(taskId, 'task', 'Resource task filter');
  if (module !== undefined && !MODULES.has(module)) throw new Error('Resource module filter is invalid.');
  if (accessStatus !== undefined && !ACCESS_STATUSES.has(accessStatus)) throw new Error('Resource access filter is invalid.');
  const dueAt = refreshDueAt === undefined ? undefined : timestamp(refreshDueAt, 'Resource refresh due filter');
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 500) throw new Error('Resource result limit is invalid.');
  return (await readResourceRegistry(file)).resources.filter(item => (
    (campaignId === undefined || item.relevance.campaign_ids.includes(campaignId))
    && (taskId === undefined || item.relevance.task_ids.includes(taskId))
    && (module === undefined || item.relevance.modules.includes(module))
    && (accessStatus === undefined || item.access.status === accessStatus)
    && (dueAt === undefined || (item.freshness.refresh_after !== null
      && Date.parse(item.freshness.refresh_after) <= Date.parse(dueAt)))
  )).slice(0, limit).map(item => structuredClone(item));
}

export async function getResource(file, resourceId) {
  stableId(resourceId, 'resource', 'Resource ID');
  const resource = (await readResourceRegistry(file)).resources.find(item => item.id === resourceId);
  if (!resource) throw new Error(`Unknown resource: ${resourceId}`);
  return structuredClone(resource);
}

function validateAuditEvent(value) {
  object(value, 'Resource audit event');
  exactKeys(value, ['id', 'action', 'target_type', 'target_id', 'occurred_at', 'details'], 'Resource audit event');
  stableId(value.id, 'audit', 'Resource audit event ID');
  if (!AUDIT_ACTIONS.has(value.action) || value.target_type !== 'resource') throw new Error('Resource audit event is invalid.');
  stableId(value.target_id, 'resource', 'Resource audit target ID');
  timestamp(value.occurred_at, 'Resource audit occurred_at');
  object(value.details, 'Resource audit details');
  return structuredClone(value);
}

export async function listResourceAudit(file) {
  const events = (await readJsonl(resourceAuditFile(path.dirname(file)))).map(validateAuditEvent);
  unique(events.map(item => item.id), 'Resource audit event IDs');
  return events;
}
