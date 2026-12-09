import { addPreparationChecklist, formatParentChecklists } from './checklist-data.mjs';
import { administrationLabel, containsSensitive, id, matchRecords, resolveRecord, taskLine, visibleTasks, writeTask } from './records.mjs';
import { researchSpec } from './research.mjs';
import { addHistory } from './storage.mjs';
import { dateKey, instant, localTime } from './time.mjs';
import { itineraryCandidates, refreshTravelReminders, resolveItinerary, saveItineraryItem, saveTravelReminder,
  travelItemLine, travelItemTitle, travelKey as normalize, travelKinds as kinds, travelLabel as plain } from './travel-items.mjs';

export { travelMilestones, travelItemTitle } from './travel-items.mjs';

export const travelReads = new Set(['travel.list', 'travel.show', 'travel.decisions', 'travel.research']);
const entrySources = new Map([
  ['singapore', [
    'https://www.ica.gov.sg/about-ica/news-and-publications/public-advisories/visiting-singapore',
    'https://www.ica.gov.sg/information-and-e-services/entry-and-departure/entering-singapore'
  ]],
  ['japan', [
    'https://www.mofa.go.jp/j_info/visit/visa/index.html',
    'https://www.mofa.go.jp/j_info/visit/visa/short/novisa.html'
  ]]
]);
const defaultSteps = ['Verify entry requirements with the destination authority', 'Review flight check-in and deadlines',
  'Review accommodation and cancellation deadlines', 'Plan airport and ground transport'];
export const travelTrips = state => state.trips ?? [];
function tripWindow(trip) {
  const itineraryDates = trip.items.filter(item => item.status !== 'cancelled')
    .flatMap(item => [item.start?.slice(0, 10), item.end?.slice(0, 10)]).filter(Boolean).sort();
  return { first: trip.start ?? itineraryDates[0], last: trip.end ?? itineraryDates.at(-1) };
}

function tripLine(trip) {
  const { first, last } = tripWindow(trip);
  const dates = first && last && first < last ? first + ' to ' + last : trip.start ?? trip.end ?? first;
  return [trip.title, trip.destination, dates, trip.status].filter(Boolean).join(' · ');
}

function dates(start, end) {
  if (start) instant(start, true);
  if (end) instant(end, true);
  const latest = end?.length === 10 ? end + 'T23:59' : end;
  if (latest && start && latest < start) {
    throw new Error('Give a start and an end on or after the start in Bangkok time.');
  }
}

function recordChange(state, trip, action, at, detail) {
  trip.history = [...trip.history.slice(-29), { at, detail }];
  addHistory(state, at, action, trip.id);
}

function showTrip(state, trip, includeHistory = false) {
  const belongsToTrip = record => trip.links.includes(record.id) || record.parent === trip.id || trip.items.some(item => item.id === record.parent);
  const tasks = visibleTasks(state).filter(task => belongsToTrip(task) && task.preparation?.trip !== trip.id);
  const notes = state.notes.filter(note => !note.archived && belongsToTrip(note));
  const obligations = (state.obligations ?? []).filter(record => trip.links.includes(record.id));
  const linked = [...notes.map(note => `• Note · ${note.title}`),
    ...obligations.map(record => `• ${record.title} · ${record.due} · ${record.status}`)];
  const reminders = state.reminders.filter(record => ['pending', 'waiting'].includes(record.status) && (belongsToTrip(record)
    || tasks.some(task => task.id === record.task) || state.tasks.some(task => task.preparation?.trip === trip.id && task.id === record.task)));
  const reminderRows = reminders.map(record => '• ' + record.title + ' · ' + (record.status === 'pending'
    ? localTime(record.nextAt).replace('T', ' ') + ' (Bangkok)' : record.waitingReason ?? 'Waiting for a date'));
  const history = includeHistory ? trip.history.slice(-8).reverse()
    .map(({ at, detail }) => '- ' + localTime(at).replace('T', ' ') + ' · ' + detail) : [];
  const itinerary = trip.items.toSorted((left, right) => (left.start ?? '~').localeCompare(right.start ?? '~'));
  const groups = { flight: 'Flights', accommodation: 'Accommodation', ground_transport: 'Transportation', activity: 'Activities' };
  const groupLines = Object.entries(groups).flatMap(([kind, heading]) => {
    const items = itinerary.filter(item => item.kind === kind);
    const rows = items.filter(item => !item.stay || !items.some(stay => stay.id === item.stay)).flatMap(item => [
      travelItemLine(trip, item), ...items.filter(room => room.stay === item.id).map(room => '  ' + travelItemLine(trip, room))
    ]);
    return rows.length ? [heading + '\n' + rows.join('\n')] : [];
  });
  const activityLists = trip.items.filter(item => item.kind === 'activity').flatMap(item => {
    const lists = formatParentChecklists(state, item.id);
    return lists ? [item.title + '\n' + lists] : [];
  });
  return ['✈️ ' + tripLine(trip), ...groupLines,
    tasks.length && 'Linked tasks\n' + tasks.map(taskLine).join('\n'), formatParentChecklists(state, trip.id),
    ...activityLists, reminders.length && 'Reminders\n' + reminderRows.join('\n'),
    linked.length && 'Linked records\n' + linked.join('\n'), history.length && 'Recent history (Bangkok time)\n' + history.join('\n')].filter(Boolean).join('\n\n');
}

function saveTrip(state, current, action, at, onRecord) {
  const title = plain(action.title ?? current?.title);
  const place = action.destination ?? current?.destination;
  const destination = place == null ? null : plain(place);
  const start = action.start ?? current?.start ?? null;
  const end = action.end ?? current?.end ?? null;
  dates(start, end);
  const status = action.status ?? current?.status ?? 'active';
  const fields = { title, destination, start, end, status };
  const duplicate = travelTrips(state).find(trip => trip.id !== current?.id && normalize(trip.title) === normalize(title)
    && normalize(trip.destination ?? '') === normalize(destination ?? '') && trip.start === start && trip.end === end);
  if (duplicate) {
    if (current) throw new Error('That change would duplicate “' + duplicate.title + '”.');
    onRecord?.(duplicate.id);
    return 'Already recorded · ' + tripLine(duplicate);
  }
  if (current && Object.entries(fields).every(([key, value]) => current[key] === value)) return 'Already current · ' + tripLine(current);
  const trip = current ?? { id: id('trip'), items: [], links: [], history: [] };
  Object.assign(trip, fields);
  if (!current) (state.trips ??= []).push(trip);
  onRecord?.(trip.id);
  const reminders = refreshTravelReminders(state, trip, at);
  recordChange(state, trip, action.op, at, (current ? 'Updated' : 'Created') + ' trip · ' + tripLine(trip));
  return (current ? 'Updated trip · ' : 'Added trip · ') + tripLine(trip)
    + (reminders ? '\nUpdated ' + reminders + ' linked reminder' + (reminders > 1 ? 's.' : '.') : '');
}

function prepare(state, trip, steps, at) {
  const requested = steps.length ? steps : defaultSteps.map(title => ({ title, due: null }));
  const existing = state.tasks.filter(task => task.preparation?.trip === trip.id);
  const used = new Set(existing.flatMap(task => [task.preparation.key, normalize(task.title)]));
  const additions = new Map();
  for (const step of requested) {
    const title = administrationLabel(step.title);
    if (step.due !== null) instant(step.due, true);
    const key = normalize(title);
    if (!used.has(key)) additions.set(key, { title, due: step.due });
  }
  if (existing.length + additions.size > 8) throw new Error('A trip can have up to eight generated preparation tasks.');
  const previous = state.tasks.length;
  for (const [key, step] of additions) {
    writeTask(state, { op: 'task.create', ...step, priority: null, category: 'travel', parent: null, repeat: null }, at, { trip: trip.id, key });
  }
  addPreparationChecklist(state, trip.id, state.tasks.slice(previous), { requireOpen: true });
  if (additions.size) recordChange(state, trip, 'travel.prepare', at, `Added ${additions.size} preparation task(s)`);
  return (additions.size ? 'Added preparation tasks.' : 'Those tasks are already on the checklist.') + '\n\n' + showTrip(state, trip);
}

const matchTrips = (trips, query, limit) => matchRecords(trips.toReversed().map(trip => ({ ...trip, category: trip.destination })), query, limit);

export function travelContext(state, query, focusedTrip) {
  const trips = travelTrips(state).filter(trip => !containsSensitive(trip.title));
  const matched = query?.trim() ? matchTrips(trips, query, 5).map(trip => trip.id) : [];
  const itemMatches = query?.trim() ? matchRecords(trips.flatMap(trip => trip.items.map(item => ({ id: item.id,
    title: travelItemTitle(trip, item), category: item.flight_number, parent: trip.id }))), query, 12).map(item => item.parent) : [];
  const active = trips.filter(trip => trip.status === 'active').toReversed().map(trip => trip.id);
  const ids = [...new Set([...matched, ...itemMatches, focusedTrip, ...active])];
  return ids.map(id => trips.find(trip => trip.id === id)).filter(Boolean).slice(0, 5).map(trip => {
    const { id, title, destination, start, end, status } = trip;
    const items = trip.items.filter(item => !containsSensitive(travelItemTitle(trip, item)));
    const shown = query ? [...new Set([...matchRecords(items.map(item => ({ ...item, title: travelItemTitle(trip, item) })), query, 12)
      .map(item => items.find(entry => entry.id === item.id)), ...items.toReversed()])] : items.toReversed();
    return { id, title, destination, start, end, status, items: shown.slice(0, 30).map(item => {
      const { id, kind, start, end, status, period, direction, flight_number, room, stay, start_timezone, end_timezone, check_in, check_in_timezone } = item;
      return { id, title: travelItemTitle(trip, item), kind, start, end, status, period, direction, flight_number, room, stay, check_in, check_in_timezone,
        hotel: (trip.hotels ?? []).find(hotel => hotel.id === item.hotel)?.title, start_timezone, end_timezone };
    }) };
  });
}

function showTripDecisions(state, selector, at) {
  const trips = travelTrips(state);
  const candidates = selector ? [resolveRecord(trips, selector)]
    : trips.filter(trip => trip.status === 'active').map(trip => ({ trip, ...tripWindow(trip) }))
      .filter(window => (window.last ?? window.first) >= dateKey(at))
      .sort((a, b) => (a.first ?? a.last).localeCompare(b.first ?? b.last)).map(window => window.trip);
  if (!candidates.length) return 'No current or upcoming trip is recorded.';
  if (candidates.length > 1) return 'Which trip do you mean?\n' + candidates.slice(0, 5).map(trip => '- ' + tripLine(trip)).join('\n');
  const [trip] = candidates;
  const decisions = state.notes.filter(note => note.kind === 'decision' && note.certainty === 'confirmed' && !note.archived
    && (trip.links.includes(note.id) || note.parent === trip.id)).toReversed().slice(0, 5);
  return tripLine(trip) + '\n\n' + (decisions.length ? 'Saved trip decisions\n' + decisions.map(note =>
    '- ' + note.title + ' [' + note.id + ']\n  ' + note.body.slice(0, 250)).join('\n') : 'No confirmed decisions are linked to this trip.');
}

export function candidateTripsForItinerary(trips, action) {
  if ((action.op === 'travel.item' && action.item) || action.op === 'travel.reminder') {
    return trips.filter(trip => itineraryCandidates(trip, action).length);
  }
  return [];
}

export function travelAction(state, action, at, onRecord, recentItineraryId) {
  if (action.op === 'travel.list') {
    const trips = travelTrips(state).filter(trip => action.status === 'all' || trip.status === action.status);
    return matchTrips(trips, action.query).map(trip => '- ' + tripLine(trip)).join('\n')
      || 'No matching trips.';
  }
  if (action.op === 'travel.create') return saveTrip(state, null, action, at, onRecord);
  if (action.op === 'travel.decisions') return showTripDecisions(state, action.id, at);
  const trip = resolveRecord(travelTrips(state), action.id);
  if (action.op === 'travel.item') {
    const { item, text, changed, updated } = saveItineraryItem(state, trip, action, at, recentItineraryId);
    onRecord?.(trip.id, item.id, item.kind);
    if (changed) recordChange(state, trip, action.op, at, `${updated ? 'Updated' : 'Added'} ${kinds[item.kind].toLowerCase()} · ${travelItemTitle(trip, item)} · ${item.status}`);
    return text;
  }
  if (action.op === 'travel.reminder') return saveTravelReminder(state, trip, action, at, recentItineraryId, onRecord);
  onRecord?.(trip.id);
  if (action.op === 'travel.show') return showTrip(state, trip, action.history);
  if (action.op === 'travel.update') return saveTrip(state, trip, action, at);
  if (action.op === 'travel.prepare') return prepare(state, trip, action.steps, at);
  if (action.op !== 'travel.link') throw new Error('That travel action is unavailable.');
  const records = [...state.notes.filter(note => !note.archived), ...visibleTasks(state), ...(state.obligations ?? [])];
  const linked = resolveRecord(records, action.record, { field: 'record', question: 'Which record should I link?' });
  if (trip.links.includes(linked.id) || linked.preparation?.trip === trip.id || linked.parent === trip.id) return 'Already linked · ' + linked.title;
  trip.links.push(linked.id);
  recordChange(state, trip, action.op, at, 'Linked existing record · ' + linked.title);
  return 'Linked ' + linked.title + ' to ' + trip.title + '.';
}

export function previewTravelRequest(state, action) {
  const trip = resolveRecord(travelTrips(state), action.id);
  const item = resolveItinerary(trip, { item: action.item });
  if (action.kind === 'cancel' && item.status !== 'booked') throw new Error('Choose an item recorded as booked.');
  if (action.kind === 'book' && item.status !== 'planned') throw new Error('Choose an item recorded as planned.');
  const details = plain(action.details);
  const amount = action.amount?.trim().toUpperCase();
  if ((amount && !/^[A-Z]{3} (?:0|[1-9]\d{0,7})(?:\.\d{1,3})?$/u.test(amount)) || (action.kind === 'spend' && !amount)) {
    throw new Error('Give the amount and currency, such as SGD 120.00.');
  }
  const verb = { book: 'Book', cancel: 'Cancel booking for', spend: 'Approve expenditure for' }[action.kind];
  return { action: { ...action, id: trip.id, item: item.id, details, amount: amount ?? null },
    description: `${verb} ${travelItemTitle(trip, item)} on ${trip.title}. ${details}. Amount: ${amount || 'unverified'}.`
      + ' Approval records your decision locally. Provider actions are unavailable.' };
}

export function recordTravelApproval(state, trip, action, at) {
  trip.history = [...trip.history.slice(-29), { at, detail: `Approved ${action.kind} request for [${action.item}] · provider action unavailable` }];
  addHistory(state, at, 'travel.request.' + action.kind, action.item, 'approved');
}

function publicTravelPath(link) {
  try {
    const pathname = decodeURIComponent(new URL(link).pathname);
    return !/(?:^|[\W_])(?:login|sign-in|accounts?|checkout|reservations?|my-?(?:trips|bookings?)|(?:manage|cancel|confirm)-?bookings?|pay-?now)(?:[\W_]|$)/iu.test(pathname);
  } catch { return false; }
}

export async function travelResearch(research, action, request, at) {
  const coverage = 'Coverage · Fare quotes, live availability, and schedule or booking changes are unverified. No connected travel provider or background tracking is available.';
  const mode = action.kind === 'requirements' ? 'travel_requirements' : 'travel_public';
  const spec = researchSpec({ ...action, mode }, request);
  if (mode === 'travel_requirements') {
    const urls = entrySources.get(normalize(spec.topic));
    if (spec.urls.length) throw new Error('Entry requirements use configured government pages. Ask with the destination country alone.');
    if (!urls) return 'Official entry-requirement sources are configured for Singapore and Japan. Check the destination immigration authority or consulate for other destinations.';
    const result = await research.run({ ...spec, urls }, at);
    const officialPages = result.outcome === 'verified' ? '' : '\n\nOfficial pages\n' + urls.join('\n');
    return result.content + officialPages + '\n\nCheck the official guidance for your travel document, status, purpose, transit and dates. Eligibility is unverified.';
  }
  if (!spec.urls.length) return `Supply up to three exact public provider pages for ${kinds[action.kind].toLowerCase()} research.\n\n${coverage}`;
  if (!spec.urls.every(publicTravelPath)) {
    throw new Error('Use public service or route pages. Keep booking portals and private links out of research.');
  }
  return (await research.run({ ...spec, topic: kinds[action.kind] + ' · ' + spec.topic }, at)).content + '\n\n' + coverage;
}
