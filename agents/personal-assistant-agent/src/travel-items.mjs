import { isDeepStrictEqual } from 'node:util';
import { administrationLabel, containsSensitive, id, resolveRecord, terms } from './records.mjs';
import { addHistory } from './storage.mjs';
import { displayTime, instant, shiftDay, TIMEZONE } from './time.mjs';

export const travelKinds = { flight: 'Flight', accommodation: 'Accommodation', ground_transport: 'Ground transport', activity: 'Activity' };
export const travelKey = value => String(value ?? '').normalize('NFKC').toLowerCase().trim().replace(/\s+/gu, ' ');

export function travelLabel(value) {
  const text = value?.trim();
  if (!text || /[\p{Cc}\p{Cf}@<>]|\b[a-z][a-z0-9+.-]*:\/\/|\b(?:booking|confirmation|reservation) (?:code|number|locator)\s*[:=]|\b\d{6,}\b/iu.test(text)
    || containsSensitive(text)) throw new Error('Use a short description without links, contact details, or private identifiers.');
  return text;
}

function travelZone(value) {
  if (!value) return TIMEZONE;
  if (!/^(?:UTC|[A-Za-z_+-]+\/[A-Za-z0-9_/+-]+|[+-](?:0\d|1[0-4]):[0-5]\d)$/u.test(value)) {
    throw new Error('Which timezone should I use for the travel time?');
  }
  try { return new Intl.DateTimeFormat('en', { timeZone: value }).resolvedOptions().timeZone; }
  catch { throw new Error('Which timezone should I use for the travel time?'); }
}

function wallTime(at, zone) {
  const parts = new Intl.DateTimeFormat('sv-SE', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(at);
  const { year, month, day, hour, minute } = Object.fromEntries(parts.map(part => [part.type, part.value]));
  return `${year}-${month}-${day}T${hour}:${minute}`;
}

export function travelInstant(local, zone = TIMEZONE) {
  if (!local) return null;
  instant(local, true);
  if (local.length === 10) return null;
  if (zone === TIMEZONE) return instant(local);
  const pretendUtc = Date.parse(local + ':00Z');
  const day = 86_400_000;
  // Probe offsets on both sides of the requested local date to detect DST gaps and repeated hours.
  const offsets = new Set([-day, 0, day].map(delta => {
    const sample = pretendUtc + delta;
    return Date.parse(wallTime(sample, zone) + ':00Z') - sample;
  }));
  const candidates = [...offsets].map(offset => pretendUtc - offset).filter(at => wallTime(at, zone) === local);
  if (candidates.length !== 1) throw new Error('That local time is ambiguous or unavailable in ' + zone + '. Which UTC offset or different time should I use?');
  return new Date(candidates[0]).toISOString();
}

function revisedTime(next, previous, period) {
  if (!next) return previous ?? null;
  if (/^\d{2}:\d{2}$/u.test(next)) {
    if (!previous) throw new Error('Which date should I use for ' + next + '?');
    return previous.slice(0, 10) + 'T' + next;
  }
  if (next.length === 10 && previous?.length === 16 && !period) return next + previous.slice(10);
  return next;
}

const hotelFor = (trip, item) => (trip.hotels ?? []).find(record => record.id === item.hotel);
export function travelItemTitle(trip, item) {
  const hotel = hotelFor(trip, item);
  if (!hotel) return item.title;
  const identifyingTitle = !['stay', 'hotel', travelKey(hotel.title)].includes(travelKey(item.title)) ? item.title : null;
  return [hotel.title, item.room ?? identifyingTitle].filter(Boolean).join(' · ');
}

const milestoneLabels = {
  flight: { start: 'Departure', end: 'Arrival', check_in: 'Check-in deadline' },
  accommodation: { start: 'Check-in', end: 'Checkout' },
  ground_transport: { start: 'Pickup', end: 'Return' },
  activity: { start: 'Activity', end: 'Ends' }
};
const genericMilestones = { start: 'Starts', end: 'Ends' };

export function travelMilestones(trip, item) {
  if (['cancelled', 'completed'].includes(item.status)) return [];
  return Object.entries(milestoneLabels[item.kind] ?? genericMilestones).flatMap(([milestone, label]) => {
    const when = item[milestone];
    if (!when) return [];
    const timezone = item[milestone + '_timezone'] ?? TIMEZONE;
    return [{ id: item.id + ':' + milestone, itemId: item.id, milestone, title: travelItemTitle(trip, item) + ' · ' + label,
      when, at: travelInstant(when, timezone), timezone, period: milestone === 'start' ? item.period ?? null : null }];
  });
}

export function travelItemLine(trip, item) {
  const milestones = Object.entries(milestoneLabels[item.kind] ?? genericMilestones).flatMap(([milestone, label]) => {
    const when = item[milestone];
    const zone = item[milestone + '_timezone'];
    const location = milestone === 'start' ? item.from : milestone === 'end' ? item.to : null;
    const display = when ? [when.replace('T', ' '), milestone === 'start' && item.period, when.length === 16 && zone && zone !== TIMEZONE ? zone : null] : [];
    const terms = [...display, location].filter(Boolean);
    return terms.length ? [label + ' ' + terms.join(' · ')] : [];
  });
  const status = { booked: 'owner-reported booked', cancelled: 'cancelled in itinerary' }[item.status] ?? item.status;
  const title = travelItemTitle(trip, item);
  const location = item.kind === 'activity' && item.location && !travelKey(title).includes(travelKey(item.location)) ? item.location : null;
  return '• ' + [title, item.flight_number, location, ...milestones, status,
    item.reference ? 'Reference label ' + item.reference : null].filter(Boolean).join(' · ');
}

const implicitSelector = value => !value?.trim() || /^(?:it|(?:this|that)(?: (?:flight|hotel|stay|room|reservation|activity|car|booking|transfer))?)$/iu.test(value.trim());

function selectorMatches(item, trip, selector) {
  const requested = travelKey(selector);
  const names = [item.title, travelItemTitle(trip, item), item.flight_number, item.room, hotelFor(trip, item)?.title];
  if (names.some(name => name && travelKey(name) === requested)) return true;
  if (item.flight_number && travelKey(item.flight_number) === requested.replace(/\s+/gu, '')) return true;
  const direction = /^(?:(?:my|the) )?(outbound|return|inbound|connection) flight$/u.exec(requested)?.[1];
  if (item.kind === 'flight' && direction) {
    if (item.direction === direction) return true;
    if (direction === 'inbound' && item.direction === 'return') return true;
  }
  return false;
}

export function itineraryCandidates(trip, action) {
  const selector = action.item;
  const eligible = trip.items.filter(item => (!action.kind || item.kind === action.kind)
    && (action.milestone ? Object.hasOwn(milestoneLabels[item.kind] ?? {}, action.milestone) : true)
    && (item.status !== 'cancelled' || action.status != null));
  if (selector && trip.items.some(item => item.id === selector)) return eligible.filter(item => item.id === selector);
  if (implicitSelector(selector)) return eligible;
  const exact = eligible.filter(item => selectorMatches(item, trip, selector));
  if (exact.length) return exact;
  const requested = travelKey(selector).replace(/^(?:my|the) /u, '');
  if (/^(?:flight|flight check.?in|hotel|stay|room|car|pickup|check.?out|check.?in|return|transfer|booking|activity)$/u.test(requested)) {
    return eligible.filter(item => ({ flight: /flight/u, accommodation: /hotel|stay|room|check.?out|^(?:check.?in|booking)$/u,
      ground_transport: /car|pickup|return|transfer|booking/u, activity: /activity/u }[item.kind]?.test(requested)));
  }
  const requestedWords = terms(requested).filter(word => word !== 'at' && word !== 'for');
  return requestedWords.length ? eligible.filter(item => {
    const names = terms([travelItemTitle(trip, item), item.title, item.location, item.direction, item.flight_number].filter(Boolean).join(' '));
    return requestedWords.every(word => names.includes(word));
  }) : [];
}

export function resolveItinerary(trip, action, recentId) {
  const candidates = itineraryCandidates(trip, action);
  const selector = action.item;
  if (!candidates.length) throw new Error(selector ? 'I couldn’t find “' + selector + '” on ' + trip.title + '.' : 'Which itinerary item should I use?');
  const context = { field: 'item', question: 'Which ' + (action.kind ? travelKinds[action.kind].toLowerCase() : 'itinerary item') + '?',
    label: item => [travelItemTitle(trip, item), item.start?.slice(0, 10), item.end?.slice(0, 10)].filter(Boolean).join(' · '),
    recent: implicitSelector(selector) ? recentId : null };
  return resolveRecord(candidates, null, context);
}

const genericWords = new Set(['accommodation', 'activity', 'airport', 'booking', 'car', 'flight', 'hotel', 'reservation', 'room', 'stay', 'transfer', 'visit']);

export function resolveRequestedItinerary(trip, action, request, recentId) {
  const target = itineraryCandidates(trip, action);
  const kind = action.kind ?? (target.length === 1 ? target[0].kind : null);
  const implicit = { ...action, kind, item: '' };
  const all = itineraryCandidates(trip, implicit);
  if (!all.length) return resolveItinerary(trip, action, recentId);
  const words = new Set(terms(request));
  const mentions = name => {
    const label = terms(name).filter(word => !genericWords.has(word));
    return label.length > 0 && label.every(word => words.has(word));
  };
  const score = item => {
    if (mentions(item.id) || mentions(item.flight_number) || mentions(item.room)) return 3;
    if (item.kind === 'flight' && item.direction === 'return' && (words.has('return') || words.has('back'))) return 2;
    if (item.kind === 'accommodation') return mentions(hotelFor(trip, item)?.title ?? item.title) ? 1 : 0;
    return mentions(item.title) ? 2 : 0;
  };
  const best = Math.max(...all.map(score));
  if (!best) {
    // A model-supplied record selector cannot turn an unnamed edit into an explicit choice.
    if (action.item && !implicitSelector(action.item) && !target.length) return resolveItinerary(trip, action, recentId);
    return resolveItinerary(trip, implicit, recentId);
  }
  const matched = all.filter(item => score(item) === best);
  return resolveItinerary({ ...trip, items: matched }, implicit, recentId);
}

export function itineraryTimingCorrection(entry, trip, item) {
  const { correction } = entry;
  const change = entry.changes.find(record => record.field === 'trips' && record.id === correction.trip);
  const before = change?.before?.items.find(record => record.id === correction.item);
  const after = change?.after?.items.find(record => record.id === correction.item);
  const adjustable = new Set(['start', 'end', 'check_in', 'period', 'status']);
  const changed = key => before?.[key] !== after?.[key];
  if (!before || !after || [...new Set([...Object.keys(before), ...Object.keys(after)])].some(key => changed(key) && !adjustable.has(key))) {
    throw new Error('Tell me the room or booking and the exact change you want. The earlier edit also changed other details.');
  }
  const action = correction.action;
  return { op: 'travel.item', id: trip.id, item: item.id, kind: item.kind, title: null, reference: null,
    start: changed('start') ? action.start : null, end: changed('end') ? action.end : null,
    status: changed('status') ? action.status : null,
    details: { check_in: changed('check_in') ? action.details?.check_in : null, period: changed('period') ? action.details?.period : null } };
}

function nextHotel(trip, current, details, recentId) {
  if (!details?.hotel) return hotelFor(trip, current ?? {});
  const title = travelLabel(details.hotel);
  if (/^(?:(?:the )?same|that) hotel$/iu.test(title)) {
    const focused = trip.items.find(item => item.id === recentId && item.kind === 'accommodation');
    const hotel = hotelFor(trip, focused ?? {});
    if (hotel) return hotel;
    if (focused) return { id: id('hotel'), title: focused.title };
    if (trip.hotels?.length === 1) return trip.hotels[0];
    throw new Error('Which hotel is the room at?');
  }
  const hotels = (trip.hotels ?? []).filter(record => travelKey(record.title) === travelKey(title));
  if (hotels.length > 1) return resolveRecord(hotels, title, { field: 'item', question: 'Which hotel?' });
  return hotels[0] ?? { id: id('hotel'), title };
}

function itineraryFields(trip, current, action, recentId) {
  const kind = current?.kind ?? action.kind;
  if (!travelKinds[kind]) throw new Error('Is this a flight, stay, transport, or activity?');
  if (current && action.kind && current.kind !== action.kind) throw new Error('Choose an itinerary item of the requested type.');
  const details = action.details ?? {};
  const hotel = kind === 'accommodation' ? nextHotel(trip, current, details, recentId) : null;
  const room = details.room == null ? current?.room : travelLabel(details.room);
  const stays = room && hotel ? trip.items.filter(item => item.kind === 'accommodation' && !item.room && item.status !== 'cancelled'
    && (item.hotel === hotel.id || !item.hotel && travelKey(item.title) === travelKey(hotel.title))) : [];
  const stay = details.stay ? resolveRecord(stays, /^(?:same|this|that) stay$/iu.test(details.stay) || travelKey(details.stay) === travelKey(hotel?.title) ? null : details.stay,
    { field: ['details', 'stay'], question: 'Which stay is this room for?' }) : stays.find(item => item.id === current?.stay);
  const defaultTitle = { flight: { outbound: 'Outbound flight', return: 'Return flight', connection: 'Connecting flight' }[details.direction] ?? 'Flight',
    accommodation: hotel ? 'Stay' : 'Hotel', ground_transport: details.transport ?? 'Transportation' }[kind];
  const title = travelLabel(action.title ?? current?.title ?? defaultTitle);
  const period = details.period ?? (action.start?.length === 16 || action.start?.length === 5 ? null : current?.period);
  const proposedStart = revisedTime(action.start, current?.start ?? stay?.start, details.period);
  const start = period ? proposedStart?.slice(0, 10) ?? null : proposedStart;
  let end = revisedTime(action.end, current?.end ?? stay?.end);
  if (action.end == null && action.start?.length === 10 && current?.start && end && ['flight', 'activity'].includes(kind)) {
    const days = (Date.parse(action.start) - Date.parse(current.start.slice(0, 10))) / 86_400_000;
    if (Number.isInteger(days)) end = shiftDay(end.slice(0, 10), days) + end.slice(10);
  }
  const checkIn = revisedTime(details.check_in, current?.check_in);
  const schedule = { start, end };
  if (checkIn) schedule.check_in = checkIn;
  const timezoneFor = key => travelZone(details[key + '_timezone'] ?? current?.[key + '_timezone'] ?? stay?.[key + '_timezone']
    ?? (key === 'end' && kind !== 'flight' ? details.start_timezone ?? current?.start_timezone : null)
    ?? (key === 'check_in' ? details.start_timezone ?? current?.start_timezone : null));
  const zone = Object.fromEntries(Object.keys(schedule).map(key => [key, timezoneFor(key)]));
  const startAt = travelInstant(start, zone.start);
  const endAt = travelInstant(end, zone.end);
  if (checkIn) travelInstant(checkIn, zone.check_in);
  if (start && end && (startAt && endAt ? endAt < startAt : zone.start === zone.end && end.slice(0, 10) < start.slice(0, 10))) {
    throw new Error('The end needs to be on or after the start.');
  }
  const reference = action.reference == null ? current?.reference ?? null : action.reference === '' ? null : administrationLabel(action.reference);
  const status = action.status ?? current?.status ?? 'planned';
  const number = details.flight_number == null ? current?.flight_number : details.flight_number.toUpperCase().replace(/\s+/gu, '');
  if (number && !/^[A-Z0-9]{2,3}\d{1,4}[A-Z]?$/u.test(number)) throw new Error('Use a flight number such as TG123.');
  const fields = { kind, title, start, end, reference, status };
  const optional = { ...Object.fromEntries(['from', 'to', 'location', 'transport'].map(key => [key,
    details[key] == null ? current?.[key] : travelLabel(details[key])])), hotel: hotel?.id, room, stay: stay?.id,
    period, direction: details.direction ?? current?.direction, flight_number: number, check_in: checkIn,
    ...Object.fromEntries(Object.entries(zone).filter(([, value]) => value !== TIMEZONE).map(([key, value]) => [key + '_timezone', value])) };
  for (const [key, value] of Object.entries(optional)) if (value != null) fields[key] = value;
  return { fields, hotel };
}

const targetTime = (trip, item, milestone) => travelMilestones(trip, item).find(entry => entry.milestone === milestone)?.at ?? null;
const leadTime = (at, minutes) => at ? new Date(Date.parse(at) - minutes * 60_000).toISOString() : null;

function updateTravelReminder(record, trip, item, now, force = false) {
  const target = targetTime(trip, item, record.travelLink.milestone);
  const suspended = ['cancelled', 'completed'].includes(item.status) || trip.status !== 'active';
  const link = { ...record.travelLink, target, suspended };
  if (!force && isDeepStrictEqual(record.travelLink, link)) return false;
  const nextAt = leadTime(target, link.leadMinutes);
  record.travelLink = link;
  record.status = !suspended && nextAt > now ? 'pending' : 'waiting';
  record.nextAt = record.anchor = nextAt;
  record.waitingReason = suspended ? 'The itinerary item or trip is closed' : !target ? 'The itinerary time is still unknown'
    : record.status === 'waiting' ? 'The requested lead time has passed' : null;
  record.updatedAt = now;
  return true;
}

export function refreshTravelReminders(state, trip, at, items = trip.items) {
  let changed = 0;
  for (const record of state.reminders.filter(reminder => reminder.travelLink?.trip === trip.id && reminder.status !== 'cancelled')) {
    const item = items.find(item => item.id === record.travelLink.item);
    if (item && updateTravelReminder(record, trip, item, at)) changed++;
  }
  return changed;
}

export function saveTravelReminder(state, trip, action, at, recentId, onRecord) {
  const item = resolveItinerary(trip, action, recentId);
  if (!Object.hasOwn(milestoneLabels[item.kind] ?? {}, action.milestone)) throw new Error('Which itinerary milestone should the reminder follow?');
  const previous = state.reminders.find(record => record.status !== 'cancelled' && record.travelLink?.item === item.id
    && record.travelLink.milestone === action.milestone && record.travelLink.leadMinutes === action.lead_minutes);
  const label = milestoneLabels[item.kind][action.milestone];
  const title = action.title ? travelLabel(action.title) : label + ' · ' + travelItemTitle(trip, item);
  const record = previous ?? { id: id('rem'), title, task: null, repeat: null, parent: trip.id, createdAt: at,
    travelLink: { trip: trip.id, item: item.id, milestone: action.milestone, leadMinutes: action.lead_minutes } };
  if (!previous) {
    updateTravelReminder(record, trip, item, at, true);
    state.reminders.push(record);
    addHistory(state, at, action.op, record.id);
  }
  onRecord?.(trip.id, item.id, item.kind, record.id);
  if (record.status === 'waiting') return 'Saved reminder · ' + record.title + '\n' + record.waitingReason + '.';
  if (record.status === 'fired') return 'This reminder already ran · ' + record.title;
  return (previous ? 'Already scheduled' : 'Scheduled reminder') + ' · ' + record.title + '\n' + displayTime(record.nextAt) + ' (Bangkok)'
    + (state.settings.destination ? '' : '\nPrivate delivery is off.');
}

export function saveItineraryItem(state, trip, action, at, recentId) {
  const current = action.item == null ? null : resolveItinerary(trip, action, recentId);
  const { fields, hotel } = itineraryFields(trip, current, action, recentId);
  const legacyHotelMatch = item => hotel && item.kind === 'accommodation' && !item.hotel && travelKey(item.title) === travelKey(hotel.title);
  const comparable = ({ id, ...data }) => {
    if (legacyHotelMatch(data)) data.hotel = hotel.id;
    if (hotel && data.hotel === hotel.id && ['stay', travelKey(hotel.title)].includes(travelKey(data.title))) data.title = 'Stay';
    return data;
  };
  const duplicate = trip.items.find(item => item.id !== current?.id && isDeepStrictEqual(comparable(item), comparable(fields)));
  if (duplicate) {
    if (current) throw new Error('That change would duplicate “' + travelItemTitle(trip, duplicate) + '”.');
    return { item: duplicate, text: 'Already in the itinerary\n' + travelItemLine(trip, duplicate) };
  }
  if (current && !legacyHotelMatch(current) && isDeepStrictEqual(comparable(current), comparable(fields))) {
    return { item: current, text: 'Already current\n' + travelItemLine(trip, current) };
  }
  if (hotel && !(trip.hotels ?? []).some(record => record.id === hotel.id)) (trip.hotels ??= []).push(hotel);
  for (const legacy of trip.items.filter(legacyHotelMatch)) legacy.hotel = hotel.id;
  const item = { id: current?.id ?? id('leg'), ...fields };
  if (current) trip.items[trip.items.indexOf(current)] = item;
  else trip.items.push(item);
  const reminders = refreshTravelReminders(state, trip, at, [item]);
  const oldTimes = current ? ['start', 'end', 'check_in'].filter(key => current[key] && current[key] !== item[key])
    .map(key => (milestoneLabels[item.kind][key] ?? key) + ' · ' + current[key].replace('T', ' ') + ' → ' + item[key].replace('T', ' ')) : [];
  const text = [current ? 'Updated itinerary · ' + trip.title : 'Saved to the local itinerary · ' + trip.title,
    travelItemLine(trip, item), ...oldTimes, reminders ? 'Updated ' + reminders + ' linked reminder' + (reminders > 1 ? 's.' : '.') : null].filter(Boolean).join('\n');
  return { item, text, changed: true, updated: Boolean(current) };
}
