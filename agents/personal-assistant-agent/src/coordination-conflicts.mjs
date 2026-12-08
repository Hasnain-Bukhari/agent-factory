import { CalendarError, eventTime, eventTiming } from './calendar.mjs';
import { calendarLabel, resolveCalendar } from './calendar-selection.mjs';
import { formatCoordinationSchedule, readCoordinationSchedule, recheckCoordinationBlocks } from './coordination.mjs';
import { instant, shiftDay, windowFor } from './time.mjs';

const maxRows = 8;

async function readBusyCalendar(calendar, window) {
  try {
    const connection = await calendar.connection();
    const events = await calendar.list(window, { connection, busyOnly: true });
    if (await calendar.connection() !== connection) return { error: 'The Calendar connection changed during the check.' };
    const intervals = events.map(event => ({
      event, start: eventTime(event.start, event.allDay), end: eventTime(event.end, event.allDay)
    }));
    if (intervals.some(({ start, end }) => !(start < end))) {
      return { error: calendarLabel(calendar) + ' returned an event with unverified times.' };
    }
    return { intervals };
  } catch (error) {
    return { error: error instanceof CalendarError ? error.message : calendarLabel(calendar) + ' could not be read.' };
  }
}

export async function checkCoordinationConflicts({ store, calendar, adapter, now, date }) {
  calendar = await resolveCalendar(calendar);
  const name = calendarLabel(calendar);
  const source = name === 'Calendar' ? 'Calendar' : 'Primary ' + name;
  const schedule = await readCoordinationSchedule({ store, adapter, now, date, exact: true });
  if (schedule.status !== 'available') {
    return 'Scheduling conflict check · Incomplete\n' + formatCoordinationSchedule(schedule) + '\n' + source + ' · Check skipped.';
  }
  const nextDay = shiftDay(schedule.date, 1);
  const window = windowFor(schedule.date, nextDay);
  const busy = await readBusyCalendar(calendar, window);
  const status = await recheckCoordinationBlocks(store, schedule, now);
  if (status !== 'available') {
    return 'Scheduling conflict check · Incomplete\n' + formatCoordinationSchedule({ status });
  }

  const heading = 'Scheduling conflict check · ' + schedule.date + ' (Bangkok)';
  const provenance = formatCoordinationSchedule(schedule);
  if (busy.error) return [heading + ' · Incomplete', provenance, source + ' · Unavailable. ' + busy.error].join('\n');

  const rows = [];
  let count = 0;
  for (const block of schedule.blocks) {
    const start = Date.parse(instant(schedule.date + 'T' + block.start));
    const end = Date.parse(block.end === '24:00' ? window.to : instant(schedule.date + 'T' + block.end));
    for (const { event, start: eventStart, end: eventEnd } of busy.intervals) {
      if (eventStart >= end || eventEnd <= start) continue;
      count++;
      if (rows.length < maxRows) rows.push('- ' + block.start + '–' + block.end + ' preparation · '
        + event.title + ' · ' + eventTiming(event) + ' [event:' + (event.reference ?? event.id) + ']');
    }
  }
  const summary = count
    ? count + (count === 1 ? ' overlap' : ' overlaps') + ' with busy events on the primary ' + name + '.'
    : schedule.blocks.length ? 'No overlaps between the approved time blocks and busy events on the primary ' + name + '.'
      : 'The approved schedule has zero time blocks. No overlaps with the primary ' + name + '.';
  return [heading, provenance, summary, ...rows, ...(count > maxRows ? ['Showing ' + maxRows + ' of ' + count + ' overlaps.'] : [])].join('\n');
}
