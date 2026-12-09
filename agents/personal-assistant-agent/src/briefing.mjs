import { createHash, randomUUID } from 'node:crypto';
import { CalendarError, eventLine, eventTime } from './calendar.mjs';
import { calendarParentKey } from './calendar-scheduling.mjs';
import { calendarLabel, resolveCalendar } from './calendar-selection.mjs';
import { checklistFocus, checklistProgress, parentLists } from './checklist-data.mjs';
import { formatCoordinationSchedule, readCoordinationSchedule } from './coordination.mjs';
import { emailBriefingCounts } from './email-assistant.mjs';
import { listLocalEvents } from './local-calendar.mjs';
import { activityRecords, localBriefing, overdue, resolveRecord } from './records.mjs';
import { addHistory } from './storage.mjs';
import { dateKey, displayTime, shiftDay, windowFor } from './time.mjs';
import { travelMilestones, travelTrips } from './travel.mjs';

export const briefingKinds = ['morning', 'evening', 'weekly'];
export const briefingWeekdays = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
// Keep pre-existing morning claims valid across settings changes.
export const briefingOccurrenceKey = (kind, date) => 'briefing:' + (kind === 'morning' ? '' : kind + ':') + date;
const titles = { morning: 'Daily briefing', evening: 'Evening briefing', weekly: 'Weekly briefing', monthly: 'Monthly priorities' };
export const validBriefingTime = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
const capitalize = text => text[0].toUpperCase() + text.slice(1);
const byDue = (a, b) => (a.due ?? '9999').localeCompare(b.due ?? '9999');
const dueDay = record => record.due?.slice(0, 10);

export function briefingSchedules(settings) {
  if (settings.briefingSchedules) return settings.briefingSchedules;
  return validBriefingTime.test(settings.briefingTime)
    ? { morning: { time: settings.briefingTime, weekday: null, revision: null } } : {};
}

export function scheduleLabel(schedule) {
  return (schedule.weekday ? capitalize(schedule.weekday) + ' at ' : '') + schedule.time + ' Bangkok time';
}

export function showBriefingSchedules(settings) {
  const schedules = briefingSchedules(settings);
  return briefingKinds.map(kind => {
    const schedule = schedules[kind];
    return capitalize(kind) + ' briefing · ' + (schedule ? scheduleLabel(schedule) : 'off')
      + (schedule?.status && schedule.status !== 'active' ? ' · ' + schedule.status : '');
  }).join('\n')
    + '\nScheduled notification destination · ' + (settings.destination ? capitalize(settings.destination.channel) : 'off');
}

export function editBriefingSchedules(settings) {
  const schedules = settings.briefingSchedules = briefingSchedules(settings);
  delete settings.briefingTime;
  return schedules;
}

export function setBriefingSchedule(state, { kind, time, weekday }, now) {
  if (kind === 'weekly') throw new Error('Review and approve the weekly briefing workflow first.');
  if (time !== null && !validBriefingTime.test(time)) throw new Error('Choose a valid briefing time in Bangkok (HH:mm).');
  if (weekday !== null) throw new Error('Choose a weekday when setting a weekly briefing.');
  const settings = state.settings;
  const schedules = editBriefingSchedules(settings);
  const current = schedules[kind];
  if (time === null ? current : current?.time !== time || current?.weekday !== weekday) {
    if (time === null) delete schedules[kind];
    else schedules[kind] = { time, weekday, revision: randomUUID() };
    addHistory(state, now, 'briefing.schedule', kind);
  }
  if (time === null) return capitalize(kind) + ' briefing turned off.';
  return capitalize(kind) + ' briefing scheduled for ' + scheduleLabel(schedules[kind]) + '.'
    + (settings.destination ? '' : ' Select a private delivery conversation to receive it.');
}

function compact(text) {
  const clean = text.replace(/[\p{Cc}\p{Cf}\s]+/gu, ' ').trim();
  return clean.length > 84 ? clean.slice(0, 83).replace(/[\uD800-\uDBFF]$/u, '') + '…' : clean;
}

const taskRow = task => '- ' + compact(task.title) + (task.due ? ' · due ' + task.due.replace('T', ' ') : '')
  + ' · ' + task.priority + ' [' + task.id + ']';
const obligationRow = record => '- ' + compact(record.title) + ' · due ' + record.due + ' [' + record.id + ']';
const reminderRow = record => '- ' + compact(record.title) + ' · ' + displayTime(record.nextAt) + ' [' + record.id + ']';

function section(title, rows, limit, format) {
  if (!rows.length) return null;
  return [title, ...rows.slice(0, limit).map(format), rows.length > limit && 'Showing ' + limit + ' of ' + rows.length + '.']
    .filter(Boolean).join('\n');
}

function completedToday(state, today, now) {
  const tasks = new Map(state.tasks.map(task => [task.id, task]));
  const rows = state.tasks.filter(task => task.status === 'completed' && task.updatedAt <= now && dateKey(task.updatedAt) === today)
    .map(task => ({ task, at: task.updatedAt }));
  for (const entry of state.history) {
    if (entry.action !== 'task.complete' || entry.at > now || dateKey(entry.at) !== today) continue;
    const task = tasks.get(entry.id);
    if (task?.repeat && !['completed', 'removed'].includes(task.status)) rows.push({ task, at: entry.at, occurrence: true });
  }
  return rows.sort((a, b) => b.at.localeCompare(a.at));
}

function eveningSections(state, now, today, tomorrow) {
  const pending = state.tasks.filter(task => task.status === 'pending')
    .sort((a, b) => Number(Boolean(overdue(b, now))) - Number(Boolean(overdue(a, now)))
      || Number(b.priority === 'high') - Number(a.priority === 'high') || byDue(a, b));
  const obligations = (state.obligations ?? []).filter(record => record.status === 'active' && record.due === tomorrow);
  const obligationIds = new Set(obligations.map(record => record.id));
  const completed = completedToday(state, today, now);
  const reminders = state.reminders.filter(record => record.status === 'pending' && dateKey(record.nextAt) === tomorrow
      && (!record.adminLink || record.adminLink.cutoff > record.nextAt))
    .sort((a, b) => a.nextAt.localeCompare(b.nextAt));
  const preparesTomorrow = task => dueDay(task) === tomorrow || obligationIds.has(task.preparation?.obligation);
  return {
    sections: [
      section('Pending work', pending.filter(task => !preparesTomorrow(task)), 4,
        task => taskRow(task) + (overdue(task, now) ? ' · overdue' : '')),
      section('Completed today', completed, 4, ({ task, at, occurrence }) =>
        '- ' + compact(task.title) + ' · ' + displayTime(at).slice(11) + (occurrence ? ' · recurring occurrence' : '') + ' [' + task.id + ']'),
      section('Preparation tasks for tomorrow', pending.filter(preparesTomorrow).sort(byDue), 3, taskRow),
      section('Administrative deadlines tomorrow', obligations, 2, obligationRow),
      section('Reminders tomorrow', reminders, 3, reminderRow)
    ].filter(Boolean),
    notices: [!pending.length && 'No pending work.', !completed.length && 'No tasks completed today.'].filter(Boolean)
  };
}

function periodEnd(today, kind) {
  if (kind !== 'monthly') return shiftDay(today, 7);
  const date = new Date(today.slice(0, 7) + '-01T00:00:00Z');
  date.setUTCMonth(date.getUTCMonth() + 1);
  return date.toISOString().slice(0, 10);
}

function morningSections(state, now, today) {
  const obligations = (state.obligations ?? []).filter(record => record.status === 'active' && record.due < shiftDay(today, 7)).sort(byDue);
  const highlighted = new Set(obligations.slice(0, 3).map(record => record.id));
  const reminders = state.reminders.filter(record => !highlighted.has(record.adminLink?.obligation));
  return [...localBriefing({ ...state, reminders }, now),
    section('Administrative deadlines and renewals', obligations, 3, obligationRow)].filter(Boolean);
}

function planningSections(state, now, today, end) {
  const tasks = state.tasks.filter(task => task.status === 'pending').sort(byDue);
  const obligations = (state.obligations ?? []).filter(record => record.status === 'active').sort(byDue);
  return [
    section('Upcoming task deadlines', tasks.filter(task => task.due && dueDay(task) < end && !overdue(task, now)), 5, taskRow),
    section('Upcoming renewals and administrative deadlines', obligations.filter(record => record.due >= today && record.due < end), 5, obligationRow),
    section('Overdue tasks', tasks.filter(task => overdue(task, now)), 5, taskRow),
    section('Overdue renewals and administrative deadlines', obligations.filter(record => record.due < today), 5, obligationRow),
    section('High-priority tasks without deadlines', tasks.filter(task => !task.due && task.priority === 'high'), 3, taskRow)
  ].filter(Boolean);
}

async function readCalendar(calendar, day, end = shiftDay(day, 1), matchParents = false) {
  try {
    calendar = await resolveCalendar(calendar);
    const connection = matchParents ? await calendar.connection() : undefined;
    const events = await calendar.list(windowFor(day, end), connection ? { connection } : undefined);
    return { name: calendarLabel(calendar), revision: calendar?.revision ?? null, events, connection };
  } catch (error) {
    const name = calendarLabel(calendar);
    return { name, revision: calendar?.revision ?? null, status: error instanceof CalendarError ? error.message : name + ' could not be read.',
      retryable: !error?.disconnected };
  }
}

export async function readBriefingSources(state, calendar, gmail, now, kind) {
  const today = dateKey(now);
  if (kind === 'weekly' || kind === 'monthly') return { schedule: await readCalendar(calendar, today, periodEnd(today, kind)) };
  const [schedule, mail] = await Promise.all([
    readCalendar(calendar, kind === 'morning' ? today : shiftDay(today, 1)),
    kind === 'evening' ? emailBriefingCounts(state, gmail, now) : null
  ]);
  return { schedule, mail };
}

export function renderBriefing(state, now, kind, { schedule, mail }) {
  const today = dateKey(now);
  const tomorrow = shiftDay(today, 1);
  const end = periodEnd(today, kind);
  const morning = kind === 'morning';
  const period = kind === 'weekly' || kind === 'monthly';
  const { sections, notices = [] } = morning ? { sections: morningSections(state, now, today) }
    : kind === 'evening' ? eveningSections(state, now, today, tomorrow) : { sections: planningSections(state, now, today, end) };
  const events = (schedule?.events ?? []).filter(event => !period || eventTime(event.end, event.allDay) > Date.parse(now));
  const calendarName = schedule?.name ?? 'Google Calendar';
  const limit = morning || period ? 6 : 4;
  const calendarLimited = events.length > limit;
  if (schedule) {
    if (events.length) {
      sections.unshift((morning ? calendarName : period ? 'Upcoming ' + calendarName + ' events' : calendarName + ' tomorrow') + '\n' + events.slice(0, limit)
        .map(event => eventLine(morning ? event : { ...event, title: compact(event.title) })).join('\n'));
    }
    if (calendarLimited) notices.push(calendarName + ' coverage is partial. Showing ' + limit + ' of ' + events.length + ' events.');
    if (!events.length) notices.push(schedule.status ?? calendarName + ' has no events ' + (morning ? 'today.' : period ? 'in this period.' : 'tomorrow.'));
  }
  if (mail) {
    const labels = [
      ['important inbox thread', 'important inbox threads'],
      ['inbox thread with no later sent reply', 'inbox threads with no later sent reply'],
      ['expected reply due for follow-up', 'expected replies due for follow-up']
    ];
    const counts = mail.counts.flatMap((count, index) => count === undefined ? [] : [count + ' ' + labels[index][count === 1 ? 0 : 1]]);
    if (mail.counts.some(count => count > 0)) sections.push('Gmail · ' + counts.join(' · '));
    else if (counts.length) notices.push('Gmail has no matching items verified in the bounded check.');
    if (mail.unavailable || !counts.length) notices.push(mail.unavailable ?? 'Gmail could not be read.');
    else if (mail.partial) {
      notices.push('Gmail coverage is partial. Counts cover only verified items from the bounded check.');
      if (mail.counts[0] === undefined) notices.push('The Gmail important inbox view is unavailable.');
      if (mail.counts[1] === undefined) notices.push('The Gmail unanswered inbox view is unavailable.');
    }
  }
  const fingerprint = sections.length ? createHash('sha256').update(sections.join('\n\n')).digest('hex') : null;
  const heading = titles[kind] + ' · ' + today + (period ? ' to ' + shiftDay(end, -1) : '') + ' (Bangkok)';
  const empty = { morning: 'No priorities, deadlines or reminders to report.', evening: 'No work or preparation items found.',
    weekly: 'No upcoming events, deadlines, renewals or overdue work found.',
    monthly: 'No upcoming events, deadlines, renewals or overdue work found.' };
  const body = sections.length ? sections : [empty[kind]];
  return {
    fingerprint, retryable: schedule?.retryable || mail?.retryable,
    content: (morning && !calendarLimited ? [heading, ...body, ...notices] : [heading, ...notices, ...body]).join('\n\n')
  };
}

export async function makeBriefing(state, calendar, gmail, now, kind) {
  return renderBriefing(state, now, kind, await readBriefingSources(state, calendar, gmail, now, kind));
}

export function isDailyPlanRequest(request) {
  return /^(?:please\s+)?(?:(?:show|give)\s+(?:me\s+)?|what(?:\s+is|['’]s)\s+)?(?:my\s+)?(?:(?:consolidated\s+)?daily\s+plan(?:\s+for\s+today)?|today['’]s\s+plan|plan\s+for\s+today)[.?!]?$/i.test(request);
}

function planSection(title, rows, limit, format, empty) {
  if (!rows.length) return title + ' · ' + empty;
  const coverage = rows.length > limit ? 'Partial coverage. Showing ' + limit + ' of ' + rows.length + '.'
    : rows.length + (rows.length === 1 ? ' item.' : ' items.');
  return [title + ' · ' + coverage, ...rows.slice(0, limit).map(format)].join('\n');
}

function planTravel(state, today, dayLabel) {
  return travelTrips(state).filter(trip => trip.status === 'active').flatMap(trip => {
    const items = trip.items.flatMap(item => travelMilestones(trip, item)
      .filter(milestone => item.kind || milestone.milestone !== 'end' || !milestone.when.endsWith('T00:00'))
      .map(milestone => ({ ...milestone, status: item.status })))
      .filter(item => (item.at ? dateKey(item.at) : item.when.slice(0, 10)) === today).sort((a, b) => a.when.localeCompare(b.when));
    if (items.length) return items.map(item => '- ' + compact(trip.title) + ' · ' + travelRow(item) + ' · ' + item.status);
    if (trip.start <= today && today <= trip.end) return ['- ' + compact(trip.title) + ' · Trip spans ' + dayLabel + ' [' + trip.id + ']'];
    return [];
  });
}

const travelRow = item => [compact(item.title), item.when.replace('T', ' '), item.period,
  item.timezone !== 'Asia/Bangkok' && item.timezone].filter(Boolean).join(' · ');

export async function makeAgenda({ state, calendar, action, at, scope }) {
  const start = action.start ?? dateKey(at);
  const explicit = action.parent && action.parent.toLowerCase() !== 'standalone';
  const focus = checklistFocus(state, scope, at)?.parent;
  let parent = explicit ? resolveRecord(activityRecords(state), action.parent, { field: 'parent', question: 'Which activity?' })
    : !action.parent && (action.mode === 'pending' || action.before) ? activityRecords(state).find(record => record.id === focus) : null;
  if (!explicit && action.before && parent) parent = travelTrips(state).find(trip => trip.items.some(item => item.id === parent.id)) ?? parent;
  const trips = travelTrips(state).filter(trip => trip.status === 'active'
    && (!parent || parent.id === trip.id || trip.items.some(item => item.id === parent.id)));
  const activities = trips.flatMap(trip => trip.items.filter(item => !parent || parent.id === trip.id || parent.id === item.id)
    .flatMap(item => travelMilestones(trip, item).map(milestone => ({ ...milestone, kind: item.kind, trip }))));
  const dayOf = row => row.at ? dateKey(row.at) : row.when.slice(0, 10);
  let cutoff = null;
  if (action.before) {
    const candidates = activities.filter(row => row.milestone === 'start' && dayOf(row) >= start)
      .sort((left, right) => (left.at ?? left.when).localeCompare(right.at ?? right.when));
    const genericFlight = /^(?:my |the |next )*flight$/iu.test(action.before);
    const targets = candidates.filter(row => genericFlight ? row.kind === 'flight'
      : row.title.toLowerCase().includes(action.before.toLowerCase()));
    cutoff = targets[0] ?? null;
    if (!cutoff) return 'Which upcoming commitment should I use as the cutoff?';
  }
  const end = cutoff ? shiftDay(dayOf(cutoff), 1) : action.end ?? shiftDay(start, action.mode === 'pending' ? 32 : 1);
  const calendarEnd = cutoff && end > shiftDay(start, 32) ? shiftDay(start, 32) : end;
  const window = windowFor(start, calendarEnd);
  const related = new Set(parent ? [parent.id] : []);
  const trip = trips.find(candidate => candidate.id === parent?.id);
  if (trip) for (const record of [...trip.items.map(item => item.id), ...trip.links]) related.add(record);
  if (parent) {
    // Walk the existing parent links so project and trip views include subtasks and their lists.
    const children = new Map();
    for (const task of state.tasks.filter(task => task.status !== 'removed')) {
      const owner = task.parent ?? task.preparation?.trip ?? task.preparation?.obligation;
      if (owner) children.set(owner, [...(children.get(owner) ?? []), task.id]);
    }
    for (const parentId of related) for (const child of children.get(parentId) ?? []) related.add(child);
  }
  const belongs = record => !parent || related.has(record.id) || related.has(record.parent)
    || related.has(record.task) || record.preparation?.trip === parent.id || record.travelLink?.trip === parent.id || trip?.links.includes(record.id);
  const linkedCalendar = Boolean(parent && Object.values(state.calendarParents ?? {}).some(link => related.has(link.parent)));
  const external = calendar && state.settings.calendarProvider !== 'none' && (!parent || linkedCalendar)
    ? await readCalendar(calendar, start, calendarEnd, linkedCalendar) : null;
  const local = listLocalEvents(state, window).filter(belongs);
  const events = [...local, ...(external?.events ?? []).filter(event => !parent || related.has(state.calendarParents?.[
    calendarParentKey(external.connection, event.id)]?.parent) || (event.seriesId && related.has(state.calendarParents?.[
    calendarParentKey(external.connection, event.seriesId)]?.parent)))].sort((left, right) => eventTime(left.start, left.allDay) - eventTime(right.start, right.allDay));
  const rows = activities.filter(item => dayOf(item) >= start && dayOf(item) < end
    && (!cutoff || item.id === cutoff.id || !item.at || !cutoff.at || item.at < cutoff.at));
  const taskRows = state.tasks.filter(record => record.id !== parent?.id && record.status === 'pending' && belongs(record)
    && (record.due ? (action.mode === 'pending' && !cutoff || dueDay(record) < end) && (!cutoff?.at || record.due.length === 10 || new Date(record.due + ':00+07:00').toISOString() <= cutoff.at)
      : parent || action.mode === 'pending' || record.priority === 'high')).sort(byDue);
  const obligations = (state.obligations ?? []).filter(record => record.status === 'active' && record.due < end && belongs(record));
  const linkedTasks = new Set(taskRows.map(record => record.id));
  const linkedEvents = new Set(events.map(record => record.id));
  const linkedItems = new Set(rows.map(row => row.itemId));
  const alerts = state.reminders.filter(record => ['pending', 'waiting'].includes(record.status) && belongs(record)
    && (record.status === 'waiting' ? action.mode === 'pending' : dateKey(record.nextAt) < end && (!cutoff?.at || record.nextAt <= cutoff.at))
    && !linkedTasks.has(record.task)
    && !linkedEvents.has(record.localEventLink?.event) && !linkedEvents.has(record.eventLink?.id) && !linkedItems.has(record.travelLink?.item));
  const lists = action.mode === 'pending' || Boolean(parent) || cutoff ? (parent ? [...related].flatMap(id => parentLists(state, id))
    : trips.flatMap(trip => parentLists(state, trip.id))) : [];
  const due = record => record.due ? ' · due ' + record.due.replace('T', ' ') + (record.duePeriod ? ' ' + record.duePeriod : '') : '';
  const heading = cutoff ? 'Before ' + cutoff.title + ' · ' + cutoff.when.replace('T', ' ') : parent ? parent.title + ' · pending'
    : (action.mode === 'activities' ? 'Activities' : 'Plan') + ' · ' + (shiftDay(start, 1) === end ? start : start + ' to ' + shiftDay(end, -1));
  const blocks = [
    section('Calendar', events, 8, event => eventLine(event)),
    section('Travel and activities', action.mode === 'activities' ? rows.filter(row => row.kind === 'activity') : rows, 10,
      row => '• ' + row.trip.title + ' · ' + travelRow(row)),
    action.mode !== 'activities' && section('Tasks', taskRows, 8, task => '• ' + compact(task.title) + due(task)),
    action.mode !== 'activities' && section('Checklists', lists.filter(list => {
      const [done, total] = checklistProgress(state, list).split('/');
      return done !== total;
    }), 8, list => '• ' + list.title + ' · ' + checklistProgress(state, list) + ' completed'),
    action.mode !== 'activities' && section('Deadlines', obligations, 4, record => '• ' + compact(record.title) + due(record)),
    action.mode !== 'activities' && section('Reminders', alerts, 6, record => '• ' + compact(record.title) + ' · '
      + (record.status === 'waiting' ? record.waitingReason ?? 'Waiting for the task deadline' : displayTime(record.nextAt)))
  ].filter(Boolean);
  return [heading, ...(blocks.length ? blocks : ['Nothing recorded for this view.']),
    external && !external.events ? external.name + ' unavailable.' : '', calendarEnd !== end ? 'Calendar coverage through ' + shiftDay(calendarEnd, -1) + '.' : '']
    .filter(Boolean).join('\n\n');
}

export async function makeDailyPlan({ store, calendar, coordinationAdapter, local, at, now, date }) {
  const current = dateKey(at);
  const today = date ?? current;
  const dayLabel = today === current ? 'today' : today;
  if (!/^\d{4}-\d{2}-\d{2}$/u.test(today) || today < current || today > shiftDay(current, 6)) {
    return 'Choose a Bangkok date within the next seven days, including today.';
  }
  windowFor(today, shiftDay(today, 1));
  const schedule = await readCalendar(calendar, today);
  const state = await store.read();
  const personal = listLocalEvents(state, windowFor(today, shiftDay(today, 1)));
  const tasks = state.tasks.filter(task => task.status === 'pending'
    && (task.due ? dueDay(task) <= today : task.priority === 'high'))
    .sort((a, b) => Number(Boolean(overdue(b, at))) - Number(Boolean(overdue(a, at)))
      || Number(b.priority === 'high') - Number(a.priority === 'high') || byDue(a, b));
  const reminders = state.reminders.filter(record => record.status === 'pending' && dateKey(record.nextAt) <= today
      && (!record.adminLink || record.adminLink.cutoff > at))
    .sort((a, b) => a.nextAt.localeCompare(b.nextAt));
  const obligations = (state.obligations ?? []).filter(record => record.status === 'active' && record.due <= today).sort(byDue);
  const heading = schedule.name === 'Calendar' ? 'Calendar' : 'Primary ' + schedule.name;
  const calendarSection = schedule.events
    ? planSection(heading, schedule.events, 6, event => eventLine({ ...event, title: compact(event.title) }), 'No events found for ' + dayLabel + '.')
    : heading + ' · Unavailable. ' + schedule.status;
  // Read the scoped source after Calendar so a slow Calendar request can't retain a now-revoked result.
  const interview = local
    ? formatCoordinationSchedule(await readCoordinationSchedule({ store, adapter: coordinationAdapter, now, date: today }))
      + '\nAsk “Check Interview Preparation conflicts' + (date ? ' on ' + today : '') + '” to compare approved time blocks with Calendar.'
    : 'Interview Preparation schedule · Check coverage in local chat.';

  return [
    'Daily plan · ' + today + ' (Bangkok)',
    calendarSection,
    section('Personal calendar', personal, 6, event => eventLine(event)),
    planSection('Local tasks', tasks, 6, task => taskRow(task) + (overdue(task, at) ? ' · overdue' : ''), 'No tasks due, overdue or undated with high priority.'),
    planSection('Local reminders', reminders, 4, reminderRow, 'No pending reminders through ' + dayLabel + '.'),
    planSection('Local administrative deadlines', obligations, 4, obligationRow, 'No active deadlines due or overdue.'),
    planSection('Local travel (owner-reported)', planTravel(state, today, dayLabel), 4, row => row, 'No active trips or dated itinerary items for ' + dayLabel + '.'),
    interview,
    date && 'Knowledge Agent progress · No authorized progress source is connected.',
    tasks.length ? 'Suggestion\nConsider prioritizing “' + compact(tasks[0].title) + '”.' : null
  ].filter(Boolean).join('\n\n');
}
