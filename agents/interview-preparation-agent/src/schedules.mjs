import path from 'node:path';
import { createHash } from 'node:crypto';
import { appendJsonl, createStableId, readJson, readJsonl, updateJson, writeJson } from './storage.mjs';
import { readCampaignRegistry } from './campaigns.mjs';
import { readCompetencyProfile } from './competencies.mjs';
import { readPlanRegistry } from './plans.mjs';
import { readRequirementRegistry } from './requirements.mjs';

const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}';
const ID = Object.freeze({
  progress: new RegExp(`^progress_${UUID}$`),
  carry: new RegExp(`^carry_${UUID}$`),
  plan: new RegExp(`^plan_${UUID}$`),
  task: new RegExp(`^task_${UUID}$`),
  campaign: new RegExp(`^campaign_${UUID}$`),
  audit: new RegExp(`^audit_${UUID}$`)
});
const STATUSES = new Set(['in_progress', 'completed', 'deferred', 'reopened']);
const PRIORITIES = new Set(['critical', 'high', 'medium', 'low']);
const PRIORITY_ORDER = Object.freeze(['critical', 'high', 'medium', 'low']);
const IDEMPOTENCY_KEY = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$/;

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

function text(value, label, maximum, nullable = false) {
  if (nullable && value === null) return null;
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

function stableId(value, kind, label) {
  if (typeof value !== 'string' || !ID[kind].test(value)) throw new Error(`${label} is invalid.`);
  return value;
}

function unique(values, label) {
  if (new Set(values).size !== values.length) throw new Error(`${label} must not contain duplicates.`);
}

function same(left, right) {
  return JSON.stringify(left) === JSON.stringify(right);
}

function stringArray(value, label, maximum, itemMaximum = 2000) {
  if (!Array.isArray(value) || value.length > maximum) throw new Error(`${label} are invalid.`);
  const values = value.map((item, index) => text(item, `${label} item ${index + 1}`, itemMaximum));
  unique(values, label);
  return values;
}

function validateProgressEvent(value) {
  object(value, 'Task progress event');
  exactKeys(value, ['id', 'idempotency_key', 'plan_id', 'task_id', 'status', 'remaining_minutes', 'note', 'occurred_at'], 'Task progress event');
  stableId(value.id, 'progress', 'Task progress event ID');
  if (typeof value.idempotency_key !== 'string' || !IDEMPOTENCY_KEY.test(value.idempotency_key)) throw new Error('Task progress idempotency key is invalid.');
  stableId(value.plan_id, 'plan', 'Task progress plan ID');
  stableId(value.task_id, 'task', 'Task progress task ID');
  if (!STATUSES.has(value.status)) throw new Error('Task progress status is invalid.');
  if (!Number.isSafeInteger(value.remaining_minutes) || value.remaining_minutes < 0 || value.remaining_minutes > 100_000) {
    throw new Error('Task progress remaining minutes are invalid.');
  }
  if (value.status === 'completed' && value.remaining_minutes !== 0) throw new Error('Completed tasks must have zero remaining minutes.');
  if (value.status !== 'completed' && value.remaining_minutes === 0) throw new Error('Unfinished tasks require remaining effort.');
  text(value.note, 'Task progress note', 2000);
  timestamp(value.occurred_at, 'Task progress occurred_at');
  return structuredClone(value);
}

export function validateTaskProgressRegistry(value) {
  object(value, 'Task progress registry');
  exactKeys(value, ['version', 'events', 'updated_at'], 'Task progress registry');
  if (value.version !== 1 || !Array.isArray(value.events)) throw new Error('Unsupported task progress registry version.');
  const events = value.events.map(validateProgressEvent);
  unique(events.map(item => item.id), 'Task progress event IDs');
  unique(events.map(item => item.idempotency_key), 'Task progress idempotency keys');
  timestamp(value.updated_at, 'Task progress registry updated_at');
  return { version: 1, events, updated_at: value.updated_at };
}

function validateAdjustment(value) {
  object(value, 'Carry-forward adjustment');
  exactKeys(value, ['task_id', 'start_at', 'due_at', 'remaining_minutes', 'priority', 'rationale', 'deferred_risk'], 'Carry-forward adjustment');
  stableId(value.task_id, 'task', 'Carry-forward task ID');
  const start = timestamp(value.start_at, 'Carry-forward start_at');
  const due = timestamp(value.due_at, 'Carry-forward due_at');
  if (Date.parse(due) <= Date.parse(start)) throw new Error('Carry-forward due date must follow its start.');
  if (!Number.isSafeInteger(value.remaining_minutes) || value.remaining_minutes < 1 || value.remaining_minutes > 100_000) {
    throw new Error('Carry-forward remaining minutes are invalid.');
  }
  if (!PRIORITIES.has(value.priority)) throw new Error('Carry-forward priority is invalid.');
  text(value.rationale, 'Carry-forward rationale', 2000);
  text(value.deferred_risk, 'Carry-forward deferred risk', 2000, true);
  return structuredClone(value);
}

export function validateCarryForwardProposal(value) {
  object(value, 'Carry-forward proposal');
  exactKeys(value, [
    'schema_version', 'id', 'title', 'window_start', 'window_end', 'available_minutes', 'adjustments',
    'assumptions', 'unresolved_risks', 'progress_snapshot', 'prior_carry_snapshot', 'created_at'
  ], 'Carry-forward proposal');
  if (value.schema_version !== 1) throw new Error('Unsupported carry-forward proposal version.');
  stableId(value.id, 'carry', 'Carry-forward proposal ID');
  text(value.title, 'Carry-forward title', 300);
  const start = timestamp(value.window_start, 'Carry-forward window start');
  const end = timestamp(value.window_end, 'Carry-forward window end');
  if (Date.parse(end) <= Date.parse(start)) throw new Error('Carry-forward window end must follow its start.');
  if (!Number.isSafeInteger(value.available_minutes) || value.available_minutes < 1 || value.available_minutes > 1_000_000) {
    throw new Error('Carry-forward available minutes are invalid.');
  }
  if (!Array.isArray(value.adjustments) || !value.adjustments.length || value.adjustments.length > 1000) {
    throw new Error('Carry-forward adjustments are invalid.');
  }
  const adjustments = value.adjustments.map(validateAdjustment);
  unique(adjustments.map(item => item.task_id), 'Carry-forward task IDs');
  stringArray(value.assumptions, 'Carry-forward assumptions', 100);
  stringArray(value.unresolved_risks, 'Carry-forward unresolved risks', 100);
  object(value.progress_snapshot, 'Carry-forward progress snapshot');
  object(value.prior_carry_snapshot, 'Carry-forward prior proposal snapshot');
  const taskIds = adjustments.map(item => item.task_id).sort();
  if (!same(Object.keys(value.progress_snapshot).sort(), taskIds) || !same(Object.keys(value.prior_carry_snapshot).sort(), taskIds)) {
    throw new Error('Carry-forward snapshots must cover every task exactly once.');
  }
  for (const taskId of taskIds) {
    stableId(value.progress_snapshot[taskId], 'progress', 'Carry-forward progress snapshot ID');
    const prior = value.prior_carry_snapshot[taskId];
    if (prior !== null) stableId(prior, 'carry', 'Carry-forward prior proposal ID');
  }
  timestamp(value.created_at, 'Carry-forward created_at');
  return structuredClone(value);
}

function validateCarryRecord(value) {
  object(value, 'Carry-forward record');
  exactKeys(value, ['proposal', 'status', 'approved_at'], 'Carry-forward record');
  const proposal = validateCarryForwardProposal(value.proposal);
  if (value.status !== 'approved') throw new Error('Carry-forward record status is invalid.');
  const approvedAt = timestamp(value.approved_at, 'Carry-forward approved_at');
  if (Date.parse(approvedAt) < Date.parse(proposal.created_at)) throw new Error('Carry-forward approval cannot precede its proposal.');
  return { proposal, status: 'approved', approved_at: approvedAt };
}

export function validateScheduleRegistry(value) {
  object(value, 'Schedule registry');
  exactKeys(value, ['version', 'carry_forwards', 'updated_at'], 'Schedule registry');
  if (value.version !== 1 || !Array.isArray(value.carry_forwards)) throw new Error('Unsupported schedule registry version.');
  const carryForwards = value.carry_forwards.map(validateCarryRecord);
  unique(carryForwards.map(item => item.proposal.id), 'Carry-forward proposal IDs');
  timestamp(value.updated_at, 'Schedule registry updated_at');
  return { version: 1, carry_forwards: carryForwards, updated_at: value.updated_at };
}

export const defaultTaskProgressRegistry = () => ({ version: 1, events: [], updated_at: new Date().toISOString() });
export const defaultScheduleRegistry = () => ({ version: 1, carry_forwards: [], updated_at: new Date().toISOString() });
export const taskProgressFile = memoryDir => path.join(memoryDir, 'task-progress.json');
export const scheduleRegistryFile = memoryDir => path.join(memoryDir, 'schedules.json');
export const scheduleAuditFile = memoryDir => path.join(memoryDir, 'schedule-audit.jsonl');

export async function initializeTaskProgressRegistry(memoryDir) {
  const file = taskProgressFile(memoryDir);
  const existing = await readJson(file, null);
  if (existing === null) await writeJson(file, defaultTaskProgressRegistry());
  else validateTaskProgressRegistry(existing);
  return file;
}

export async function initializeScheduleRegistry(memoryDir) {
  const file = scheduleRegistryFile(memoryDir);
  const existing = await readJson(file, null);
  if (existing === null) await writeJson(file, defaultScheduleRegistry());
  else validateScheduleRegistry(existing);
  return file;
}

export async function readTaskProgressRegistry(file) {
  return validateTaskProgressRegistry(await readJson(file));
}

export async function readScheduleRegistry(file) {
  return validateScheduleRegistry(await readJson(file));
}

function findPlanTask(planRegistry, planId, taskId) {
  const plan = planRegistry.plans.find(item => item.proposal.plan_id === planId);
  if (!plan) throw new Error(`Unknown preparation plan: ${planId}`);
  const task = plan.proposal.tasks.find(item => item.id === taskId);
  if (!task) throw new Error(`Task ${taskId} is outside preparation plan ${planId}.`);
  return { plan, task };
}

function latestEvents(events) {
  const latest = new Map();
  for (const event of events) latest.set(event.task_id, event);
  return latest;
}

export async function recordTaskProgress(progressFile, planFile, planId, taskId, inputValue, { at } = {}) {
  object(inputValue, 'Task progress input');
  exactKeys(inputValue, ['idempotency_key', 'status', 'remaining_minutes', 'note'], 'Task progress input');
  stableId(planId, 'plan', 'Task progress plan ID');
  stableId(taskId, 'task', 'Task progress task ID');
  const occurredAt = eventTime(at);
  const plans = await readPlanRegistry(planFile);
  const { plan, task } = findPlanTask(plans, planId, taskId);
  if (Date.parse(occurredAt) < Date.parse(plan.approved_at)) throw new Error('Task progress cannot predate plan approval.');
  const candidate = validateProgressEvent({
    id: createStableId('progress'), idempotency_key: inputValue.idempotency_key, plan_id: planId, task_id: taskId,
    status: inputValue.status, remaining_minutes: inputValue.remaining_minutes, note: inputValue.note, occurred_at: occurredAt
  });
  if (candidate.remaining_minutes > task.estimated_minutes) throw new Error('Remaining effort cannot exceed the approved task estimate.');
  let replay = false;
  const updated = await updateJson(progressFile, defaultTaskProgressRegistry(), current => {
    const registry = validateTaskProgressRegistry(current);
    const keyed = registry.events.find(item => item.idempotency_key === candidate.idempotency_key);
    if (keyed) {
      const replayShape = { ...candidate, id: keyed.id, occurred_at: keyed.occurred_at };
      if (!same(keyed, replayShape)) throw new Error('Task progress idempotency key already exists with different content.');
      replay = true;
      return registry;
    }
    const prior = [...registry.events].reverse().find(item => item.task_id === taskId);
    if (prior && Date.parse(candidate.occurred_at) < Date.parse(prior.occurred_at)) throw new Error('Task progress cannot be recorded out of order.');
    if (!prior && candidate.status === 'reopened') throw new Error('A task cannot be reopened before completion.');
    if (prior?.status === 'completed' && candidate.status !== 'reopened') throw new Error('A completed task must be explicitly reopened before further progress.');
    if (prior?.status !== 'completed' && candidate.status === 'reopened') throw new Error('Only a completed task can be reopened.');
    registry.events.push(candidate);
    registry.updated_at = occurredAt;
    return validateTaskProgressRegistry(registry);
  });
  const event = updated.events.find(item => item.idempotency_key === candidate.idempotency_key);
  if (!replay) await appendScheduleAudit(progressFile, 'task.progress_recorded', 'task', taskId, occurredAt, { progress_event_id: event.id, plan_id: planId, status: event.status });
  return { status: replay ? 'already_recorded' : 'recorded', event };
}

export async function listTaskProgress(progressFile, { planId, taskId } = {}) {
  if (planId !== undefined) stableId(planId, 'plan', 'Task progress plan ID');
  if (taskId !== undefined) stableId(taskId, 'task', 'Task progress task ID');
  return (await readTaskProgressRegistry(progressFile)).events
    .filter(item => (planId === undefined || item.plan_id === planId) && (taskId === undefined || item.task_id === taskId))
    .map(item => structuredClone(item));
}

function latestCarryByTask(registry) {
  const latest = new Map();
  for (const record of registry.carry_forwards) for (const adjustment of record.proposal.adjustments) latest.set(adjustment.task_id, record);
  return latest;
}

function taskSignature(task, requirements) {
  if (task.scope !== 'shared') return `task:${task.id}`;
  const requirementKeys = task.requirement_ids.map(id => requirements.get(id)?.normalization.key).filter(Boolean).sort();
  return `shared:${createHash('sha256').update(JSON.stringify({
    module: task.module,
    requirements: [...new Set(requirementKeys)],
    competencies: [...task.competency_ids].sort(),
    evidence: task.expected_evidence,
    criteria: [...task.completion_criteria].sort()
  })).digest('hex')}`;
}

function derivedStatus(events) {
  if (!events.length) return 'planned';
  if (events.every(item => item.status === 'completed')) return 'completed';
  if (events.some(item => item.status === 'in_progress' || item.status === 'reopened')) return 'in_progress';
  if (events.some(item => item.status === 'deferred')) return 'deferred';
  return 'planned';
}

export async function getCombinedSchedule(planFile, progressFile, scheduleFile, campaignFile, competencyFile, requirementFile, {
  campaignIds, includeCompleted = false, from, to
} = {}) {
  if (campaignIds !== undefined) {
    if (!Array.isArray(campaignIds)) throw new Error('Schedule campaign IDs are invalid.');
    campaignIds.forEach(id => stableId(id, 'campaign', 'Schedule campaign ID'));
    unique(campaignIds, 'Schedule campaign IDs');
  }
  if (from !== undefined) timestamp(from, 'Schedule from');
  if (to !== undefined) timestamp(to, 'Schedule to');
  if (from && to && Date.parse(to) <= Date.parse(from)) throw new Error('Schedule to must follow from.');
  const [plans, progress, schedules, campaigns, requirementsRegistry] = await Promise.all([
    readPlanRegistry(planFile), readTaskProgressRegistry(progressFile), readScheduleRegistry(scheduleFile),
    readCampaignRegistry(campaignFile, competencyFile, requirementFile), readRequirementRegistry(requirementFile, competencyFile)
  ]);
  const activeCampaigns = new Set(campaigns.campaigns.filter(item => item.status === 'active').map(item => item.id));
  const selected = campaignIds ? new Set(campaignIds) : activeCampaigns;
  for (const id of selected) if (!activeCampaigns.has(id)) throw new Error(`Schedule campaign is not active: ${id}`);
  const latestProgress = latestEvents(progress.events);
  const latestCarry = latestCarryByTask(schedules);
  const requirements = new Map(requirementsRegistry.requirements.map(item => [item.id, item]));
  const grouped = new Map();
  for (const record of plans.plans) {
    for (const task of record.proposal.tasks) {
      const relevantCampaigns = task.campaign_ids.filter(id => selected.has(id));
      if (!relevantCampaigns.length) continue;
      const carry = latestCarry.get(task.id)?.proposal.adjustments.find(item => item.task_id === task.id);
      const source = {
        plan_id: record.proposal.plan_id, task_id: task.id, campaign_ids: relevantCampaigns,
        original_start_at: task.start_at, original_due_at: task.due_at,
        start_at: carry?.start_at ?? task.start_at, due_at: carry?.due_at ?? task.due_at,
        remaining_minutes: latestProgress.get(task.id)?.remaining_minutes ?? task.estimated_minutes,
        status: latestProgress.get(task.id)?.status ?? 'planned', carry_forward_id: latestCarry.get(task.id)?.proposal.id ?? null
      };
      const key = taskSignature(task, requirements);
      if (!grouped.has(key)) grouped.set(key, { key, task, sources: [] });
      grouped.get(key).sources.push(source);
    }
  }
  const items = [...grouped.values()].map(group => {
    const starts = group.sources.map(item => item.start_at);
    const dues = group.sources.map(item => item.due_at);
    const status = derivedStatus(group.sources.map(item => ({ status: item.status })));
    return {
      schedule_item_id: group.key,
      title: group.task.title,
      purpose: group.task.purpose,
      module: group.task.module,
      scope: group.task.scope,
      company: group.task.company,
      priority: group.sources.reduce((best, source) => {
        const task = plans.plans.find(item => item.proposal.plan_id === source.plan_id).proposal.tasks.find(item => item.id === source.task_id);
        return PRIORITY_ORDER.indexOf(task.priority) < PRIORITY_ORDER.indexOf(best) ? task.priority : best;
      }, group.task.priority),
      start_at: [...starts].sort()[0],
      due_at: [...dues].sort()[0],
      estimated_minutes: Math.max(...group.sources.map(item => {
        const task = plans.plans.find(record => record.proposal.plan_id === item.plan_id).proposal.tasks.find(candidate => candidate.id === item.task_id);
        return task.estimated_minutes;
      })),
      remaining_minutes: Math.max(...group.sources.map(item => item.remaining_minutes)),
      status,
      timeline_conflict: new Set(starts).size > 1 || new Set(dues).size > 1,
      source_tasks: group.sources
    };
  }).filter(item => (includeCompleted || item.status !== 'completed')
    && (from === undefined || Date.parse(item.due_at) >= Date.parse(from))
    && (to === undefined || Date.parse(item.start_at) < Date.parse(to)));
  items.sort((left, right) => Date.parse(left.start_at) - Date.parse(right.start_at) || PRIORITY_ORDER.indexOf(left.priority) - PRIORITY_ORDER.indexOf(right.priority));
  return { generated_at: new Date().toISOString(), campaign_ids: [...selected].sort(), items };
}

function validateCarryInput(value) {
  object(value, 'Carry-forward input');
  exactKeys(value, ['title', 'window_start', 'window_end', 'available_minutes', 'adjustments', 'assumptions', 'unresolved_risks'], 'Carry-forward input');
  return validateCarryForwardProposal({
    schema_version: 1, id: createStableId('carry'), title: value.title, window_start: value.window_start,
    window_end: value.window_end, available_minutes: value.available_minutes, adjustments: value.adjustments,
    assumptions: value.assumptions, unresolved_risks: value.unresolved_risks,
    progress_snapshot: Object.fromEntries(value.adjustments.map(item => [item.task_id, createStableId('progress')])),
    prior_carry_snapshot: Object.fromEntries(value.adjustments.map(item => [item.task_id, null])),
    created_at: new Date().toISOString()
  });
}

function taskIndex(plans) {
  return new Map(plans.plans.flatMap(record => record.proposal.tasks.map(task => [task.id, { record, task }])));
}

function knownDeadline(record, task) {
  return record.proposal.planning_basis.interview_deadlines
    .filter(item => task.campaign_ids.includes(item.campaign_id) && item.deadline !== null)
    .map(item => item.deadline).sort()[0] ?? null;
}

function validateCarryAgainstState(proposal, plans, progress, schedules) {
  const tasks = taskIndex(plans);
  const latestProgress = latestEvents(progress.events);
  const latestCarry = latestCarryByTask(schedules);
  const ordered = [...proposal.adjustments].sort((a, b) => Date.parse(a.start_at) - Date.parse(b.start_at));
  if (ordered.some((item, index) => index > 0 && Date.parse(item.start_at) < Date.parse(ordered[index - 1].due_at))) {
    throw new Error('Carry-forward adjustments must form a non-overlapping timeline.');
  }
  if (ordered.reduce((sum, item) => sum + item.remaining_minutes, 0) > proposal.available_minutes) {
    throw new Error('Carry-forward effort exceeds available time.');
  }
  for (const adjustment of proposal.adjustments) {
    const linked = tasks.get(adjustment.task_id);
    if (!linked) throw new Error(`Unknown preparation task: ${adjustment.task_id}`);
    const current = latestProgress.get(adjustment.task_id);
    if (!current || !['deferred', 'in_progress', 'reopened'].includes(current.status)) {
      throw new Error('Only explicitly unfinished tasks can be carried forward.');
    }
    if (adjustment.remaining_minutes !== current.remaining_minutes) throw new Error('Carry-forward effort must match the latest recorded remaining effort.');
    if (Date.parse(adjustment.start_at) < Date.parse(proposal.window_start) || Date.parse(adjustment.due_at) > Date.parse(proposal.window_end)) {
      throw new Error('Carry-forward adjustment lies outside its proposed window.');
    }
    const deadline = knownDeadline(linked.record, linked.task);
    if (deadline && Date.parse(adjustment.due_at) > Date.parse(deadline)) throw new Error('Carry-forward adjustment exceeds a known interview deadline.');
    const latest = latestCarry.get(adjustment.task_id);
    if (proposal.progress_snapshot[adjustment.task_id] !== current.id
      || proposal.prior_carry_snapshot[adjustment.task_id] !== (latest?.proposal.id ?? null)) {
      throw new Error('Carry-forward basis changed after review; create a new proposal.');
    }
  }
}

export async function previewCarryForward(planFile, progressFile, scheduleFile, inputValue, { at } = {}) {
  const normalized = validateCarryInput(inputValue);
  const createdAt = eventTime(at);
  const [plans, progress, schedules] = await Promise.all([
    readPlanRegistry(planFile), readTaskProgressRegistry(progressFile), readScheduleRegistry(scheduleFile)
  ]);
  const latestProgress = latestEvents(progress.events);
  const latestCarry = latestCarryByTask(schedules);
  const proposal = validateCarryForwardProposal({
    ...normalized,
    id: createStableId('carry'),
    progress_snapshot: Object.fromEntries(normalized.adjustments.map(item => [item.task_id, latestProgress.get(item.task_id)?.id ?? null])),
    prior_carry_snapshot: Object.fromEntries(normalized.adjustments.map(item => [item.task_id, latestCarry.get(item.task_id)?.proposal.id ?? null])),
    created_at: createdAt
  });
  validateCarryAgainstState(proposal, plans, progress, schedules);
  return proposal;
}

export async function saveCarryForward(scheduleFile, planFile, progressFile, proposalValue, { confirmed = false, at } = {}) {
  if (confirmed !== true) throw new Error('Saving a carry-forward schedule requires explicit owner confirmation.');
  const proposal = validateCarryForwardProposal(proposalValue);
  const approvedAt = eventTime(at);
  if (Date.parse(approvedAt) < Date.parse(proposal.created_at)) throw new Error('Carry-forward approval cannot precede its proposal.');
  const [plans, progress, currentSchedules] = await Promise.all([
    readPlanRegistry(planFile), readTaskProgressRegistry(progressFile), readScheduleRegistry(scheduleFile)
  ]);
  const existing = currentSchedules.carry_forwards.find(item => item.proposal.id === proposal.id);
  if (existing) {
    if (!same(existing.proposal, proposal)) throw new Error('Carry-forward proposal ID already exists with different content.');
    return { status: 'already_saved', carry_forward: existing };
  }
  validateCarryAgainstState(proposal, plans, progress, currentSchedules);
  const updated = await updateJson(scheduleFile, defaultScheduleRegistry(), current => {
    const registry = validateScheduleRegistry(current);
    const concurrent = registry.carry_forwards.find(item => item.proposal.id === proposal.id);
    if (concurrent) {
      if (!same(concurrent.proposal, proposal)) throw new Error('Carry-forward proposal ID already exists with different content.');
      return registry;
    }
    validateCarryAgainstState(proposal, plans, progress, registry);
    registry.carry_forwards.push(validateCarryRecord({ proposal, status: 'approved', approved_at: approvedAt }));
    registry.updated_at = approvedAt;
    return validateScheduleRegistry(registry);
  });
  const record = updated.carry_forwards.find(item => item.proposal.id === proposal.id);
  await appendScheduleAudit(scheduleFile, 'schedule.carry_forward_approved', 'carry_forward', proposal.id, approvedAt, { task_ids: proposal.adjustments.map(item => item.task_id) });
  return { status: 'saved', carry_forward: record };
}

export async function listCarryForwards(scheduleFile) {
  return (await readScheduleRegistry(scheduleFile)).carry_forwards.map(item => structuredClone(item));
}

async function appendScheduleAudit(file, action, targetType, targetId, occurredAt, details) {
  await appendJsonl(scheduleAuditFile(path.dirname(file)), {
    id: createStableId('audit'), action, target_type: targetType, target_id: targetId, occurred_at: occurredAt, details
  });
}

function validateAuditEvent(value) {
  object(value, 'Schedule audit event');
  exactKeys(value, ['id', 'action', 'target_type', 'target_id', 'occurred_at', 'details'], 'Schedule audit event');
  stableId(value.id, 'audit', 'Schedule audit event ID');
  const valid = (value.action === 'task.progress_recorded' && value.target_type === 'task' && ID.task.test(value.target_id))
    || (value.action === 'schedule.carry_forward_approved' && value.target_type === 'carry_forward' && ID.carry.test(value.target_id));
  if (!valid) throw new Error('Schedule audit event is invalid.');
  timestamp(value.occurred_at, 'Schedule audit occurred_at');
  object(value.details, 'Schedule audit details');
  return structuredClone(value);
}

export async function listScheduleAudit(file) {
  const events = (await readJsonl(scheduleAuditFile(path.dirname(file)))).map(validateAuditEvent);
  unique(events.map(item => item.id), 'Schedule audit event IDs');
  return events;
}
