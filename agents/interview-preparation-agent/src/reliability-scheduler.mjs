import path from 'node:path';
import { createStableId, readJson, updateJson, writeJson } from './storage.mjs';
import { reviewCampaignReliability } from './reliability.mjs';

const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}';
const id = (value, prefix) => typeof value === 'string' && new RegExp(`^${prefix}_${UUID}$`).test(value);
const time = value => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(value) && Number.isFinite(Date.parse(value));
const integer = (value, min, max) => Number.isSafeInteger(value) && value >= min && value <= max;
const exact = (value, keys) => value && typeof value === 'object' && !Array.isArray(value)
  && JSON.stringify(Object.keys(value).sort()) === JSON.stringify([...keys].sort());
const eventTime = value => {
  const result = value instanceof Date ? value.toISOString() : value ?? new Date().toISOString();
  if (!time(result)) throw new Error('Scheduler time must be an ISO date-time.');
  return new Date(result).toISOString();
};
const DAY = 86_400_000;
export const reliabilitySchedulerFile = memoryDir => path.join(memoryDir, 'reliability-scheduler.json');
export const defaultReliabilityScheduler = () => ({ version: 1, schedules: [], occurrences: [], updated_at: new Date().toISOString() });

export function validateReliabilityScheduler(value) {
  if (!exact(value, ['version', 'schedules', 'occurrences', 'updated_at']) || value.version !== 1
    || !Array.isArray(value.schedules) || !Array.isArray(value.occurrences) || !time(value.updated_at)) {
    throw new Error('Reliability scheduler registry is invalid.');
  }
  const schedules = new Map();
  for (const item of value.schedules) {
    if (!exact(item, ['id', 'campaign_id', 'interval_days', 'inactivity_days', 'next_due_at', 'enabled', 'created_at'])
      || !id(item.id, 'review-schedule') || !id(item.campaign_id, 'campaign')
      || !integer(item.interval_days, 1, 3650) || !integer(item.inactivity_days, 1, 3650)
      || !time(item.next_due_at) || !time(item.created_at) || typeof item.enabled !== 'boolean'
      || schedules.has(item.id)) throw new Error('Reliability schedule is invalid.');
    schedules.set(item.id, item);
  }
  if (new Set(value.schedules.map(item => item.campaign_id)).size !== value.schedules.length) {
    throw new Error('A campaign can have only one reliability schedule.');
  }
  const keys = new Set();
  for (const item of value.occurrences) {
    if (!exact(item, ['id', 'schedule_id', 'due_at', 'status', 'attempts', 'last_attempt_at', 'result', 'error'])
      || !id(item.id, 'review-occurrence') || !schedules.has(item.schedule_id) || !time(item.due_at)
      || !['running', 'completed', 'failed'].includes(item.status) || !integer(item.attempts, 1, 1000)
      || !time(item.last_attempt_at) || (item.error !== null && (typeof item.error !== 'string' || !item.error.trim() || item.error.length > 1000))
      || (item.status === 'completed' ? !item.result || typeof item.result !== 'object' || item.error !== null : item.result !== null)
      || (item.status === 'failed' && item.error === null) || (item.status === 'running' && item.error !== null)) {
      throw new Error('Reliability schedule occurrence is invalid.');
    }
    const key = `${item.schedule_id}:${new Date(item.due_at).toISOString()}`;
    if (keys.has(key)) throw new Error('Reliability schedule occurrence is duplicated.');
    keys.add(key);
  }
  return structuredClone(value);
}

export async function initializeReliabilityScheduler(memoryDir) {
  const file = reliabilitySchedulerFile(memoryDir);
  const existing = await readJson(file, null);
  if (existing === null) await writeJson(file, defaultReliabilityScheduler());
  else validateReliabilityScheduler(existing);
  return file;
}

export async function readReliabilityScheduler(file) {
  return validateReliabilityScheduler(await readJson(file));
}

export async function configureReliabilitySchedule(file, campaignFile, competencyFile, requirementFile, resourceFile, practiceFile, input, { at } = {}) {
  if (!exact(input, ['campaign_id', 'interval_days', 'inactivity_days', 'first_due_at'])
    || !id(input.campaign_id, 'campaign') || !integer(input.interval_days, 1, 3650)
    || !integer(input.inactivity_days, 1, 3650) || !time(input.first_due_at)) throw new Error('Reliability schedule input is invalid.');
  const createdAt = eventTime(at);
  const firstDueAt = eventTime(input.first_due_at);
  if (Date.parse(firstDueAt) < Date.parse(createdAt)) throw new Error('First review cannot be scheduled in the past.');
  await reviewCampaignReliability(campaignFile, competencyFile, requirementFile, resourceFile, practiceFile, {
    campaignId: input.campaign_id, inactivityDays: input.inactivity_days, at: createdAt
  });
  const schedule = { id: createStableId('review-schedule'), campaign_id: input.campaign_id, interval_days: input.interval_days,
    inactivity_days: input.inactivity_days, next_due_at: firstDueAt, enabled: true, created_at: createdAt };
  const updated = await updateJson(file, defaultReliabilityScheduler(), current => {
    const registry = validateReliabilityScheduler(current);
    const existing = registry.schedules.find(item => item.campaign_id === schedule.campaign_id);
    if (existing) {
      if (existing.enabled && existing.interval_days === schedule.interval_days && existing.inactivity_days === schedule.inactivity_days
        && existing.created_at === schedule.created_at && existing.next_due_at === schedule.next_due_at) return registry;
      throw new Error('Campaign already has a reliability schedule.');
    }
    registry.schedules.push(schedule); registry.updated_at = createdAt;
    return validateReliabilityScheduler(registry);
  });
  return updated.schedules.find(item => item.campaign_id === input.campaign_id);
}

export async function setReliabilityScheduleEnabled(file, scheduleId, enabled, { at } = {}) {
  if (!id(scheduleId, 'review-schedule') || typeof enabled !== 'boolean') throw new Error('Reliability schedule selection is invalid.');
  const now = eventTime(at);
  const updated = await updateJson(file, defaultReliabilityScheduler(), current => {
    const registry = validateReliabilityScheduler(current);
    const schedule = registry.schedules.find(item => item.id === scheduleId);
    if (!schedule) throw new Error('Unknown reliability schedule.');
    schedule.enabled = enabled; registry.updated_at = now;
    return validateReliabilityScheduler(registry);
  });
  return updated.schedules.find(item => item.id === scheduleId);
}

// Claims are persisted before work. A crash leaves a visible running occurrence that
// requires explicit recovery; no other worker can execute the same due occurrence.
export async function runReliabilitySchedules(file, campaignFile, competencyFile, requirementFile, resourceFile, practiceFile,
  { maxOccurrences = 5, at, reviewer = reviewCampaignReliability } = {}) {
  if (!integer(maxOccurrences, 1, 20)) throw new Error('Scheduler catch-up limit must be between 1 and 20.');
  const now = eventTime(at);
  const results = [];
  for (let index = 0; index < maxOccurrences; index++) {
    let claimed = null;
    await updateJson(file, defaultReliabilityScheduler(), current => {
      const registry = validateReliabilityScheduler(current);
      const candidates = registry.schedules.filter(item => item.enabled && Date.parse(item.next_due_at) <= Date.parse(now))
        .filter(item => !registry.occurrences.some(occurrence => occurrence.schedule_id === item.id
          && occurrence.due_at === item.next_due_at && occurrence.status !== 'completed'))
        .sort((a, b) => Date.parse(a.next_due_at) - Date.parse(b.next_due_at) || a.id.localeCompare(b.id));
      const schedule = candidates[0];
      if (!schedule) return registry;
      const occurrence = { id: createStableId('review-occurrence'), schedule_id: schedule.id, due_at: schedule.next_due_at,
        status: 'running', attempts: 1, last_attempt_at: now, result: null, error: null };
      registry.occurrences.push(occurrence); registry.updated_at = now;
      claimed = { schedule: structuredClone(schedule), occurrence: structuredClone(occurrence) };
      return validateReliabilityScheduler(registry);
    });
    if (!claimed) break;
    results.push(await executeClaim(file, campaignFile, competencyFile, requirementFile, resourceFile, practiceFile, claimed, now, reviewer));
  }
  const registry = await readReliabilityScheduler(file);
  return { processed: results, remaining_due: registry.schedules.filter(item => item.enabled && Date.parse(item.next_due_at) <= Date.parse(now)).length,
    blocked_occurrences: registry.occurrences.filter(item => item.status !== 'completed').map(item => ({ id: item.id, status: item.status, error: item.error })) };
}

async function executeClaim(file, campaignFile, competencyFile, requirementFile, resourceFile, practiceFile, claim, now, reviewer) {
  let result = null; let error = null;
  try {
    result = await reviewer(campaignFile, competencyFile, requirementFile, resourceFile, practiceFile, {
      campaignId: claim.schedule.campaign_id, inactivityDays: claim.schedule.inactivity_days, at: now
    });
    if (!result || typeof result !== 'object' || Array.isArray(result)) throw new Error('Reliability review returned no valid result.');
  } catch (failure) {
    result = null;
    error = String(failure?.message || 'Reliability review failed.').replace(/\p{C}/gu, ' ').trim().slice(0, 1000) || 'Reliability review failed.';
  }
  const updated = await updateJson(file, defaultReliabilityScheduler(), current => {
    const registry = validateReliabilityScheduler(current);
    const occurrence = registry.occurrences.find(item => item.id === claim.occurrence.id);
    if (!occurrence || occurrence.status !== 'running' || occurrence.attempts !== claim.occurrence.attempts
      || occurrence.last_attempt_at !== claim.occurrence.last_attempt_at) throw new Error('Reliability occurrence claim changed during execution.');
    const schedule = registry.schedules.find(item => item.id === occurrence.schedule_id);
    if (schedule.next_due_at !== occurrence.due_at) throw new Error('Reliability schedule changed during execution.');
    occurrence.status = error ? 'failed' : 'completed'; occurrence.error = error; occurrence.result = result;
    if (!error) schedule.next_due_at = new Date(Date.parse(occurrence.due_at) + schedule.interval_days * DAY).toISOString();
    registry.updated_at = now;
    return validateReliabilityScheduler(registry);
  });
  return updated.occurrences.find(item => item.id === claim.occurrence.id);
}

export async function retryReliabilityOccurrence(file, campaignFile, competencyFile, requirementFile, resourceFile, practiceFile,
  occurrenceId, { at, reviewer = reviewCampaignReliability } = {}) {
  if (!id(occurrenceId, 'review-occurrence')) throw new Error('Reliability occurrence ID is invalid.');
  const now = eventTime(at); let claim;
  await updateJson(file, defaultReliabilityScheduler(), current => {
    const registry = validateReliabilityScheduler(current);
    const occurrence = registry.occurrences.find(item => item.id === occurrenceId);
    if (!occurrence || occurrence.status !== 'failed') throw new Error('Only a failed occurrence can be retried.');
    const schedule = registry.schedules.find(item => item.id === occurrence.schedule_id);
    if (!schedule.enabled) throw new Error('Enable the reliability schedule before retrying.');
    occurrence.status = 'running'; occurrence.error = null; occurrence.attempts++; occurrence.last_attempt_at = now;
    registry.updated_at = now; claim = { schedule: structuredClone(schedule), occurrence: structuredClone(occurrence) };
    return validateReliabilityScheduler(registry);
  });
  return executeClaim(file, campaignFile, competencyFile, requirementFile, resourceFile, practiceFile, claim, now, reviewer);
}

export async function recoverInterruptedReliabilityOccurrence(file, occurrenceId, { at } = {}) {
  if (!id(occurrenceId, 'review-occurrence')) throw new Error('Reliability occurrence ID is invalid.');
  const now = eventTime(at);
  const updated = await updateJson(file, defaultReliabilityScheduler(), current => {
    const registry = validateReliabilityScheduler(current);
    const occurrence = registry.occurrences.find(item => item.id === occurrenceId);
    if (!occurrence || occurrence.status !== 'running') throw new Error('Only a running occurrence can be marked interrupted.');
    if (Date.parse(now) - Date.parse(occurrence.last_attempt_at) < 300_000) throw new Error('Wait at least five minutes before recovering an interrupted review.');
    occurrence.status = 'failed'; occurrence.error = 'Review was interrupted; owner may retry it.'; registry.updated_at = now;
    return validateReliabilityScheduler(registry);
  });
  return updated.occurrences.find(item => item.id === occurrenceId);
}
