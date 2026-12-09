import { createHash, randomUUID } from 'node:crypto';
import { CalendarError, eventLine, eventTime, eventTiming, privateEvent } from './calendar.mjs';
import { calendarLabel, calendarRevision, calendarSelection, resolveCalendar, withCalendarWriteLock } from './calendar-selection.mjs';
import { RecordChoice } from './records.mjs';
import { addHistory } from './storage.mjs';
import { dateKey, displayTime, instant, localTime, recurrence, shiftDay, TIMEZONE, windowFor } from './time.mjs';

const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const minute = 60_000;
const day = 1440 * minute;
const iso = time => new Date(time).toISOString();
const gone = event => ['cancelled', 'missing'].includes(event.status);
const titleKey = title => title.normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase();
const dateFields = (from, to, allDay) => allDay
  ? { start: { date: dateKey(from) }, end: { date: dateKey(to) } }
  : { start: { dateTime: from, timeZone: TIMEZONE }, end: { dateTime: to, timeZone: TIMEZONE } };
const minuteTime = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
const etagValid = etag => typeof etag === 'string' && /^"[^"\s]{1,200}"$/.test(etag);

export const calendarGated = new Set([
  'calendar.create', 'calendar.create_series', 'calendar.update', 'calendar.cancel', 'calendar.retry', 'calendar.prepare_reminder'
]);
export const calendarReads = new Set(['calendar.list', 'calendar.check', 'calendar.slots']);
export const scheduleLines = events => events.slice(0, 12).map(event => eventLine(event, true)).join('\n')
  + (events.length > 12 ? '\nShowing 12 of ' + events.length + ' events.' : '');
const conflictText = (calendar, events) => calendarLabel(calendar) + ' conflicts\n' + scheduleLines(events);

function cleanTitle(value) {
  const title = value.trim().replace(/\s+/g, ' ');
  if (!title || /[\p{Cc}\p{Cf}]/u.test(title)) throw new CalendarError('Please provide an event title.');
  return title;
}

export function ruleFor(repeat, count) {
  const { interval, unit } = recurrence(repeat) ?? {};
  if (!interval || !Number.isInteger(count) || count < 2 || count > 52) {
    throw new CalendarError('Choose a day, week or month interval and 2 to 52 occurrences.');
  }
  return ['RRULE:FREQ=' + { day: 'DAILY', week: 'WEEKLY', month: 'MONTHLY' }[unit] + ';INTERVAL=' + interval + ';COUNT=' + count];
}

export function occurrences(fields, rules) {
  const start = fields.start.date ?? fields.start.dateTime;
  const end = fields.end.date ?? fields.end.dateTime;
  const allDay = Boolean(fields.start.date);
  const first = eventTime(start, allDay);
  const duration = eventTime(end, allDay) - first;
  if (!rules) return [{ from: iso(first), to: iso(first + duration) }];
  const normalized = seriesShape(rules);
  const match = normalized.length === 1 && /^COUNT=([1-9]\d?);FREQ=(DAILY|WEEKLY|MONTHLY)(?:;INTERVAL=([1-9]\d?))?$/.exec(normalized[0]);
  if (!match || Number(match[1]) > 52) {
    throw new CalendarError('Scheduling changes require a simple series with up to 52 occurrences. Review this series in Google Calendar.');
  }
  const [, count, unit, step = '1'] = match;
  const result = [];
  const [year, month, date] = dateKey(first).split('-').map(Number);
  const millisIntoDay = first - Date.parse(instant(dateKey(first), true));
  for (let index = 0; result.length < Number(count); index++) {
    let time;
    if (unit === 'MONTHLY') {
      const candidate = new Date(Date.UTC(year, month - 1 + index * Number(step), date));
      if (candidate.getUTCDate() !== date) continue;
      time = Date.parse(instant(candidate.toISOString().slice(0, 10), true)) + millisIntoDay;
    } else {
      time = first + index * Number(step) * day * (unit === 'WEEKLY' ? 7 : 1);
    }
    if (time + duration - first > 366 * day || result.at(-1)?.to > iso(time)) {
      throw new CalendarError('The series must fit within one year with no overlapping occurrences.');
    }
    result.push({ from: iso(time), to: iso(time + duration) });
  }
  return result;
}

function seriesShape(rules) {
  return rules?.map(rule => rule.startsWith('RRULE:') ? rule.slice(6).split(';').filter(part => part !== 'INTERVAL=1')
    .sort().join(';') : rule).sort() ?? [];
}

function timing(start, end, at, allDay) {
  if (!start || !end || start.length !== (allDay ? 10 : 16) || end.length !== start.length) {
    throw new CalendarError('Provide a start and end ' + (allDay ? 'date for the all-day event.' : 'time for the event.'));
  }
  const window = windowFor(start, end);
  if (window.from < at) throw new CalendarError('Choose a future start for the event.');
  return dateFields(window.from, window.to, allDay);
}

async function conflictsFor(calendar, times, connection, { ignoreId, ignoreSeries } = {}) {
  const busy = await calendar.list({ from: times[0].from, to: times.at(-1).to }, { busyOnly: true, connection });
  return busy.filter(event => event.id !== ignoreId && (!ignoreSeries || (event.id !== ignoreSeries && event.seriesId !== ignoreSeries))
    && times.some(({ from, to }) => eventTime(event.start, event.allDay) < Date.parse(to) && eventTime(event.end, event.allDay) > Date.parse(from)));
}

async function chooseEvent(calendar, action, connection, at) {
  const selector = action.id?.trim();
  const singleDay = action.op === 'calendar.update' && action.search_start?.length === 10
    && action.search_end === shiftDay(action.search_start, 1);
  if (!selector && !singleDay) throw new CalendarError('Which calendar event should I use? Give its name or date.');
  const direct = /^(event|series):(.*)$/.exec(selector ?? '');
  if (direct) {
    if (direct[1] === 'series' && action.scope !== 'series') throw new CalendarError('Use an occurrence reference for a single occurrence.');
    const id = calendar.referenceId ? await calendar.referenceId(direct[2], connection) : direct[2];
    return calendar.get(id, connection);
  }
  const today = dateKey(at);
  const window = windowFor(action.search_start ?? (action.search_end ? shiftDay(action.search_end.slice(0, 10), -1) : today),
    action.search_end ?? (action.search_start ? shiftDay(action.search_start.slice(0, 10), 1) : shiftDay(today, 30)));
  const events = await calendar.list(window, { connection });
  const named = selector ? events.filter(event => titleKey(event.title) === titleKey(selector)) : events;
  const candidates = [...new Set(named.map(event => action.scope === 'series' ? event.seriesId ?? event.id : event.id))];
  if (candidates.length === 0) throw new CalendarError('I couldn’t find that event in this date range. What day is it on?');
  if (candidates.length > 1) {
    const choices = [...new Map(named.map(event => {
      const id = action.scope === 'series' ? 'series:' + (event.seriesReference ?? event.reference ?? event.seriesId ?? event.id)
        : 'event:' + (event.reference ?? event.id);
      return [id, { ...event, id }];
    })).values()];
    throw new RecordChoice(choices, 'id', event => eventLine(event).slice(2), 'Which calendar event?');
  }
  return calendar.get(candidates[0], connection);
}

function editable(event) {
  if (gone(event) || !event.editable || !etagValid(event.etag)) {
    throw new CalendarError('Changes are available for verified, personally organized events with no guests on your primary calendar.');
  }
}

async function contextFor(calendar, event, scope, connection) {
  editable(event);
  if (scope === 'event' && (event.seriesId || event.recurrence?.length)) {
    throw new CalendarError('Choose whether to change one occurrence or the entire recurring series.');
  }
  if (scope === 'occurrence') {
    if (!event.seriesId || !event.originalStart) throw new CalendarError('Choose a specific recurring occurrence by date or reference.');
    const parent = await calendar.get(event.seriesId, connection);
    editable(parent);
    if (!parent.recurrence?.length) throw new CalendarError('Google Calendar did not verify the parent series.');
    return { revision: hash([event.etag, parent.id, parent.etag, event.originalStart]), exceptions: [] };
  }
  if (scope === 'series') {
    if (event.seriesId || !event.recurrence?.length) throw new CalendarError('Choose the recurring series.');
    const exceptions = await calendar.seriesExceptions(event, connection);
    if (exceptions.some(entry => entry.status !== 'cancelled' && (!privateEvent(entry) || !etagValid(entry.etag)))) {
      throw new CalendarError('This series has an occurrence with guests or permissions I could not verify. Review it in Google Calendar.');
    }
    return { revision: hash([event.etag, exceptions.map(entry => [entry.id, entry.etag, entry.status]).sort()]), exceptions };
  }
  return { revision: hash([event.etag]), exceptions: [] };
}

const summary = (label, event) => label + '\n' + eventLine(event, true);
const proposedTiming = fields => eventTiming({
  start: fields.start.date ?? fields.start.dateTime,
  end: fields.end.date ?? fields.end.dateTime, allDay: Boolean(fields.start.date)
});

const sameDates = (fields, event) => ['start', 'end'].every(field => {
  const value = fields[field];
  return event.allDay === Boolean(value.date)
    && eventTime(event[field], event.allDay) === eventTime(value.date ?? value.dateTime, event.allDay);
});

function slotTimes(action, busy, window, at) {
  const from = Math.max(Date.parse(window.from), Math.ceil(Date.parse(at) / minute) * minute);
  const to = Date.parse(window.to);
  const length = action.duration_minutes * minute;
  const results = [];
  const blocks = busy.map(event => [eventTime(event.start, event.allDay), eventTime(event.end, event.allDay)]);
  const defaultHours = !action.day_start && !action.day_end && action.start.length === 10 && action.end.length === 10;
  const earliest = action.day_start ?? (defaultHours ? '09:00' : '00:00');
  const latest = action.day_end ?? (defaultHours ? '18:00' : null);
  for (let date = dateKey(from); from < to && Date.parse(instant(date, true)) < to && results.length < 5; date = shiftDay(date, 1)) {
    const start = Math.max(from, Date.parse(instant(date + 'T' + earliest)));
    const end = Math.min(to, Date.parse(latest ? instant(date + 'T' + latest) : instant(shiftDay(date, 1), true)));
    let cursor = start;
    for (const [left, right] of [...blocks, [end, end]]) {
      if (cursor >= end) break;
      if (Math.min(left, end) - cursor >= length) results.push({ from: iso(cursor), to: iso(Math.min(left, end)), suggested: iso(cursor + length) });
      if (results.length >= 5 || left >= end) break;
      cursor = Math.max(cursor, right);
    }
  }
  return results;
}

export async function readCalendar(calendar, action, at, personal = []) {
  calendar = await resolveCalendar(calendar);
  const window = windowFor(action.start, action.end);
  const checking = action.op === 'calendar.check';
  const slots = action.op === 'calendar.slots';
  if (slots && ([action.day_start, action.day_end].some(value => value !== null && !minuteTime.test(value))
    || (action.day_start && action.day_end && action.day_start >= action.day_end))) {
    throw new CalendarError('Give daily hours in order within the same Bangkok day.');
  }
  const events = await calendar.list(window, { busyOnly: checking || slots });
  const name = calendarLabel(calendar);
  const coverage = [events.length ? name + '\n' + scheduleLines(events) : 'No ' + name + ' events in that window.',
    personal.length ? 'Personal calendar\n' + personal.slice(0, 12).map(event => eventLine(event)).join('\n') : ''].filter(Boolean).join('\n\n');
  if (checking) return personal.length ? 'Calendar conflicts\n' + coverage
    : events.length ? conflictText(calendar, events) : 'No conflicts on your primary ' + name + ' in that window.';
  if (!slots) return coverage;
  const busy = [...events, ...personal].sort((a, b) => eventTime(a.start, a.allDay) - eventTime(b.start, b.allDay));
  const times = slotTimes(action, busy, window, at);
  return times.length ? 'Available windows and suggested times on your primary ' + name + (personal.length ? ' and personal calendar' : '') + ' (Bangkok)\n'
    + times.map(time => '- ' + displayTime(time.from) + ' to ' + displayTime(time.to)
      + ' · suggested ' + displayTime(time.from) + ' to ' + displayTime(time.suggested)).join('\n')
    : 'No available windows of ' + action.duration_minutes + ' minutes in that search.';
}

export function prepareLink(event, connection, leadMinutes) {
  if (gone(event) || event.recurrence?.length) throw new CalendarError('Choose an active event or one specific recurring occurrence.');
  const startsAt = iso(eventTime(event.start, event.allDay));
  return { id: event.id, connection, leadMinutes, startsAt, title: event.title };
}

export const prepDue = link => iso(Date.parse(link.startsAt) - link.leadMinutes * minute);
export const prepTitle = link => 'Prepare for ' + link.title;

export function refreshPreparationLink(state, record, link, at) {
  if (!link || link.startsAt <= at) {
    record.status = 'cancelled';
    record.updatedAt = at;
    addHistory(state, at, link ? 'reminder.expired-on-event-start' : 'reminder.cancel-on-event-close', record.id);
    return;
  }
  if (JSON.stringify(record.eventLink) === JSON.stringify(link)) return;
  const timeChanged = link.startsAt !== record.eventLink.startsAt;
  Object.assign(record, { title: prepTitle(link), eventLink: link });
  if (timeChanged) {
    record.nextAt = record.anchor = prepDue(link);
    record.status = 'pending';
    record.updatedAt = at;
  } else {
    // Keep a retry for the same occurrence when only its displayed title changes.
    for (const job of Object.values(state.deliveries)) {
      if (job.subject === record.id && job.status === 'retry') job.eventLink = link;
    }
  }
}

export async function prepareCalendar(calendar, action, at) {
  calendar = await resolveCalendar(calendar);
  const connection = await calendar.connection();
  const provider = calendar.provider ?? 'google';
  const revisionAtPreview = calendar.revision ?? null;
  const name = calendarLabel(calendar);
  if (calendar.canUpdate === false && ['calendar.update', 'calendar.cancel'].includes(action.op)) {
    throw new CalendarError('Move or cancel this event in Outlook. Assistant updates and cancellations require verified stale-write protection.');
  }
  if (action.op === 'calendar.create' || action.op === 'calendar.create_series') {
    const body = { summary: cleanTitle(action.title), ...timing(action.start, action.end, at, false) };
    if (action.location) body.location = cleanTitle(action.location);
    if (action.op === 'calendar.create_series') body.recurrence = ruleFor(action.repeat, action.count);
    if (provider === 'outlook' && body.recurrence?.[0].includes('FREQ=MONTHLY') && Number(action.start.slice(8, 10)) > 28) {
      throw new CalendarError('Choose the 28th or an earlier day of the month for a new repeating Outlook event.');
    }
    const times = occurrences(body, body.recurrence);
    const conflicts = await conflictsFor(calendar, times, connection);
    if (conflicts.length) return { reply: conflictText(calendar, conflicts) };
    const description = 'Create ' + body.summary + ' · ' + proposedTiming(body) + ' (Bangkok, no guests)' + (body.location ? ' · ' + body.location : '')
      + (body.recurrence ? ', every ' + action.repeat + ' for ' + action.count + ' occurrences through ' + displayTime(times.at(-1).from) : '');
    const key = [body.summary.toLowerCase(), times[0].from, times[0].to, ...(body.location ? [body.location] : [])];
    if (body.recurrence) key.push(body.recurrence);
    const preview = provider === 'outlook' ? description + ' on ' + name + '.' : description;
    return { write: { op: action.op, id: hash(key).slice(0, 32), body, connection, provider, times, description: preview },
      calendarRevision: revisionAtPreview, description: preview };
  }
  let event = await chooseEvent(calendar, action, connection, at);
  if (gone(event)) throw new CalendarError(name + ' no longer shows that event.');
  if (action.scope === 'series' && event.seriesId) event = await calendar.get(event.seriesId, connection);
  if (action.op === 'calendar.prepare_reminder') {
    const link = prepareLink(event, connection, action.lead_minutes);
    if (prepDue(link) <= at) throw new CalendarError('That preparation reminder time has passed. Choose a shorter lead time or a later event.');
    return { link, calendarRevision: revisionAtPreview, description: 'Schedule a reminder to ' + prepTitle(link).replace(/^Prepare/, 'prepare')
      + ' at ' + displayTime(prepDue(link)) + ' (Bangkok), linked to [event:' + (event.reference ?? link.id) + '].' };
  }
  const { revision, exceptions } = await contextFor(calendar, event, action.scope, connection);
  const target = eventLine(event, true).slice(2);
  const scope = { event: 'event', occurrence: 'one occurrence', series: 'entire series (past and future)' }[action.scope];
  if (action.op === 'calendar.cancel') {
    const description = 'Cancel ' + scope + ' · ' + target;
    return { write: { op: action.op, id: event.id, scope: action.scope, connection, provider, revision, description },
      calendarRevision: revisionAtPreview, description };
  }

  const body = {};
  if (action.title !== null && cleanTitle(action.title) !== event.title) body.summary = cleanTitle(action.title);
  if (action.location != null && action.location.trim() !== (event.location ?? '')) body.location = action.location.trim() ? cleanTitle(action.location) : '';
  if (action.start !== null || action.end !== null) {
    let dates;
    if (action.start?.length === 10 && action.end === null) {
      const original = eventTime(event.start, event.allDay);
      const duration = eventTime(event.end, event.allDay) - original;
      const from = Date.parse(instant(action.start, true)) + original - Date.parse(instant(dateKey(original), true));
      if (iso(from) < at || duration > 32 * day) throw new CalendarError('Choose a future date and an event duration of up to 32 days.');
      dates = dateFields(iso(from), iso(from + duration), event.allDay);
    } else {
      dates = timing(action.start, action.end, at, event.allDay);
    }
    if (!sameDates(dates, event)) Object.assign(body, dates);
  }
  if (action.repeat !== null || action.count !== null) {
    if (action.scope !== 'series') throw new CalendarError('A repeat change requires the entire series.');
    const rules = ruleFor(action.repeat, action.count);
    if (JSON.stringify(seriesShape(rules)) !== JSON.stringify(seriesShape(event.recurrence))) body.recurrence = rules;
  }
  if (!Object.keys(body).length) return { reply: 'The Google Calendar event already has those details.' };
  let times = null;
  if (body.start || body.recurrence) {
    if (action.scope === 'series' && ((!event.allDay && event.timeZone !== TIMEZONE) || exceptions.length
      || eventTime(event.start, event.allDay) < Date.parse(at))) {
      throw new CalendarError('Series timing changes require a future Bangkok series with no exceptions. You can move one occurrence or review the series in Google Calendar.');
    }
    const dates = body.start ? body : dateFields(event.start, event.end, event.allDay);
    if (body.recurrence) occurrences(dateFields(event.start, event.end, event.allDay), event.recurrence);
    times = occurrences(dates, body.recurrence ?? event.recurrence);
    const conflicts = await conflictsFor(calendar, times, connection, { ignoreId: event.id, ignoreSeries: action.scope === 'series' ? event.id : null });
    if (conflicts.length) return { reply: conflictText(calendar, conflicts) };
  }
  const changes = [body.summary && 'title to ' + body.summary, body.start && 'time to ' + proposedTiming(body),
    Object.hasOwn(body, 'location') && (body.location ? 'location to ' + body.location : 'remove location'),
    body.recurrence && 'repeat every ' + action.repeat + ' for ' + action.count + ' occurrences'].filter(Boolean).join(', ');
  const description = 'Update ' + scope + ' · ' + target + ' · ' + changes
    + (body.start ? '. Pending preparation reminders linked to this event will follow the updated start.' : '');
  return { write: { op: action.op, id: event.id, scope: action.scope, body, connection, provider, revision, times, description },
    calendarRevision: revisionAtPreview, description };
}

function verifiedEvent(event, job) {
  const { id, op, body, key } = job;
  return (job.provider === 'outlook' ? event.transactionId === id && event.editable : event.id === id)
    && !gone(event) && (op !== 'calendar.update' || event.marker === key)
    && (!body.summary || body.summary === event.title) && (!body.start || sameDates(body, event))
    && (!Object.hasOwn(body, 'location') || body.location === (event.location ?? ''))
    && (!body.recurrence || JSON.stringify(seriesShape(body.recurrence)) === JSON.stringify(seriesShape(event.recurrence)));
}

export function queueCalendarWrites(state, items, origin, at) {
  state.calendarWrites ??= {};
  for (const [key, job] of Object.entries(state.calendarWrites)) {
    if (['completed', 'stopped'].includes(job.status) && Date.parse(job.updatedAt) < Date.parse(at) - 31 * day) delete state.calendarWrites[key];
  }
  for (const item of items) {
    if (!item.write) continue;
    const key = 'cal-' + randomUUID().replaceAll('-', '').slice(0, 20);
    state.calendarWrites[key] = { ...item.write, key, origin, status: 'open', attempted: false, updatedAt: at };
    item.retryKey = key;
  }
}

export function previewCalendarRetry(state, key, origin) {
  const job = Object.hasOwn(state.calendarWrites ?? {}, key) && state.calendarWrites[key];
  if (!job || job.origin !== origin || job.status !== 'open') throw new CalendarError('There is no matching retryable Calendar action in this conversation.');
  if ((job.provider ?? 'google') !== calendarSelection(state.settings)) {
    throw new CalendarError('Select the original calendar provider before reviewing this action.');
  }
  return { retryKey: key, calendarRevision: calendarRevision(state.settings), description: 'Verify or retry Calendar action ' + key + ' · ' + job.description };
}

async function writeOutcome(store, key, status, at, reply, event) {
  await store.change(state => {
    const job = state.calendarWrites[key];
    Object.assign(job, { status, updatedAt: at });
    addHistory(state, at, job.op, job.id, status);
    if (event && status === 'completed') {
      const expiresAt = iso(Date.parse(at) + 30 * minute);
      const turn = state.conversations[job.origin] ??= { refs: [], clarification: null, expiresAt };
      (turn.focus ??= {}).externalCalendar = { id: 'event:' + (event.reference ?? event.id), title: event.title,
        start: event.start, end: event.end, expiresAt };
      if (Object.hasOwn(job, 'parent')) {
        const parents = state.calendarParents ??= {};
        parents[calendarParentKey(job.connection, event.id)] = { parent: job.parent, connection: job.connection, id: event.id };
      }
    }
    if (event === undefined || job.scope === 'series') return;
    const retrying = new Set(Object.values(state.deliveries).filter(delivery => delivery.status === 'retry' && delivery.eventLink)
      .map(delivery => delivery.subject));
    for (const record of state.reminders) {
      const link = record.eventLink;
      if (link?.id !== job.id || link.connection !== job.connection
        || (record.status !== 'pending' && !(record.status === 'fired' && retrying.has(record.id)))) continue;
      refreshPreparationLink(state, record, event ? prepareLink(event, job.connection, link.leadMinutes) : null, at);
    }
  });
  return reply;
}

export const calendarParentKey = (connection, id) => hash([connection, id]);

export async function applyCalendarWrite({ calendar, store, key, origin, expiresAt, now, selectionRevision = null }) {
  return withCalendarWriteLock(store, async () => {
    const state = await store.read();
    const job = state.calendarWrites?.[key];
    if (!job || job.origin !== origin || job.status !== 'open') return 'That Calendar action has already been resolved in this conversation.';
    if (calendarRevision(state.settings) !== selectionRevision || (job.provider ?? 'google') !== calendarSelection(state.settings)) {
      return 'The selected calendar changed. Review the action with a fresh approval in the original connection.';
    }
    calendar = await resolveCalendar(calendar);
    const name = calendarLabel(calendar);
    const stop = reply => writeOutcome(store, key, 'stopped', now(), reply);
    const complete = (reply, event) => writeOutcome(store, key, 'completed', now(), reply, event);
    const retry = detail => detail + '\nReference ' + key + '. Ask to retry it from this conversation to verify or request a fresh approval.';
    const expired = () => now() >= expiresAt;
    const creation = ['calendar.create', 'calendar.create_series'].includes(job.op);
    const label = (creation ? 'Created on ' : 'Updated on ') + name;
    if (!creation && calendar.canUpdate === false) return stop('Outlook Calendar updates and cancellations are disabled. Review the event in Outlook.');
    const earlier = job.provider === 'outlook' && Object.values(state.calendarWrites).find(other => other.key !== key
      && other.provider === job.provider && other.connection === job.connection && other.id === job.id
      && other.status === 'open' && other.attempted);
    if (!job.attempted && earlier) return stop('A matching Outlook creation already needs review. Ask to verify ' + earlier.key + '.');
    try {
      let event;
      if (!creation || job.attempted) {
        event = creation && calendar.findCreated ? await calendar.findCreated(job.id, job.connection) : await calendar.get(job.id, job.connection);
        if (job.attempted && job.op === 'calendar.cancel' && event.status === 'cancelled') return complete('Google Calendar confirms cancellation · [event:' + job.id + ']', null);
        if (job.attempted && job.op !== 'calendar.cancel' && event.editable && verifiedEvent(event, job)) return complete(summary(label, event), event);
        if (job.attempted && job.provider === 'outlook') {
          return retry('Outlook Calendar could not verify the earlier creation. Review the calendar directly. The assistant will keep the submission claim.');
        }
        if (job.attempted && (creation ? event.status !== 'missing' : event.status === 'missing')) {
          return retry('Google Calendar could not verify the outcome. Review the event in Google Calendar before making a new request.');
        }
        if (!creation) {
          if (gone(event)) return stop('The event is no longer available. Ask again after reviewing Google Calendar.');
          const { revision } = await contextFor(calendar, event, job.scope, job.connection);
          if (revision !== job.revision) return stop('The event or series changed after preview. Review it and ask again.');
        }
      }
      if (expired()) return retry('The Calendar approval expired.');
      if (job.times) {
        if (job.times[0].from < now()) return stop('The proposed Calendar start time has passed.');
        const conflicts = await conflictsFor(calendar, job.times, job.connection, {
          ignoreId: creation ? null : job.id, ignoreSeries: job.scope === 'series' ? job.id : null
        });
        if (conflicts.length) return stop(conflictText(calendar, conflicts) + '\nThe calendar was checked again before the write.');
      }
      if (job.times && job.scope && job.scope !== 'event') {
        const { revision } = await contextFor(calendar, event, job.scope, job.connection);
        if (revision !== job.revision) return stop('The recurring series changed after preview. Review it and ask again.');
      }
      if (expired()) return retry('The Calendar approval expired.');
      await store.change(state => { state.calendarWrites[key].attempted = true; });
      if (expired()) return retry('The Calendar approval expired.');
      if (creation) event = await calendar.insert(job.id, job.body, job.connection);
      else if (job.op === 'calendar.update') {
        const marker = { extendedProperties: { private: { personalAssistantWrite: key } } };
        event = await calendar.patch(job.id, { ...job.body, ...marker }, event.etag, job.connection);
      } else {
        await calendar.cancel(job.id, event.etag, job.connection);
        return complete('Cancelled on Google Calendar · [event:' + job.id + ']', null);
      }
      if (verifiedEvent(event, job)) return complete(summary(label, event), event);
      return retry(name + ' returned details that did not verify the write.');
    } catch (error) {
      if (error.status === 412) return stop('Google Calendar rejected the write because the event changed. Review it and ask again.');
      return retry(error instanceof CalendarError ? error.message : 'The Calendar action could not be verified.');
    }
  });
}
