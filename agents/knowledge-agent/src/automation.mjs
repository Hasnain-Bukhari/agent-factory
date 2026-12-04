import path from 'node:path';
import { readJson, readJsonl, updateJson } from './storage.mjs';

const TIME = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const MAX_SOURCES_PER_PROGRAM = 12;
const MAX_SELECTED_SOURCES = 1;
const MAX_AGENDA_ITEMS = 4;
const MAX_CHANNEL_MESSAGE = 4_000;
const MAX_ERROR = 500;
const MAX_ATTEMPTS = 3;
const STALE_CLAIM_MS = 5 * 60 * 1_000;
const RETRY_DELAYS_MS = [60_000, 5 * 60_000, 15 * 60_000];
const MAX_AGENDA_CATCHUP_MINUTES = 4 * 60;
const CHANNELS = new Set(['telegram', 'whatsapp']);

function defaultState() {
  return {
    version: 1,
    config: { enabled: false, agenda_time: '08:00', evening_time: '20:00', combined_daily_minutes: 60, delivery_channel: null, chat_id: null, delivery_owner_id: null },
    jobs: {},
    closures: {},
    telegram: { update_offset: 0, last_update: null, pending_update: null, recent_ids: [] },
    whatsapp: { update_offset: null, last_update: null, pending_update: null, recent_ids: [] },
    last_checked_date: null
  };
}

function requiredTime(value, name) {
  if (typeof value !== 'string' || !TIME.test(value)) throw new Error(`${name} must use HH:MM in 24-hour time.`);
  return value;
}

function budgetValue(value) {
  const number = Number(value);
  if (!Number.isInteger(number) || number < 5 || number > 1_440) throw new Error('combined_daily_minutes must be an integer from 5 to 1440.');
  return number;
}

function timezoneValue(value) {
  if (typeof value !== 'string' || !value.trim()) throw new Error('A learner timezone is required.');
  try { new Intl.DateTimeFormat('en-US', { timeZone: value }).format(new Date()); } catch { throw new Error(`Invalid learner timezone: ${value}`); }
  return value;
}

function localParts(value, timezone) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
  }).formatToParts(value);
  const item = Object.fromEntries(parts.map(part => [part.type, part.value]));
  return { date: `${item.year}-${item.month}-${item.day}`, minutes: Number(item.hour) * 60 + Number(item.minute) };
}

function timeMinutes(value) {
  const [hour, minute] = value.split(':').map(Number);
  return hour * 60 + minute;
}

function compact(value, max) {
  const text = String(value).replace(/\s+/g, ' ').trim();
  return text.length <= max ? text : `${text.slice(0, max - 1)}…`;
}

function resourcesFile(files, programId) {
  return path.join(files.programsDir, programId, 'resources.json');
}

function sessionFile(files, programId, date) {
  return path.join(files.programsDir, programId, 'sessions', `${date}.jsonl`);
}

function dayInTimezone(timestamp, date, timezone) {
  const value = new Date(timestamp);
  return !Number.isNaN(value.valueOf()) && localParts(value, timezone).date === date;
}

function adjacentUtcDates(date) {
  const center = Date.parse(`${date}T00:00:00Z`);
  return [-1, 0, 1].map(offset => new Date(center + offset * 86_400_000).toISOString().slice(0, 10));
}

function cleanAgenda(result, candidates, budget) {
  if (!result || typeof result !== 'object' || !Array.isArray(result.items)) throw new Error('Daily agenda generation returned an invalid result.');
  if (result.items.length > MAX_AGENDA_ITEMS) throw new Error(`Daily agenda can contain at most ${MAX_AGENDA_ITEMS} tasks.`);
  const byProgram = new Map(candidates.map(program => [program.id, program]));
  const seen = new Set();
  const items = result.items.map((item, index) => {
    const program = byProgram.get(item?.program_id);
    if (!program) throw new Error(`Agenda referenced an inactive program: ${item?.program_id}`);
    const task = program.tasks.find(candidate => candidate.id === item?.task_id);
    if (!task || task.status !== 'pending') throw new Error(`Agenda referenced a non-pending task: ${item?.task_id}`);
    const key = `${program.id}:${task.id}`;
    if (seen.has(key)) throw new Error(`Agenda repeated task: ${task.id}`);
    seen.add(key);
    if (typeof item.resource_based !== 'boolean') throw new Error(`Agenda item ${index + 1} must declare whether it is resource-based.`);
    if (!Array.isArray(item.source_ids) || item.source_ids.length > MAX_SELECTED_SOURCES) throw new Error(`Agenda item ${index + 1} has invalid source references.`);
    const sourceIds = [...new Set(item.source_ids.map(String))];
    const sources = sourceIds.map(id => {
      const source = program.sources.find(candidate => candidate.id === id && candidate.access_status === 'reviewed');
      if (!source) throw new Error(`Agenda referenced an unreviewed or cross-program source: ${id}`);
      return source;
    });
    const resourceBased = task.resource_based === true || item.resource_based;
    if (resourceBased && !sources.length) throw new Error(`Resource-based task ${task.id} has no reviewed material.`);
    const reason = typeof item.reason === 'string' && item.reason.trim() ? item.reason.trim().slice(0, 2_000) : 'Pending work selected for today.';
    return { program_id: program.id, program_title: program.title, priority: program.priority, day_number: task.day_number, task_id: task.id, title: task.title, objective: task.objective, estimated_minutes: task.estimated_minutes, reason, resource_based: resourceBased, sources };
  });
  const totalMinutes = items.reduce((sum, item) => sum + item.estimated_minutes, 0);
  if (totalMinutes > budget) throw new Error(`Generated agenda exceeds the combined daily budget (${totalMinutes}/${budget} minutes).`);
  if (!items.length && candidates.some(program => program.tasks.some(task => task.estimated_minutes <= budget))) throw new Error('Generated agenda omitted every task that fits the combined daily budget.');
  return items.sort((left, right) => right.priority - left.priority || result.items.findIndex(item => item.task_id === left.task_id && item.program_id === left.program_id) - result.items.findIndex(item => item.task_id === right.task_id && item.program_id === right.program_id));
}

function renderAgenda(date, items, budget) {
  const lines = [`Daily learning agenda — ${date}`, `Budget: ${items.reduce((sum, item) => sum + item.estimated_minutes, 0)}/${budget} minutes`];
  if (!items.length) return `${lines.join('\n')}\nNo pending task fits today's active-program agenda.`;
  let current = null;
  for (const item of items) {
    if (current !== item.program_id) {
      lines.push('', `${compact(item.program_title, 80)} — Day ${item.day_number} (priority ${item.priority})`);
      current = item.program_id;
    }
    lines.push(`- ${compact(item.title, 100)} (${item.task_id}) — ${item.estimated_minutes} minutes`, `  ${compact(item.reason, 100)}`);
    for (const source of item.sources) {
      const locations = (source.sections || []).map(section => section.locator).join('; ');
      lines.push(`  Reviewed: ${compact(source.title, 80)} — ${compact(locations, 100)}`, `  ${compact(source.final_url || source.canonical_url, 300)}`);
    }
  }
  const message = lines.join('\n');
  if (message.length > MAX_CHANNEL_MESSAGE) throw new Error('Generated daily agenda exceeds the channel message safety limit.');
  return message;
}

function renderEvening(date, programs) {
  const lines = [`Evening learning check-in — ${date}`];
  if (!programs.length) lines.push('No active-program learning activity was recorded today.');
  for (const item of programs.slice(0, 12)) {
    lines.push('', compact(item.title, 100), `- Activity events: ${item.activity_count}`, `- Tasks completed today: ${item.completed.length}`, `- Pending tasks: ${item.pending_count}`, `- Open questions: ${item.open_questions}`, `- Open knowledge gaps: ${item.open_gaps}`);
  }
  if (programs.length > 12) lines.push('', `${programs.length - 12} additional active programs were omitted from this compact check-in.`);
  lines.push('', 'Nothing was marked complete automatically. Use /close to consolidate active programs with today\'s activity, or /close PROGRAM for one program. You can add more discussion and run /close again; the same dated note will be revised.');
  const message = lines.join('\n');
  if (message.length > MAX_CHANNEL_MESSAGE) throw new Error('Evening check-in exceeds the channel message safety limit.');
  return message;
}

export function createAutomationService({ files, programs, provider, profile, now = () => new Date(), deliveryChannel = null, deliveryOwnerId = null, lesson = null }) {
  if (!files?.automationFile || !files?.programsDir) throw new Error('Automation storage paths are required.');
  if (!programs?.list || !programs?.read) throw new Error('Program storage is required for automation.');

  async function readState() {
    return readJson(files.automationFile, defaultState());
  }

  async function configure(input = {}) {
    const learner = await profile();
    timezoneValue(learner.timezone);
    return updateJson(files.automationFile, defaultState(), current => {
      const config = {
        ...current.config,
        enabled: input.enabled === undefined ? true : Boolean(input.enabled),
        agenda_time: input.agenda_time === undefined ? current.config.agenda_time : requiredTime(input.agenda_time, 'agenda_time'),
        evening_time: input.evening_time === undefined ? current.config.evening_time : requiredTime(input.evening_time, 'evening_time'),
        combined_daily_minutes: input.combined_daily_minutes === undefined ? current.config.combined_daily_minutes : budgetValue(input.combined_daily_minutes)
      };
      if (timeMinutes(config.evening_time) <= timeMinutes(config.agenda_time)) throw new Error('evening_time must be later than agenda_time.');
      const lesson_schedules = input.enabled === false ? Object.fromEntries(Object.entries(current.lesson_schedules || {}).map(([id, schedule]) => [id, { ...schedule, enabled: false }])) : current.lesson_schedules;
      return { ...current, config, ...(lesson_schedules ? { lesson_schedules } : {}) };
    });
  }

  async function beginLessonSetup(programId) {
    const program = await programs.read(programId);
    if (program.status !== 'active') throw new Error('Only active programs can be scheduled.');
    await updateJson(files.automationFile, defaultState(), current => ({ ...current, pending_lesson_setup: program.id }));
  }

  async function configureLesson(date, time) {
    requiredTime(time, 'lesson time');
    const parsed = new Date(`${date}T00:00:00Z`);
    if (!DATE.test(date) || Number.isNaN(parsed.valueOf()) || parsed.toISOString().slice(0, 10) !== date) throw new Error('Start date must be a valid YYYY-MM-DD date.');
    const current = await readState();
    if (!current.pending_lesson_setup) throw new Error('Choose a program first with /daily setup PROGRAM.');
    const program = await programs.read(current.pending_lesson_setup);
    if (program.status !== 'active') throw new Error('Only active programs can be scheduled.');
    await updateJson(files.automationFile, defaultState(), state => ({ ...state, pending_lesson_setup: null, lesson_schedules: { ...(state.lesson_schedules || {}), [program.id]: { start_date: date, time, enabled: true } } }));
    return program;
  }

  async function tickLessons(state, local, at, timezone, deliver, preview) {
    for (const [id, schedule] of Object.entries(state.lesson_schedules || {})) {
      if (!schedule.enabled || local.date < schedule.start_date || local.minutes < timeMinutes(schedule.time) || local.minutes > timeMinutes(schedule.time) + MAX_AGENDA_CATCHUP_MINUTES) continue;
      const program = await programs.read(id);
      if (program.status !== 'active') continue;
      const pending = program.daily_tasks.filter(task => task.status === 'pending');
      if (!pending.length) continue;
      const day = Math.min(...pending.map(task => task.day_number));
      if (program.daily_tasks.some(task => task.day_number < day && task.completed_at && dayInTimezone(task.completed_at, local.date, timezone))) continue;
      const key = `${local.date}:lesson:${id}`;
      const existing = (await readState()).jobs[key];
      if (existing?.status === 'sent' || existing?.status === 'delivery_unknown' || existing?.status === 'skipped') continue;
      if (!existing?.snapshot) {
        if (existing?.status === 'failed' && (existing.attempts >= MAX_ATTEMPTS || (existing.retry_after && at.valueOf() < Date.parse(existing.retry_after)))) continue;
        try {
          if (typeof lesson !== 'function') throw new Error('Daily lesson generation is unavailable.');
          const message = await lesson(id, day);
          await updateJson(files.automationFile, defaultState(), current => ({ ...current, jobs: { ...current.jobs, [key]: current.jobs[key]?.snapshot ? current.jobs[key] : { key, kind: 'lesson', date: local.date, status: 'pending', attempts: 0, snapshot: { message, day_number: day, program_id: id }, created_at: at.toISOString() } } }));
        } catch (error) {
          await updateJson(files.automationFile, defaultState(), current => {
            const prior = current.jobs[key] || { key, kind: 'lesson', date: local.date, attempts: 0, snapshot: null, created_at: at.toISOString() };
            const attempts = Math.min(prior.attempts + 1, MAX_ATTEMPTS);
            return { ...current, jobs: { ...current.jobs, [key]: { ...prior, status: 'failed', attempts, retry_after: new Date(at.valueOf() + RETRY_DELAYS_MS[attempts - 1]).toISOString(), last_error: String(error?.message || error).slice(0, MAX_ERROR) } } };
          });
          return { status: 'failed', date: local.date };
        }
      }
      if (preview) return { status: 'due', date: local.date, job: (await readState()).jobs[key] };
      if (typeof deliver !== 'function') throw new Error('A delivery function is required for a scheduled send.');
      return (await deliverJob(key, deliver)) || { status: (await readState()).jobs[key]?.status || 'not_due', date: local.date };
    }
    return null;
  }

  async function setDeliveryTarget(channel, targetId, ownerId = targetId) {
    if (!CHANNELS.has(channel)) throw new Error(`Unsupported delivery channel: ${channel}`);
    const target = String(targetId || '');
    const owner = String(ownerId || '');
    if (channel === 'telegram' && !/^\d{1,20}$/.test(target)) throw new Error('Invalid Telegram private chat ID.');
    if (channel === 'whatsapp' && !/^user:.+/.test(target)) throw new Error('Invalid WhatsApp creator ID.');
    if (target !== owner) throw new Error('Scheduled delivery must use the authenticated owner conversation.');
    if ((!deliveryChannel || deliveryChannel === channel) && deliveryOwnerId != null && owner !== String(deliveryOwnerId)) throw new Error('Scheduled delivery must use the configured owner conversation.');
    return updateJson(files.automationFile, defaultState(), current => ({
      ...current,
      config: { ...current.config, delivery_channel: channel, chat_id: target, delivery_owner_id: owner }
    }));
  }

  async function claimChannelUpdate(channel, update) {
    if (!CHANNELS.has(channel)) throw new Error(`Unsupported channel: ${channel}`);
    const rawId = channel === 'telegram' ? (typeof update === 'object' ? update?.update_id : update) : (typeof update === 'object' ? update?.id : update);
    const id = channel === 'telegram' ? Number(rawId) : String(rawId || '');
    if (channel === 'telegram' && (!Number.isSafeInteger(id) || id < 0)) throw new Error('Invalid Telegram update ID.');
    if (channel === 'whatsapp' && (!id || id.length > 256)) throw new Error('Invalid WhatsApp message ID.');
    const pending = channel === 'telegram' && typeof update === 'object' ? {
      update_id: id,
      message: update.message ? {
        message_id: update.message.message_id ?? null,
        from_id: String(update.message.from?.id ?? ''),
        chat_id: String(update.message.chat?.id ?? ''),
        chat_type: update.message.chat?.type ?? null,
        text: typeof update.message.text === 'string' ? update.message.text.slice(0, 10_000) : null
      } : null
    } : channel === 'whatsapp' && typeof update === 'object' ? {
      id,
      message: { from_id: String(update.from || ''), text: typeof update.text === 'string' ? update.text.slice(0, 10_000) : null, type: update.type || null }
    } : channel === 'telegram' ? { update_id: id, message: null } : { id, message: null };
    let claimed = false;
    await updateJson(files.automationFile, defaultState(), current => {
      const state = { ...defaultState()[channel], ...(current[channel] || {}) };
      if (channel === 'telegram' && id < state.update_offset) return current;
      if (state.recent_ids.includes(String(id)) || String(state.pending_update?.update_id ?? state.pending_update?.id ?? '') === String(id)) return current;
      claimed = true;
      return { ...current, [channel]: { ...state, last_update: { id, status: 'processing', claimed_at: now().toISOString(), finished_at: null }, pending_update: pending } };
    });
    return claimed;
  }

  async function finishChannelUpdate(channel, updateId, status) {
    if (!CHANNELS.has(channel)) throw new Error(`Unsupported channel: ${channel}`);
    const id = channel === 'telegram' ? Number(updateId) : String(updateId || '');
    if (!['processed', 'ignored', 'delivery_failed', 'notified'].includes(status)) throw new Error('Invalid channel update status.');
    return updateJson(files.automationFile, defaultState(), current => {
      const state = { ...defaultState()[channel], ...(current[channel] || {}) };
      if (String(state.last_update?.id) !== String(id)) return current;
      const finished = { ...state.last_update, status, finished_at: now().toISOString() };
      if (status === 'delivery_failed') return { ...current, [channel]: { ...state, last_update: finished } };
      const recentIds = [...state.recent_ids.filter(item => item !== String(id)), String(id)].slice(-100);
      const updateOffset = channel === 'telegram' ? Math.max(state.update_offset, id + 1) : state.update_offset;
      return { ...current, [channel]: { ...state, update_offset: updateOffset, recent_ids: recentIds, last_update: finished, pending_update: null } };
    });
  }

  async function setChannelCursor(channel, cursor) {
    if (!CHANNELS.has(channel)) throw new Error(`Unsupported channel: ${channel}`);
    if (channel !== 'whatsapp') throw new Error('Only WhatsApp uses an opaque channel cursor.');
    const value = cursor == null ? null : String(cursor);
    if (value != null && !/^\d+$/.test(value)) throw new Error('Invalid WhatsApp update cursor.');
    return updateJson(files.automationFile, defaultState(), current => ({
      ...current,
      whatsapp: { ...defaultState().whatsapp, ...(current.whatsapp || {}), update_offset: value }
    }));
  }

  const setDeliveryChat = chatId => setDeliveryTarget('telegram', chatId, chatId);
  const claimTelegramUpdate = update => claimChannelUpdate('telegram', update);
  const finishTelegramUpdate = (updateId, status) => finishChannelUpdate('telegram', updateId, status);

  async function candidatePrograms() {
    const summaries = (await programs.list({ includeArchived: false })).filter(item => item.status === 'active');
    const result = [];
    for (const summary of summaries) {
      const state = await programs.read(summary.id);
      const pending = state.daily_tasks.filter(task => task.status === 'pending');
      if (!pending.length) continue;
      const day = Math.min(...pending.map(task => task.day_number));
      const tasks = pending.filter(task => task.day_number === day);
      if (tasks[0]?.kind === 'rest') continue;
      const resources = await readJson(resourcesFile(files, state.id), { version: 1, sources: [], queries: [] });
      const assigned = state.learning ? tasks.map(task => state.learning.resources[state.learning.lessons[task.id]?.primary?.source_id]).filter(Boolean) : resources.sources;
      result.push({
        id: state.id, title: state.title, goal: state.goal, priority: state.priority, time_budget_minutes: state.time_budget_minutes,
        tasks, open_questions: state.open_questions.filter(item => item.status === 'open').slice(-8),
        knowledge_gaps: (state.knowledge_gaps || []).filter(item => item.status === 'open').slice(-8),
        sources: assigned.filter(item => item.access_status === 'reviewed').slice(-MAX_SOURCES_PER_PROGRAM)
      });
    }
    return result;
  }

  async function agendaFor(date) {
    if (!DATE.test(date)) throw new Error('date must use YYYY-MM-DD.');
    const state = await readState();
    const key = `${date}:agenda`;
    if (state.jobs[key]?.snapshot) return structuredClone(state.jobs[key].snapshot);
    if (!provider?.buildDailyAgenda) throw new Error('The configured provider does not support adaptive daily agendas.');
    const candidates = await candidatePrograms();
    const budget = budgetValue(state.config.combined_daily_minutes);
    let items = [];
    if (candidates.length) {
      const raw = await provider.buildDailyAgenda({ date, combined_daily_minutes: budget, programs: candidates.map(program => ({
        id: program.id, title: program.title, goal: program.goal, priority: program.priority, time_budget_minutes: program.time_budget_minutes,
        tasks: program.tasks, open_questions: program.open_questions, knowledge_gaps: program.knowledge_gaps,
        reviewed_sources: program.sources.map(source => ({ id: source.id, title: source.title, final_url: source.final_url, canonical_url: source.canonical_url, sections: source.sections, summary: source.summary }))
      })) });
      items = cleanAgenda(raw, candidates, budget);
    }
    const snapshot = { kind: 'agenda', date, items, total_minutes: items.reduce((sum, item) => sum + item.estimated_minutes, 0), budget_minutes: budget, message: renderAgenda(date, items, budget), generated_at: now().toISOString() };
    await updateJson(files.automationFile, defaultState(), current => {
      if (current.jobs[key]?.snapshot) return current;
      return { ...current, jobs: { ...current.jobs, [key]: { key, kind: 'agenda', date, status: 'pending', attempts: 0, snapshot, created_at: now().toISOString(), claimed_at: null, sent_at: null, retry_after: null, last_error: null } } };
    });
    return (await readState()).jobs[key].snapshot;
  }

  async function activityFor(program, date, timezone) {
    const events = [];
    for (const candidate of adjacentUtcDates(date)) events.push(...await readJsonl(sessionFile(files, program.id, candidate)));
    const daily = events.filter(event => dayInTimezone(event.at, date, timezone));
    const completed = program.daily_tasks.filter(task => task.completed_at && dayInTimezone(task.completed_at, date, timezone));
    const attempts = (program.learning?.attempts || []).filter(attempt => dayInTimezone(attempt.completed_at, date, timezone));
    return {
      id: program.id, title: program.title, activity_count: daily.length + attempts.length, completed,
      pending_count: program.daily_tasks.filter(task => task.status === 'pending').length,
      open_questions: program.open_questions.filter(item => item.status === 'open').length,
      open_gaps: (program.knowledge_gaps || []).filter(item => item.status === 'open').length,
      has_activity: daily.length > 0 || completed.length > 0 || attempts.length > 0
    };
  }

  async function eveningFor(date) {
    if (!DATE.test(date)) throw new Error('date must use YYYY-MM-DD.');
    const learner = await profile();
    const timezone = timezoneValue(learner.timezone);
    const current = await readState();
    const key = `${date}:evening`;
    if (current.jobs[key]?.snapshot) return structuredClone(current.jobs[key].snapshot);
    const summaries = (await programs.list({ includeArchived: false })).filter(item => item.status === 'active');
    const activity = [];
    for (const summary of summaries) activity.push(await activityFor(await programs.read(summary.id), date, timezone));
    const snapshot = { kind: 'evening', date, programs: activity, message: renderEvening(date, activity), generated_at: now().toISOString() };
    await updateJson(files.automationFile, defaultState(), state => {
      if (state.jobs[key]?.snapshot) return state;
      return { ...state, jobs: { ...state.jobs, [key]: { key, kind: 'evening', date, status: 'pending', attempts: 0, snapshot, created_at: now().toISOString(), claimed_at: null, sent_at: null, retry_after: null, last_error: null } } };
    });
    return (await readState()).jobs[key].snapshot;
  }

  async function claim(key, at) {
    let claimed = null;
    await updateJson(files.automationFile, defaultState(), current => {
      const job = current.jobs[key];
      if (!job || job.status === 'sent' || job.status === 'skipped' || job.status === 'delivery_unknown') return current;
      if (job.status === 'sending') {
        if (at.valueOf() - Date.parse(job.claimed_at) >= STALE_CLAIM_MS) {
          current.jobs[key] = { ...job, status: 'delivery_unknown', last_error: 'Delivery result is unknown after an interrupted send.' };
        }
        return current;
      }
      if (job.attempts >= MAX_ATTEMPTS || (job.retry_after && at.valueOf() < Date.parse(job.retry_after))) return current;
      claimed = { ...job, status: 'sending', attempts: job.attempts + 1, claimed_at: at.toISOString(), retry_after: null };
      return { ...current, jobs: { ...current.jobs, [key]: claimed } };
    });
    return claimed;
  }

  async function markSkipped(key, date, kind, reason) {
    await updateJson(files.automationFile, defaultState(), current => current.jobs[key] ? current : ({
      ...current, jobs: { ...current.jobs, [key]: { key, kind, date, status: 'skipped', attempts: 0, snapshot: null, created_at: now().toISOString(), last_error: reason } }
    }));
  }

  async function reconcileStaleClaims(at) {
    await updateJson(files.automationFile, defaultState(), current => {
      const jobs = { ...current.jobs };
      let changed = false;
      for (const [key, job] of Object.entries(jobs)) {
        if (job.status !== 'sending' || !job.claimed_at || at.valueOf() - Date.parse(job.claimed_at) < STALE_CLAIM_MS) continue;
        jobs[key] = { ...job, status: 'delivery_unknown', last_error: 'Delivery result is unknown after an interrupted send.' };
        changed = true;
      }
      return changed ? { ...current, jobs } : current;
    });
  }

  async function deliverJob(key, deliver) {
    const at = now();
    const job = await claim(key, at);
    if (!job) return null;
    const state = await readState();
    try {
      await deliver(state.config.chat_id, job.snapshot.message);
      await updateJson(files.automationFile, defaultState(), current => ({ ...current, jobs: { ...current.jobs, [key]: { ...current.jobs[key], status: 'sent', sent_at: now().toISOString(), last_error: null } } }));
      return { key, status: 'sent' };
    } catch (error) {
      await updateJson(files.automationFile, defaultState(), current => {
        const failed = current.jobs[key];
        const retry = RETRY_DELAYS_MS[Math.min(failed.attempts - 1, RETRY_DELAYS_MS.length - 1)];
        return { ...current, jobs: { ...current.jobs, [key]: { ...failed, status: 'failed', retry_after: new Date(now().valueOf() + retry).toISOString(), last_error: String(error?.message || error).slice(0, MAX_ERROR) } } };
      });
      return { key, status: 'failed' };
    }
  }

  async function tick({ deliver, preview = false } = {}) {
    const learner = await profile();
    const timezone = timezoneValue(learner.timezone);
    const at = now();
    const local = localParts(at, timezone);
    const state = await readState();
    if (!state.config.enabled && !Object.values(state.lesson_schedules || {}).some(item => item.enabled)) return { status: 'disabled', date: local.date };
    const configuredChannel = state.config.delivery_channel || (state.config.chat_id ? 'telegram' : null);
    if (!state.config.chat_id) return { status: 'waiting_for_owner_chat', date: local.date };
    if (deliveryChannel && configuredChannel !== deliveryChannel) return { status: 'inactive_delivery_channel', channel: configuredChannel, date: local.date };
    if (deliveryOwnerId != null && (state.config.chat_id !== String(deliveryOwnerId) || state.config.delivery_owner_id !== String(deliveryOwnerId))) return { status: 'waiting_for_owner_chat', date: local.date };
    await reconcileStaleClaims(at);
    const lessonResult = await tickLessons(state, local, at, timezone, deliver, preview);
    if (lessonResult) return lessonResult;
    if (!state.config.enabled) return { status: 'not_due', date: local.date };
    const agendaDue = timeMinutes(state.config.agenda_time);
    const eveningDue = timeMinutes(state.config.evening_time);
    let key = null;
    if (local.minutes >= eveningDue) {
      const agendaKey = `${local.date}:agenda`;
      await markSkipped(agendaKey, local.date, 'agenda', 'Agenda was missed after the evening check-in time.');
      key = `${local.date}:evening`;
    } else if (local.minutes >= agendaDue && local.minutes <= agendaDue + MAX_AGENDA_CATCHUP_MINUTES) {
      key = `${local.date}:agenda`;
    } else if (local.minutes > agendaDue + MAX_AGENDA_CATCHUP_MINUTES) {
      await markSkipped(`${local.date}:agenda`, local.date, 'agenda', 'Agenda catch-up window elapsed.');
    }
    await updateJson(files.automationFile, defaultState(), current => ({ ...current, last_checked_date: local.date }));
    if (!key) return { status: 'not_due', date: local.date };
    const existing = (await readState()).jobs[key];
    if (existing?.status === 'failed' && !existing.snapshot && (existing.attempts >= MAX_ATTEMPTS || (existing.retry_after && at.valueOf() < Date.parse(existing.retry_after)))) return { status: 'failed', date: local.date };
    try {
      if (key.endsWith(':agenda')) await agendaFor(local.date); else await eveningFor(local.date);
    } catch (error) {
      await updateJson(files.automationFile, defaultState(), current => {
        const prior = current.jobs[key] || { key, kind: key.endsWith(':agenda') ? 'agenda' : 'evening', date: local.date, attempts: 0, snapshot: null, created_at: at.toISOString() };
        const attempts = Math.min(prior.attempts + 1, MAX_ATTEMPTS);
        return { ...current, jobs: { ...current.jobs, [key]: { ...prior, status: 'failed', attempts, retry_after: new Date(at.valueOf() + RETRY_DELAYS_MS[Math.min(attempts - 1, RETRY_DELAYS_MS.length - 1)]).toISOString(), last_error: String(error?.message || error).slice(0, MAX_ERROR) } } };
      });
      return { status: 'failed', date: local.date };
    }
    if (preview) return { status: 'due', date: local.date, job: (await readState()).jobs[key] };
    if (typeof deliver !== 'function') throw new Error('A delivery function is required for a scheduled send.');
    return (await deliverJob(key, deliver)) || { status: (await readState()).jobs[key]?.status || 'not_due', date: local.date };
  }

  async function activity(date) {
    const learner = await profile();
    const timezone = timezoneValue(learner.timezone);
    const summaries = (await programs.list({ includeArchived: false })).filter(item => item.status === 'active');
    const result = [];
    for (const summary of summaries) result.push(await activityFor(await programs.read(summary.id), date, timezone));
    return result;
  }

  async function recordClosure(date, programId, notePath) {
    if (!DATE.test(date)) throw new Error('date must use YYYY-MM-DD.');
    await updateJson(files.automationFile, defaultState(), current => ({
      ...current,
      closures: { ...current.closures, [date]: { ...(current.closures[date] || {}), [programId]: { path: notePath, closed_at: now().toISOString() } } }
    }));
  }

  return { configure, beginLessonSetup, configureLesson, setDeliveryTarget, setDeliveryChat, claimChannelUpdate, finishChannelUpdate, setChannelCursor, claimTelegramUpdate, finishTelegramUpdate, status: readState, agendaFor, eveningFor, tick, activity, recordClosure, localDate: async () => localParts(now(), timezoneValue((await profile()).timezone)).date };
}
