export const TIMEZONE = 'Asia/Bangkok';
const DAY = 86_400_000;
const OFFSET = 7 * 3_600_000;
const datePattern = /^\d{4}-\d{2}-\d{2}$/;
const wallPattern = /^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d$/;

export function dateKey(at) {
  return new Date(new Date(at).getTime() + OFFSET).toISOString().slice(0, 10);
}

export function localTime(at) {
  return new Date(new Date(at).getTime() + OFFSET).toISOString().slice(0, 16);
}

export function instant(value, dateOnly = false) {
  const local = dateOnly && datePattern.test(value) ? value + 'T00:00' : value;
  if (!wallPattern.test(local)) throw new Error('Use a valid date and time in Asia/Bangkok.');
  const time = new Date(local + ':00+07:00');
  if (!Number.isFinite(time.getTime()) || localTime(time) !== local) throw new Error('That calendar date is invalid.');
  return time.toISOString();
}

export function shiftDay(date, days) {
  return dateKey(Date.parse(instant(date, true)) + days * DAY);
}

export function windowFor(start, end) {
  const from = instant(start, true);
  const to = instant(end, true);
  if (to <= from || Date.parse(to) - Date.parse(from) > 32 * DAY) throw new Error('Use a calendar window of up to 32 days.');
  return { from, to };
}

export function recurrence(value) {
  if (!value) return null;
  const match = /^([1-9]\d?) (day|week|month)$/.exec(value);
  if (!match) throw new Error('Use a repeat interval in days, weeks or months.');
  return { interval: Number(match[1]), unit: match[2] };
}

export function nextOccurrence(anchor, repeat, after) {
  const start = new Date(Date.parse(anchor) + OFFSET);
  if (repeat.unit !== 'month') {
    const interval = repeat.interval * (repeat.unit === 'week' ? 7 : 1) * DAY;
    const steps = Math.max(1, Math.floor((Date.parse(after) - Date.parse(anchor)) / interval) + 1);
    return new Date(Date.parse(anchor) + steps * interval).toISOString();
  }
  const cutoff = new Date(Date.parse(after) + OFFSET);
  const distance = (cutoff.getUTCFullYear() - start.getUTCFullYear()) * 12 + cutoff.getUTCMonth() - start.getUTCMonth();
  let step = Math.max(1, Math.floor(distance / repeat.interval));
  while (true) {
    const candidate = new Date(start);
    candidate.setUTCDate(1);
    candidate.setUTCMonth(start.getUTCMonth() + step * repeat.interval);
    const monthEnd = new Date(candidate);
    monthEnd.setUTCMonth(monthEnd.getUTCMonth() + 1, 0);
    candidate.setUTCDate(Math.min(start.getUTCDate(), monthEnd.getUTCDate()));
    const result = new Date(candidate.getTime() - OFFSET).toISOString();
    if (result > after) return result;
    step++;
  }
}

export function displayTime(value) {
  return localTime(value).replace('T', ' ');
}
