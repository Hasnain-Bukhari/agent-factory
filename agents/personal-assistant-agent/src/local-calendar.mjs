import { CalendarError, eventLine, eventTime } from './calendar.mjs';
import { occurrences, ruleFor, readCalendar } from './calendar-scheduling.mjs';
import { activityRecords, id, resolveRecord } from './records.mjs';
import { addHistory } from './storage.mjs';
import { dateKey, displayTime, instant, localTime, shiftDay, windowFor } from './time.mjs';
import { travelMilestones, travelTrips } from './travel.mjs';

const minute = 60_000;
const toISO = time => new Date(time).toISOString();
const open = (state, event) => (state.localEvents ?? []).find(record => record.id === event && record.status !== 'cancelled');
const starts = event => eventTime(event.start, event.allDay);
const ends = event => eventTime(event.end, event.allDay);
const intersects = (event, window) => starts(event) < Date.parse(window.to) && Date.parse(window.from) < ends(event);
const valueAt = (time, allDay) => allDay ? dateKey(time) : toISO(time);

function clean(value, label) {
  const text = value?.trim();
  if (text == null || /[\p{Cc}\p{Cf}]/u.test(text) || (!text && label === 'title')) throw new CalendarError('Provide a valid event ' + label + '.');
  return text;
}

function instances(event) {
  if (!event.recurrence) return [event];
  const pair = { start: event.allDay ? { date: event.start } : { dateTime: event.start },
    end: event.allDay ? { date: event.end } : { dateTime: event.end } };
  return occurrences(pair, event.recurrence).flatMap(({ from, to }, index) => {
    const time = Date.parse(from);
    const sequence = index + 1;
    const exception = event.exceptions?.[sequence];
    if (exception?.status === 'cancelled') return [];
    return [{ ...event, start: valueAt(time, event.allDay), end: valueAt(Date.parse(to), event.allDay), ...exception,
      id: event.id + '@' + sequence, seriesId: event.id, sequence, recurrence: null }];
  });
}

export function listLocalEvents(state, window) {
  return (state.localEvents ?? []).filter(event => event.status !== 'cancelled').flatMap(instances)
    .filter(event => intersects(event, window)).sort((left, right) => starts(left) - starts(right));
}

export function projectedTravelEvents(state) {
  if (!state.settings.showTravelOnCalendar) return [];
  return travelTrips(state).filter(trip => trip.status === 'active')
    .flatMap(trip => trip.items.flatMap(item => travelMilestones(trip, item).filter(milestone => milestone.at)));
}

export async function readLocalCalendar(state, action, at) {
  const text = await readCalendar({ provider: 'local', name: 'Personal calendar', connection: async () => 'local',
    list: async window => listLocalEvents(state, window) }, action, at);
  const travel = travelCalendarSection(state, action);
  return travel ? text + '\n\n' + travel : text;
}

export function travelCalendarSection(state, action) {
  if (action.op !== 'calendar.list') return '';
  const window = windowFor(action.start, action.end);
  const travel = projectedTravelEvents(state).filter(item => item.at >= window.from && item.at < window.to)
    .sort((left, right) => left.at.localeCompare(right.at)).slice(0, 12);
  return travel.length ? 'Travel milestones\n' + travel.map(item => '• ' + item.title + ' · ' + displayTime(item.at) + ' (Bangkok)').join('\n') : '';
}

function select(state, action, at, recent) {
  const requested = action.id?.trim().replace(/^event:|^series:/u, '');
  const exact = requested || recent;
  const after = dateKey(at);
  const window = windowFor(action.search_start ?? after,
    action.search_end ?? shiftDay(action.search_start?.slice(0, 10) ?? after, action.search_start ? 1 : 30));
  const stored = (state.localEvents ?? []).filter(event => event.status !== 'cancelled');
  const byId = stored.find(event => event.id === exact) ?? stored.flatMap(instances).find(event => event.id === exact);
  if (byId && (requested || !action.search_start && !action.search_end)) return action.scope === 'series' && byId.seriesId ? open(state, byId.seriesId) : byId;
  const rows = listLocalEvents(state, window);
  const candidates = action.scope === 'series'
    ? stored.filter(event => rows.some(row => (row.seriesId ?? row.id) === event.id))
    : rows;
  return resolveRecord(candidates, requested, { recent, question: 'Which calendar event?', label: event => event.title + ' · '
    + (event.allDay ? event.start : displayTime(event.start)) + (event.location ? ' · ' + event.location : '') });
}

function newTimes(start, end, current, at) {
  if (!start && !end && current) return { start: current.start, end: current.end, allDay: current.allDay };
  const allDay = current?.allDay ?? (start?.length === 10);
  if (current && start?.length === 10 && !allDay) start += localTime(current.start).slice(10);
  if (!start && current) start = allDay ? current.start : localTime(current.start);
  if (!start) throw new CalendarError('When should this event start?');
  const from = instant(start, allDay);
  const duration = current ? ends(current) - starts(current) : allDay ? 1440 * minute : 60 * minute;
  const to = end ? instant(end, allDay) : toISO(Date.parse(from) + duration);
  if (from < at || from >= to || Date.parse(to) - Date.parse(from) > 32 * 1440 * minute) {
    throw new CalendarError('Choose a future start and an end within 32 days.');
  }
  return { start: allDay ? dateKey(from) : from, end: allDay ? dateKey(to) : to, allDay };
}

function saveReminder(state, event, leadMinutes, at, observe) {
  const link = { event: event.id, leadMinutes, startsAt: toISO(starts(event)) };
  const nextAt = toISO(starts(event) - leadMinutes * minute);
  if (nextAt <= at) throw new CalendarError('That reminder time has passed. Choose a shorter lead time.');
  const existing = state.reminders.find(reminder => ['pending', 'waiting'].includes(reminder.status)
    && reminder.localEventLink?.event === link.event && reminder.localEventLink.leadMinutes === leadMinutes);
  if (existing) {
    observe?.(event, existing.id);
    return 'That reminder is already scheduled for ' + displayTime(existing.nextAt) + '.';
  }
  const reminder = { id: id('rem'), title: 'Prepare for ' + event.title, nextAt, anchor: nextAt, repeat: null,
    task: null, status: 'pending', localEventLink: link, createdAt: at, updatedAt: at };
  state.reminders.push(reminder);
  observe?.(event, reminder.id);
  addHistory(state, at, 'calendar.prepare_reminder', reminder.id);
  return 'Scheduled reminder · ' + event.title + '\n' + displayTime(nextAt) + ' (Bangkok)'
    + (state.settings.destination ? '' : '\nChoose a private conversation for delivery.');
}

function syncReminders(state, root, at) {
  const events = new Map((root.status === 'cancelled' ? [] : instances(root)).map(event => [event.id, event]));
  let count = 0;
  for (const reminder of state.reminders.filter(record => (['pending', 'waiting'].includes(record.status)
    || record.status === 'fired' && Object.values(state.deliveries).some(job => job.subject === record.id && job.status === 'retry'))
    && (record.localEventLink?.event === root.id || record.localEventLink?.event.startsWith(root.id + '@')))) {
    const event = events.get(reminder.localEventLink.event);
    const next = event ? toISO(starts(event) - reminder.localEventLink.leadMinutes * minute) : null;
    const moved = next !== reminder.anchor;
    const status = (moved ? next : reminder.nextAt) > at ? 'pending' : 'cancelled';
    if (reminder.status === status && (status !== 'pending' || !moved && reminder.title === 'Prepare for ' + event.title)) continue;
    reminder.status = status;
    if (next && event) {
      if (moved) reminder.nextAt = reminder.anchor = next;
      reminder.localEventLink.startsAt = toISO(starts(event));
      reminder.title = 'Prepare for ' + event.title;
    }
    reminder.updatedAt = at;
    count++;
  }
  return count;
}

export function writeLocalCalendar(state, action, at, recent, observe) {
  if (action.op === 'calendar.travel_policy') {
    if (action.mode !== 'show') state.settings.showTravelOnCalendar = action.mode === 'on';
    return 'Travel milestones in the personal calendar are ' + (state.settings.showTravelOnCalendar ? 'on.' : 'off.');
  }
  const creating = action.op === 'calendar.create' || action.op === 'calendar.create_series';
  const selected = creating ? null : select(state, action, at, recent);
  if (action.op === 'calendar.prepare_reminder') {
    if (selected.recurrence) throw new CalendarError('Which occurrence should the reminder follow? Give its date.');
    return saveReminder(state, selected, action.lead_minutes, at, observe);
  }
  if (selected && (selected.seriesId || selected.recurrence) && action.scope === 'event') {
    throw new CalendarError('Should I change this occurrence or the whole series?');
  }
  if (selected && action.scope === 'occurrence' && !selected.seriesId) throw new CalendarError('Which occurrence should I change? Give its date.');
  if (selected && action.scope === 'series' && !selected.recurrence) throw new CalendarError('That event does not repeat.');
  const root = selected?.seriesId ? open(state, selected.seriesId) : selected;
  if (action.op === 'calendar.cancel') {
    if (selected.seriesId) (root.exceptions ??= {})[selected.sequence] = { status: 'cancelled' };
    else root.status = 'cancelled';
    root.updatedAt = at;
    const linked = syncReminders(state, root, at);
    addHistory(state, at, action.op, root.id);
    return 'Cancelled event · ' + selected.title + (linked ? '\nStopped ' + linked + (linked === 1 ? ' linked reminder.' : ' linked reminders.') : '');
  }
  const title = clean(action.title ?? selected?.title, 'title');
  const location = action.location == null ? selected?.location ?? null : clean(action.location, 'location') || null;
  const parent = action.parent === 'standalone' ? null : action.parent
    ? resolveRecord(activityRecords(state).filter(record => record.id !== root?.id), action.parent, { field: 'parent' }).id
    : selected?.parent ?? null;
  const times = newTimes(action.start, action.end, selected, at);
  if (selected?.recurrence && Object.keys(selected.exceptions ?? {}).length && (action.start || action.end || action.repeat)) {
    throw new CalendarError('This series has individual changes. Change an occurrence or use a new series.');
  }
  if (!creating && !selected.recurrence && (action.repeat || action.count)) throw new CalendarError('Only a series can change its recurrence.');
  const recurring = action.op === 'calendar.create_series' || action.repeat != null || action.count != null;
  const rule = recurring ? ruleFor(action.repeat, action.count) : selected?.recurrence ?? null;
  const next = { id: selected?.id ?? id('evt'), title, location, parent, ...times, recurrence: rule, status: 'confirmed' };
  if (creating) {
    const duplicate = (state.localEvents ?? []).find(event => event.status === 'confirmed' && event.title.toLowerCase() === title.toLowerCase()
      && event.start === next.start && event.end === next.end && event.location === location && event.parent === parent
      && JSON.stringify(event.recurrence) === JSON.stringify(rule));
    if (duplicate) { observe?.(duplicate); return 'Already on your personal calendar\n' + eventLine(duplicate); }
  }
  const checkTime = creating || action.start || action.end || recurring;
  if (checkTime) {
    const conflicts = instances(next).filter(event => ends(event) >= Date.parse(at)).flatMap(event =>
      listLocalEvents(state, { from: toISO(starts(event)), to: toISO(ends(event)) })
        .filter(other => !selected || other.id !== selected.id && (selected.seriesId || other.seriesId !== selected.id)));
    if (conflicts.length) return 'Calendar conflict\n' + [...new Map(conflicts.map(event => [event.id, event])).values()].slice(0, 5).map(event => eventLine(event)).join('\n');
  }
  if (selected?.seriesId) {
    (root.exceptions ??= {})[selected.sequence] = { title, location, parent, ...times, status: 'confirmed' };
    root.updatedAt = at;
  } else if (root) Object.assign(root, next, { updatedAt: at });
  else (state.localEvents ??= []).push({ ...next, createdAt: at, updatedAt: at });
  const linked = root ? syncReminders(state, root, at) : 0;
  observe?.(next);
  addHistory(state, at, action.op, next.id);
  return (creating ? 'Created event' : 'Updated event') + '\n' + eventLine(next)
    + (linked ? '\nUpdated ' + linked + (linked === 1 ? ' linked reminder.' : ' linked reminders.') : '');
}
