import path from 'node:path';
import {
  appendJsonl,
  createStableId,
  readJson,
  readJsonl,
  updateJson,
  writeJson
} from './storage.mjs';
import { getCampaignView, readCampaignRegistry } from './campaigns.mjs';
import { PREPARATION_MODULES, readCompetencyProfile } from './competencies.mjs';

const ID = Object.freeze({
  proposal: /^proposal_[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
  plan: /^plan_[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
  task: /^task_[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
  campaign: /^campaign_[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
  requirement: /^requirement_[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
  competency: /^competency_[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
  evidence: /^evidence_[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
  audit: /^audit_[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
});
const MODULES = new Set(PREPARATION_MODULES);
const PRIORITIES = new Set(['critical', 'high', 'medium', 'low']);
const PRIORITY_ORDER = Object.freeze(['critical', 'high', 'medium', 'low']);
const SCOPES = new Set(['shared', 'campaign_specific']);
const EXPECTED_EVIDENCE = new Set(['practice_result', 'mock_performance']);
const DEADLINE_AUTHORITIES = new Set(['owner_confirmed', 'sourced', 'unknown']);
const PROFICIENCY_LEVELS = new Set(['unassessed', 'evidence_limited', 'developing', 'consistent', 'strong']);
const TASK_KEY = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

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
  return timestamp(value instanceof Date ? value.toISOString() : value, 'Mutation time');
}

function stableId(value, kind, label) {
  if (typeof value !== 'string' || !ID[kind].test(value)) throw new Error(`${label} is invalid.`);
  return value;
}

function unique(values, label) {
  if (new Set(values).size !== values.length) throw new Error(`${label} must not contain duplicates.`);
}

function stringArray(value, label, maximum, itemMaximum = 2000) {
  if (!Array.isArray(value) || value.length > maximum) throw new Error(`${label} are invalid.`);
  const normalized = value.map((item, index) => text(item, `${label} item ${index + 1}`, itemMaximum));
  unique(normalized, label);
  return normalized;
}

function idArray(value, kind, label, { minimum = 0, maximum = 1000 } = {}) {
  if (!Array.isArray(value) || value.length < minimum || value.length > maximum) throw new Error(`${label} are invalid.`);
  const normalized = value.map(item => stableId(item, kind, `${label} item`));
  unique(normalized, label);
  return normalized;
}

function positiveInteger(value, label, maximum) {
  if (!Number.isSafeInteger(value) || value < 1 || value > maximum) throw new Error(`${label} is invalid.`);
  return value;
}

function validateDeadline(value) {
  object(value, 'Interview deadline');
  exactKeys(value, ['campaign_id', 'deadline', 'authority', 'source_note'], 'Interview deadline');
  stableId(value.campaign_id, 'campaign', 'Interview deadline campaign ID');
  if (!DEADLINE_AUTHORITIES.has(value.authority)) throw new Error('Interview deadline authority is invalid.');
  timestamp(value.deadline, 'Interview deadline', true);
  text(value.source_note, 'Interview deadline source note', 2000);
  if (value.authority === 'unknown' && value.deadline !== null) throw new Error('Unknown interview deadlines must be null.');
  if (value.authority !== 'unknown' && value.deadline === null) throw new Error('Known interview deadlines require a date.');
  return structuredClone(value);
}

function validateTask(value) {
  object(value, 'Preparation task');
  exactKeys(value, [
    'id', 'sequence', 'title', 'purpose', 'module', 'scope', 'company', 'campaign_ids',
    'requirement_ids', 'competency_ids', 'priority', 'start_at', 'due_at', 'estimated_minutes',
    'expected_evidence', 'completion_criteria', 'prerequisite_task_ids', 'deferred_risk'
  ], 'Preparation task');
  stableId(value.id, 'task', 'Preparation task ID');
  positiveInteger(value.sequence, 'Preparation task sequence', 10_000);
  text(value.title, 'Preparation task title', 300);
  text(value.purpose, 'Preparation task purpose', 2000);
  if (!MODULES.has(value.module)) throw new Error('Preparation task module is invalid.');
  if (!SCOPES.has(value.scope)) throw new Error('Preparation task scope is invalid.');
  nullableText(value.company, 'Preparation task company', 300);
  if (value.scope === 'shared' && value.company !== null) throw new Error('Shared preparation tasks cannot name one company.');
  if (value.scope === 'campaign_specific' && value.company === null) throw new Error('Campaign-specific tasks require a company.');
  idArray(value.campaign_ids, 'campaign', 'Preparation task campaign IDs', { minimum: 1, maximum: 50 });
  idArray(value.requirement_ids, 'requirement', 'Preparation task requirement IDs', { minimum: 1 });
  idArray(value.competency_ids, 'competency', 'Preparation task competency IDs', { minimum: 1 });
  if (!PRIORITIES.has(value.priority)) throw new Error('Preparation task priority is invalid.');
  const start = timestamp(value.start_at, 'Preparation task start_at');
  const due = timestamp(value.due_at, 'Preparation task due_at');
  if (Date.parse(due) <= Date.parse(start)) throw new Error('Preparation task due date must follow its start.');
  positiveInteger(value.estimated_minutes, 'Preparation task estimated minutes', 100_000);
  if (!EXPECTED_EVIDENCE.has(value.expected_evidence)) throw new Error('Preparation task expected evidence is invalid.');
  const criteria = stringArray(value.completion_criteria, 'Preparation task completion criteria', 50, 1000);
  if (!criteria.length) throw new Error('Preparation task requires completion criteria.');
  idArray(value.prerequisite_task_ids, 'task', 'Preparation task prerequisite IDs', { maximum: 100 });
  nullableText(value.deferred_risk, 'Preparation task deferred risk', 2000);
  return structuredClone(value);
}

function validateCampaignVersion(value) {
  object(value, 'Plan campaign version');
  exactKeys(value, ['campaign_id', 'updated_at'], 'Plan campaign version');
  stableId(value.campaign_id, 'campaign', 'Plan campaign version ID');
  timestamp(value.updated_at, 'Plan campaign version updated_at');
  return structuredClone(value);
}

function validateRequirementVersion(value) {
  object(value, 'Plan requirement version');
  exactKeys(value, ['requirement_id', 'updated_at'], 'Plan requirement version');
  stableId(value.requirement_id, 'requirement', 'Plan requirement version ID');
  timestamp(value.updated_at, 'Plan requirement version updated_at');
  return structuredClone(value);
}

function validateCompetencyVersion(value) {
  object(value, 'Plan competency version');
  exactKeys(value, ['competency_id', 'updated_at', 'proficiency_level', 'assessed_at', 'basis_evidence_ids'], 'Plan competency version');
  stableId(value.competency_id, 'competency', 'Plan competency version ID');
  timestamp(value.updated_at, 'Plan competency version updated_at');
  if (!PROFICIENCY_LEVELS.has(value.proficiency_level)) throw new Error('Plan competency proficiency level is invalid.');
  timestamp(value.assessed_at, 'Plan competency assessed_at', true);
  idArray(value.basis_evidence_ids, 'evidence', 'Plan competency basis evidence IDs', { maximum: 1000 });
  return structuredClone(value);
}

function validatePlanningBasis(value) {
  object(value, 'Planning basis');
  exactKeys(value, [
    'window_start', 'window_end', 'available_minutes', 'interview_deadlines', 'learning_preferences',
    'assumptions', 'unresolved_risks', 'campaign_versions', 'requirement_versions', 'competency_versions'
  ], 'Planning basis');
  const start = timestamp(value.window_start, 'Planning window start');
  const end = timestamp(value.window_end, 'Planning window end');
  if (Date.parse(end) <= Date.parse(start)) throw new Error('Planning window end must follow its start.');
  positiveInteger(value.available_minutes, 'Planning available minutes', 1_000_000);
  if (!Array.isArray(value.interview_deadlines)) throw new Error('Interview deadlines are invalid.');
  const interviewDeadlines = value.interview_deadlines.map(validateDeadline);
  stringArray(value.learning_preferences, 'Planning learning preferences', 50, 1000);
  stringArray(value.assumptions, 'Planning assumptions', 100, 2000);
  stringArray(value.unresolved_risks, 'Planning unresolved risks', 100, 2000);
  if (!Array.isArray(value.campaign_versions) || !Array.isArray(value.requirement_versions)
    || !Array.isArray(value.competency_versions)) throw new Error('Planning state versions are invalid.');
  const campaignVersions = value.campaign_versions.map(validateCampaignVersion);
  const requirementVersions = value.requirement_versions.map(validateRequirementVersion);
  const competencyVersions = value.competency_versions.map(validateCompetencyVersion);
  unique(interviewDeadlines.map(item => item.campaign_id), 'Interview deadline campaign IDs');
  unique(campaignVersions.map(item => item.campaign_id), 'Plan campaign version IDs');
  unique(requirementVersions.map(item => item.requirement_id), 'Plan requirement version IDs');
  unique(competencyVersions.map(item => item.competency_id), 'Plan competency version IDs');
  return structuredClone(value);
}

export function validatePlanProposal(value) {
  object(value, 'Preparation plan proposal');
  exactKeys(value, [
    'schema_version', 'id', 'plan_id', 'revision', 'title', 'campaign_ids', 'planning_basis', 'tasks', 'created_at'
  ], 'Preparation plan proposal');
  if (value.schema_version !== 1) throw new Error('Unsupported preparation plan proposal version.');
  stableId(value.id, 'proposal', 'Preparation plan proposal ID');
  stableId(value.plan_id, 'plan', 'Preparation plan ID');
  positiveInteger(value.revision, 'Preparation plan revision', 1_000_000);
  text(value.title, 'Preparation plan title', 300);
  const campaignIds = idArray(value.campaign_ids, 'campaign', 'Preparation plan campaign IDs', { minimum: 1, maximum: 50 });
  const basis = validatePlanningBasis(value.planning_basis);
  if (!Array.isArray(value.tasks) || !value.tasks.length || value.tasks.length > 1000) throw new Error('Preparation plan tasks are invalid.');
  const tasks = value.tasks.map(validateTask);
  const createdAt = timestamp(value.created_at, 'Preparation plan created_at');
  unique(tasks.map(item => item.id), 'Preparation task IDs');
  unique(tasks.map(item => item.sequence), 'Preparation task sequences');
  const taskIds = new Set(tasks.map(item => item.id));
  const ordered = [...tasks].sort((left, right) => left.sequence - right.sequence);
  if (ordered.some((item, index) => item.sequence !== index + 1)) throw new Error('Preparation task sequences must be contiguous.');
  for (const task of tasks) {
    for (const prerequisite of task.prerequisite_task_ids) {
      const linked = tasks.find(item => item.id === prerequisite);
      if (!taskIds.has(prerequisite) || linked.sequence >= task.sequence) throw new Error('Preparation task prerequisites must reference earlier tasks.');
    }
    if (task.campaign_ids.some(id => !campaignIds.includes(id))) throw new Error('Preparation task references a campaign outside its plan.');
    if (Date.parse(task.start_at) < Date.parse(basis.window_start) || Date.parse(task.due_at) > Date.parse(basis.window_end)) {
      throw new Error('Preparation task lies outside the planning window.');
    }
  }
  for (let index = 1; index < ordered.length; index += 1) {
    if (Date.parse(ordered[index].start_at) < Date.parse(ordered[index - 1].due_at)) {
      throw new Error('Preparation tasks must form a non-overlapping ordered timeline.');
    }
  }
  const firstSpecific = ordered.findIndex(item => item.scope === 'campaign_specific');
  if (firstSpecific >= 0 && ordered.slice(firstSpecific + 1).some(item => item.scope === 'shared')) {
    throw new Error('Shared preparation must precede company-specific work.');
  }
  for (const scope of SCOPES) {
    const scoped = ordered.filter(item => item.scope === scope);
    for (let index = 1; index < scoped.length; index += 1) {
      if (PRIORITY_ORDER.indexOf(scoped[index].priority) < PRIORITY_ORDER.indexOf(scoped[index - 1].priority)) {
        throw new Error('Preparation tasks must be ordered by priority within each scope.');
      }
    }
  }
  if (tasks.reduce((sum, task) => sum + task.estimated_minutes, 0) > basis.available_minutes) {
    throw new Error('Preparation task effort exceeds available time.');
  }
  const sameSet = (left, right) => left.length === right.length && left.every(item => right.includes(item));
  const deadlineCampaignIds = basis.interview_deadlines.map(item => item.campaign_id);
  const versionedCampaignIds = basis.campaign_versions.map(item => item.campaign_id);
  const taskRequirementIds = [...new Set(tasks.flatMap(item => item.requirement_ids))];
  const versionedRequirementIds = basis.requirement_versions.map(item => item.requirement_id);
  const taskCompetencyIds = [...new Set(tasks.flatMap(item => item.competency_ids))];
  const versionedCompetencyIds = basis.competency_versions.map(item => item.competency_id);
  if (!sameSet(campaignIds, deadlineCampaignIds) || !sameSet(campaignIds, versionedCampaignIds)) {
    throw new Error('Preparation plan basis must cover every selected campaign exactly once.');
  }
  if (!sameSet(taskRequirementIds, versionedRequirementIds)
    || !sameSet(taskCompetencyIds, versionedCompetencyIds)) {
    throw new Error('Preparation plan basis must cover every linked requirement and competency exactly once.');
  }
  if (Date.parse(createdAt) > Date.parse(basis.window_end)) throw new Error('Preparation plan cannot be created after its planning window.');
  return structuredClone(value);
}

function validatePlanRecord(value) {
  object(value, 'Preparation plan record');
  exactKeys(value, ['proposal', 'status', 'approved_at'], 'Preparation plan record');
  const proposal = validatePlanProposal(value.proposal);
  if (value.status !== 'approved') throw new Error('Preparation plan record status is invalid.');
  const approvedAt = timestamp(value.approved_at, 'Preparation plan approved_at');
  if (Date.parse(approvedAt) < Date.parse(proposal.created_at)) throw new Error('Preparation plan approval cannot precede its proposal.');
  return { proposal, status: 'approved', approved_at: approvedAt };
}

export function validatePlanRegistry(value) {
  object(value, 'Preparation plan registry');
  exactKeys(value, ['version', 'plans', 'updated_at'], 'Preparation plan registry');
  if (value.version !== 1) throw new Error('Unsupported preparation plan registry version.');
  if (!Array.isArray(value.plans)) throw new Error('Preparation plan registry collection is invalid.');
  const plans = value.plans.map(validatePlanRecord);
  unique(plans.map(item => item.proposal.plan_id), 'Preparation plan IDs');
  unique(plans.map(item => item.proposal.id), 'Preparation plan proposal IDs');
  unique(plans.flatMap(item => item.proposal.tasks.map(task => task.id)), 'Preparation task IDs across approved plans');
  timestamp(value.updated_at, 'Preparation plan registry updated_at');
  return { version: 1, plans, updated_at: value.updated_at };
}

export function defaultPlanRegistry() {
  return { version: 1, plans: [], updated_at: new Date().toISOString() };
}

export function planRegistryFile(memoryDir) {
  return path.join(memoryDir, 'plans.json');
}

export function planAuditFile(memoryDir) {
  return path.join(memoryDir, 'plan-audit.jsonl');
}

export async function initializePlanRegistry(memoryDir) {
  const file = planRegistryFile(memoryDir);
  const existing = await readJson(file, null);
  if (existing === null) await writeJson(file, defaultPlanRegistry());
  else validatePlanRegistry(existing);
  return file;
}

function validateProposalInput(value) {
  object(value, 'Preparation plan input');
  exactKeys(value, [
    'title', 'campaign_ids', 'window_start', 'window_end', 'available_minutes', 'interview_deadlines',
    'learning_preferences', 'assumptions', 'unresolved_risks', 'tasks'
  ], 'Preparation plan input');
  text(value.title, 'Preparation plan title', 300);
  const campaignIds = idArray(value.campaign_ids, 'campaign', 'Preparation plan campaign IDs', { minimum: 1, maximum: 50 });
  timestamp(value.window_start, 'Planning window start');
  timestamp(value.window_end, 'Planning window end');
  positiveInteger(value.available_minutes, 'Planning available minutes', 1_000_000);
  if (!Array.isArray(value.interview_deadlines)) throw new Error('Interview deadlines are invalid.');
  const deadlines = value.interview_deadlines.map(validateDeadline);
  unique(deadlines.map(item => item.campaign_id), 'Interview deadline campaign IDs');
  if (deadlines.length !== campaignIds.length || deadlines.some(item => !campaignIds.includes(item.campaign_id))) {
    throw new Error('Interview deadline entries must cover every selected campaign exactly once.');
  }
  stringArray(value.learning_preferences, 'Planning learning preferences', 50, 1000);
  stringArray(value.assumptions, 'Planning assumptions', 100, 2000);
  stringArray(value.unresolved_risks, 'Planning unresolved risks', 100, 2000);
  if (!Array.isArray(value.tasks) || !value.tasks.length || value.tasks.length > 1000) throw new Error('Preparation plan input tasks are invalid.');
  const keys = [];
  for (const task of value.tasks) {
    object(task, 'Preparation task input');
    exactKeys(task, [
      'key', 'title', 'purpose', 'module', 'scope', 'company', 'campaign_ids', 'requirement_ids',
      'competency_ids', 'priority', 'start_at', 'due_at', 'estimated_minutes', 'expected_evidence',
      'completion_criteria', 'prerequisite_keys', 'deferred_risk'
    ], 'Preparation task input');
    if (typeof task.key !== 'string' || !TASK_KEY.test(task.key) || task.key.length > 100) throw new Error('Preparation task key is invalid.');
    keys.push(task.key);
    stringArray(task.prerequisite_keys, 'Preparation task prerequisite keys', 100, 100);
  }
  unique(keys, 'Preparation task keys');
  const keySet = new Set(keys);
  value.tasks.forEach((task, index) => {
    for (const prerequisite of task.prerequisite_keys) {
      const prerequisiteIndex = keys.indexOf(prerequisite);
      if (!keySet.has(prerequisite) || prerequisiteIndex >= index) throw new Error('Preparation task prerequisites must reference earlier task keys.');
    }
  });
  return structuredClone(value);
}

async function planningState(campaignFile, competencyFile, requirementFile, campaignIds) {
  const [campaignRegistry, profile, views] = await Promise.all([
    readCampaignRegistry(campaignFile, competencyFile, requirementFile),
    readCompetencyProfile(competencyFile),
    Promise.all(campaignIds.map(id => getCampaignView(campaignFile, competencyFile, requirementFile, id)))
  ]);
  const campaigns = campaignIds.map(id => campaignRegistry.campaigns.find(item => item.id === id));
  if (campaigns.some(item => !item)) throw new Error('Preparation plan references an unknown campaign.');
  if (campaigns.some(item => item.status !== 'active')) throw new Error('Preparation plans require active campaigns.');
  return { campaigns, profile, views };
}

function requirementMap(state) {
  return new Map(state.views.flatMap(view => view.requirements).map(item => [item.id, item]));
}

function validateProposalAgainstState(proposal, state) {
  const campaignIds = new Set(proposal.campaign_ids);
  const campaignsById = new Map(state.campaigns.map(item => [item.id, item]));
  const viewsById = new Map(state.views.map(item => [item.campaign.id, item]));
  const requirements = requirementMap(state);
  const competencies = new Map(state.profile.competencies.map(item => [item.id, item]));
  const deadlines = new Map(proposal.planning_basis.interview_deadlines.map(item => [item.campaign_id, item.deadline]));
  const coveredCampaigns = new Set();
  for (const task of proposal.tasks) {
    task.campaign_ids.forEach(id => coveredCampaigns.add(id));
    if (task.campaign_ids.some(id => !campaignIds.has(id))) throw new Error('Preparation task references a campaign outside its plan.');
    for (const id of task.requirement_ids) {
      const requirement = requirements.get(id);
      if (!requirement) throw new Error(`Preparation task references unavailable requirement ${id}.`);
      if (!task.campaign_ids.some(campaignId => viewsById.get(campaignId).requirements.some(item => item.id === id))) {
        throw new Error(`Preparation task requirement ${id} is outside its task campaigns.`);
      }
    }
    for (const id of task.competency_ids) {
      if (!competencies.has(id)) throw new Error(`Preparation task references unknown competency ${id}.`);
      if (competencies.get(id).module !== task.module) {
        throw new Error(`Preparation task module does not match competency ${id}.`);
      }
      if (task.campaign_ids.some(campaignId => !viewsById.get(campaignId).campaign.competency_ids.includes(id))) {
        throw new Error(`Preparation task competency ${id} is not shared by all task campaigns.`);
      }
    }
    for (const campaignId of task.campaign_ids) {
      const deadline = deadlines.get(campaignId);
      if (deadline && Date.parse(task.due_at) > Date.parse(deadline)) {
        throw new Error(`Preparation task exceeds the interview deadline for campaign ${campaignId}.`);
      }
    }
    const linkedRequirements = task.requirement_ids.map(id => requirements.get(id));
    for (const campaignId of task.campaign_ids) {
      if (!task.requirement_ids.some(id => viewsById.get(campaignId).requirements.some(item => item.id === id))) {
        throw new Error(`Preparation task has no linked requirement for campaign ${campaignId}.`);
      }
    }
    if (task.scope === 'campaign_specific') {
      const allowedCompanies = new Set(task.campaign_ids.flatMap(id => campaignsById.get(id).companies));
      if (!allowedCompanies.has(task.company)) throw new Error('Campaign-specific task company is outside its task campaigns.');
      if (!linkedRequirements.some(item => item.scope.company === task.company)
        || linkedRequirements.some(item => item.scope.company !== null && item.scope.company !== task.company)) {
        throw new Error('Campaign-specific tasks must preserve their company-specific requirement scope.');
      }
    } else {
      const companyScopes = new Set(linkedRequirements.map(item => item.scope.company).filter(Boolean));
      const hasGeneral = linkedRequirements.some(item => item.scope.company === null);
      const signatures = new Set(linkedRequirements.map(item => (
        `${item.normalization.key}\u0000${[...item.competency_ids].sort().join(':')}`
      )));
      if (!hasGeneral && (companyScopes.size < 2 || signatures.size !== 1)) {
        throw new Error('Shared tasks require a general requirement or genuine cross-company overlap.');
      }
    }
  }
  if (proposal.campaign_ids.some(id => !coveredCampaigns.has(id))) throw new Error('Every selected campaign requires at least one preparation task.');
  return { campaignsById, requirements, competencies };
}

function buildBasis(input, state, proposalTasks) {
  const requirements = requirementMap(state);
  const requirementIds = [...new Set(proposalTasks.flatMap(item => item.requirement_ids))].sort();
  const competencyIds = [...new Set(proposalTasks.flatMap(item => item.competency_ids))].sort();
  const competencies = new Map(state.profile.competencies.map(item => [item.id, item]));
  return {
    window_start: input.window_start,
    window_end: input.window_end,
    available_minutes: input.available_minutes,
    interview_deadlines: structuredClone(input.interview_deadlines),
    learning_preferences: structuredClone(input.learning_preferences),
    assumptions: structuredClone(input.assumptions),
    unresolved_risks: structuredClone(input.unresolved_risks),
    campaign_versions: state.campaigns.map(item => ({ campaign_id: item.id, updated_at: item.updated_at })).sort((a, b) => a.campaign_id.localeCompare(b.campaign_id)),
    requirement_versions: requirementIds.map(id => ({ requirement_id: id, updated_at: requirements.get(id).updated_at })),
    competency_versions: competencyIds.map(id => {
      const competency = competencies.get(id);
      return {
        competency_id: id,
        updated_at: competency.updated_at,
        proficiency_level: competency.proficiency.level,
        assessed_at: competency.proficiency.assessed_at,
        basis_evidence_ids: [...competency.proficiency.basis_evidence_ids]
      };
    })
  };
}

export async function previewPreparationPlan(campaignFile, competencyFile, requirementFile, inputValue, { at } = {}) {
  const input = validateProposalInput(inputValue);
  const occurredAt = eventTime(at);
  const state = await planningState(campaignFile, competencyFile, requirementFile, input.campaign_ids);
  const idsByKey = new Map(input.tasks.map(item => [item.key, createStableId('task')]));
  const tasks = input.tasks.map((item, index) => validateTask({
    id: idsByKey.get(item.key),
    sequence: index + 1,
    title: item.title,
    purpose: item.purpose,
    module: item.module,
    scope: item.scope,
    company: item.company,
    campaign_ids: structuredClone(item.campaign_ids),
    requirement_ids: structuredClone(item.requirement_ids),
    competency_ids: structuredClone(item.competency_ids),
    priority: item.priority,
    start_at: item.start_at,
    due_at: item.due_at,
    estimated_minutes: item.estimated_minutes,
    expected_evidence: item.expected_evidence,
    completion_criteria: structuredClone(item.completion_criteria),
    prerequisite_task_ids: item.prerequisite_keys.map(key => idsByKey.get(key)),
    deferred_risk: item.deferred_risk
  }));
  const proposal = validatePlanProposal({
    schema_version: 1,
    id: createStableId('proposal'),
    plan_id: createStableId('plan'),
    revision: 1,
    title: input.title,
    campaign_ids: input.campaign_ids,
    planning_basis: buildBasis(input, state, tasks),
    tasks,
    created_at: occurredAt
  });
  validateProposalAgainstState(proposal, state);
  return proposal;
}

function same(value, expected) {
  return JSON.stringify(value) === JSON.stringify(expected);
}

function verifyStateSnapshot(proposal, state) {
  const expectedBasis = buildBasis({
    window_start: proposal.planning_basis.window_start,
    window_end: proposal.planning_basis.window_end,
    available_minutes: proposal.planning_basis.available_minutes,
    interview_deadlines: proposal.planning_basis.interview_deadlines,
    learning_preferences: proposal.planning_basis.learning_preferences,
    assumptions: proposal.planning_basis.assumptions,
    unresolved_risks: proposal.planning_basis.unresolved_risks
  }, state, proposal.tasks);
  for (const field of ['campaign_versions', 'requirement_versions', 'competency_versions']) {
    if (!same(proposal.planning_basis[field], expectedBasis[field])) {
      throw new Error('Preparation plan basis changed after review; create a new proposal.');
    }
  }
}

export async function savePreparationPlan(file, campaignFile, competencyFile, requirementFile, proposalValue, { confirmed = false, at } = {}) {
  if (confirmed !== true) throw new Error('Saving a preparation plan requires explicit owner confirmation.');
  const proposal = validatePlanProposal(proposalValue);
  const approvedAt = eventTime(at);
  if (Date.parse(approvedAt) < Date.parse(proposal.created_at)) throw new Error('Preparation plan approval cannot precede its proposal.');
  const state = await planningState(campaignFile, competencyFile, requirementFile, proposal.campaign_ids);
  validateProposalAgainstState(proposal, state);
  verifyStateSnapshot(proposal, state);
  let replay = false;
  const updated = await updateJson(file, defaultPlanRegistry(), current => {
    const registry = validatePlanRegistry(current);
    const existing = registry.plans.find(item => item.proposal.plan_id === proposal.plan_id || item.proposal.id === proposal.id);
    if (existing) {
      if (!same(existing.proposal, proposal)) throw new Error('Preparation plan or proposal ID already exists with different content.');
      replay = true;
      return registry;
    }
    registry.plans.push(validatePlanRecord({ proposal, status: 'approved', approved_at: approvedAt }));
    registry.updated_at = approvedAt;
    return validatePlanRegistry(registry);
  });
  const record = updated.plans.find(item => item.proposal.plan_id === proposal.plan_id);
  if (!replay) {
    await appendJsonl(planAuditFile(path.dirname(file)), {
      id: createStableId('audit'),
      action: 'plan.approved',
      target_type: 'plan',
      target_id: proposal.plan_id,
      occurred_at: approvedAt,
      details: { proposal_id: proposal.id, campaign_ids: proposal.campaign_ids, task_ids: proposal.tasks.map(item => item.id) }
    });
  }
  return { status: replay ? 'already_saved' : 'saved', plan: record };
}

export async function listPreparationPlans(file) {
  return (await readPlanRegistry(file)).plans.map(item => structuredClone(item));
}

export async function getPreparationPlan(file, planId) {
  stableId(planId, 'plan', 'Preparation plan ID');
  const plan = (await readPlanRegistry(file)).plans.find(item => item.proposal.plan_id === planId);
  if (!plan) throw new Error(`Unknown preparation plan: ${planId}`);
  return structuredClone(plan);
}

export async function readPlanRegistry(file) {
  return validatePlanRegistry(await readJson(file));
}

function validateAuditEvent(value) {
  object(value, 'Plan audit event');
  exactKeys(value, ['id', 'action', 'target_type', 'target_id', 'occurred_at', 'details'], 'Plan audit event');
  stableId(value.id, 'audit', 'Plan audit event ID');
  if (value.action !== 'plan.approved' || value.target_type !== 'plan') throw new Error('Plan audit event is invalid.');
  stableId(value.target_id, 'plan', 'Plan audit target ID');
  timestamp(value.occurred_at, 'Plan audit occurred_at');
  object(value.details, 'Plan audit details');
  return structuredClone(value);
}

export async function listPlanAudit(file) {
  const events = (await readJsonl(planAuditFile(path.dirname(file)))).map(validateAuditEvent);
  unique(events.map(item => item.id), 'Plan audit event IDs');
  return events;
}
