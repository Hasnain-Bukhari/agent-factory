import { addPreparationChecklist, formatParentChecklists } from './checklist-data.mjs';
import { administrationLabel, containsSensitive, id, matchRecords, resolveRecord, taskLine, visibleTasks, writeTask } from './records.mjs';
import { researchSpec } from './research.mjs';
import { addHistory } from './storage.mjs';
import { dateKey, instant, localTime } from './time.mjs';

export const travelReads = new Set(['travel.list', 'travel.show', 'travel.decisions', 'travel.research']);
const kinds = { flight: 'Flight', accommodation: 'Accommodation', ground_transport: 'Ground transport' };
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
const normalize = value => value.normalize('NFKC').toLowerCase().trim().replace(/\s+/gu, ' ');
export const travelTrips = state => state.trips ?? [];
const tripLine = trip => [trip.title, trip.destination, trip.start && (trip.end ? trip.start + ' to ' + trip.end : trip.start),
  trip.status + ' [' + trip.id + ']'].filter(Boolean).join(' · ');

function plain(value) {
  const text = value?.trim();
  if (!text || /[\p{Cc}\p{Cf}@<>]|\b[a-z][a-z0-9+.-]*:\/\/|\b(?:booking|confirmation|reservation) (?:code|number|locator)\s*[:=]|\b\d{6,}\b/iu.test(value)
    || containsSensitive(text)) throw new Error('Use a short description without links, contact details, or private identifiers.');
  return text;
}

function dates(start, end) {
  if (start) instant(start, true);
  if (end) instant(end, true);
  const latest = end?.length === 10 ? end + 'T23:59' : end;
  if (latest && (!start || latest < start)) {
    throw new Error('Give a start and an end on or after the start in Bangkok time.');
  }
}

function recordChange(state, trip, action, at, detail) {
  trip.history = [...trip.history.slice(-29), { at, detail }];
  addHistory(state, at, action, trip.id);
}

const itemLine = item => `- ${kinds[item.kind]} · ${item.title}` + (item.start ? ` · ${item.start.replace('T', ' ')}` : '')
  + (item.end ? ` to ${item.end.replace('T', ' ')}` : '') + ` · ${item.status === 'planned' ? 'planned' : 'owner-reported ' + item.status}`
  + (item.reference ? ` · Reference label ${item.reference}` : '') + ` [${item.id}]`;

function showTrip(state, trip, includeHistory = false) {
  const tasks = visibleTasks(state).filter(task => trip.links.includes(task.id) && task.preparation?.trip !== trip.id);
  const notes = state.notes.filter(note => !note.archived && trip.links.includes(note.id));
  const obligations = (state.obligations ?? []).filter(record => trip.links.includes(record.id));
  const linked = [...notes.map(note => `- Note · ${note.title} [${note.id}]`),
    ...obligations.map(record => `- ${record.title} · ${record.due} · ${record.status} [${record.id}]`)];
  const history = includeHistory ? trip.history.slice(-8).reverse()
    .map(({ at, detail }) => '- ' + localTime(at).replace('T', ' ') + ' · ' + detail) : [];
  const itinerary = trip.items.toSorted((left, right) => (left.start ?? '~').localeCompare(right.start ?? '~'));
  return ['✈️ ' + tripLine(trip), itinerary.length && 'Itinerary (Bangkok time)\n' + itinerary.map(itemLine).join('\n'),
    tasks.length && 'Linked tasks\n' + tasks.map(taskLine).join('\n'), formatParentChecklists(state, trip.id),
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
    onRecord?.(duplicate.id);
    return 'Already recorded · ' + tripLine(duplicate);
  }
  if (current && Object.entries(fields).every(([key, value]) => current[key] === value)) return 'Already current · ' + tripLine(current);
  const trip = current ?? { id: id('trip'), items: [], links: [], history: [] };
  Object.assign(trip, fields);
  if (!current) (state.trips ??= []).push(trip);
  onRecord?.(trip.id);
  recordChange(state, trip, action.op, at, (current ? 'Updated' : 'Created') + ' trip · ' + tripLine(trip));
  return (current ? 'Updated trip · ' : 'Added trip · ') + tripLine(trip);
}

function saveItem(state, trip, action, at) {
  const current = action.item === null ? null : trip.items.find(item => item.id === action.item);
  if (action.item !== null && !current) throw new Error('Choose an itinerary item by its ID from this trip.');
  const kind = action.kind ?? current?.kind;
  if (!kind) throw new Error('Choose flight, accommodation, or ground transport.');
  const title = plain(action.title ?? current?.title);
  const start = action.start ?? current?.start ?? null;
  const end = action.end ?? current?.end ?? null;
  dates(start, end);
  const reference = action.reference === null ? current?.reference ?? null : action.reference === '' ? null : administrationLabel(action.reference);
  const status = action.status ?? current?.status ?? 'planned';
  const fields = { kind, title, start, end, reference, status };
  const duplicate = trip.items.find(item => item.id !== current?.id && Object.entries(fields).every(([key, value]) => item[key] === value));
  if (duplicate) return 'Already in the itinerary\n' + itemLine(duplicate);
  if (current && Object.entries(fields).every(([key, value]) => current[key] === value)) return 'Already current\n' + itemLine(current);
  if (!current && trip.items.length >= 20) throw new Error('This itinerary has reached its 20-item limit.');
  const item = current ?? { id: id('leg') };
  Object.assign(item, fields);
  if (!current) trip.items.push(item);
  recordChange(state, trip, action.op, at, `${current ? 'Updated' : 'Added'} ${kinds[kind].toLowerCase()} · ${title} · ${status}`
    + (start ? ' · ' + start.replace('T', ' ') : '') + (end ? ' to ' + end.replace('T', ' ') : '') + ` [${item.id}]`);
  return 'Saved to the local itinerary\n' + itemLine(item);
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

export function travelContext(state, query) {
  return matchTrips(travelTrips(state), query, 5).map(({ id, title, destination, start, end, status, items }) =>
    ({ id, title, destination, start, end, status, items: items.map(({ id, title, kind, status }) => ({ id, title, kind, status })) }));
}

function showTripDecisions(state, selector, at) {
  const trips = travelTrips(state);
  const candidates = selector ? [resolveRecord(trips, selector)]
    : trips.filter(trip => trip.status === 'active' && (trip.end ?? trip.start) >= dateKey(at)).sort((a, b) => a.start.localeCompare(b.start));
  if (!candidates.length) return 'No current or upcoming trip is recorded.';
  if (candidates.length > 1) return 'Which trip do you mean?\n' + candidates.slice(0, 5).map(trip => '- ' + tripLine(trip)).join('\n');
  const [trip] = candidates;
  const decisions = state.notes.filter(note => note.kind === 'decision' && note.certainty === 'confirmed' && !note.archived
    && trip.links.includes(note.id)).toReversed().slice(0, 5);
  return tripLine(trip) + '\n\n' + (decisions.length ? 'Saved trip decisions\n' + decisions.map(note =>
    '- ' + note.title + ' [' + note.id + ']\n  ' + note.body.slice(0, 250)).join('\n') : 'No confirmed decisions are linked to this trip.');
}

export function travelAction(state, action, at, onRecord) {
  if (action.op === 'travel.list') {
    const trips = travelTrips(state).filter(trip => action.status === 'all' || trip.status === action.status);
    return matchTrips(trips, action.query).map(trip => '- ' + tripLine(trip)).join('\n')
      || 'No matching trips.';
  }
  if (action.op === 'travel.create') return saveTrip(state, null, action, at, onRecord);
  if (action.op === 'travel.decisions') return showTripDecisions(state, action.id, at);
  const trip = resolveRecord(travelTrips(state), action.id);
  onRecord?.(trip.id);
  if (action.op === 'travel.show') return showTrip(state, trip, action.history);
  if (action.op === 'travel.update') return saveTrip(state, trip, action, at);
  if (action.op === 'travel.item') return saveItem(state, trip, action, at);
  if (action.op === 'travel.prepare') return prepare(state, trip, action.steps, at);
  if (action.op !== 'travel.link') throw new Error('That travel action is unavailable.');
  const records = [...state.notes.filter(note => !note.archived), ...visibleTasks(state), ...(state.obligations ?? [])];
  const linked = records.find(record => record.id === action.record);
  if (!linked) throw new Error('Choose an existing note, task, or administrative obligation by its ID.');
  if (trip.links.includes(linked.id) || linked.preparation?.trip === trip.id) return 'Already linked [' + linked.id + '].';
  if (trip.links.length >= 12) throw new Error('This trip has reached its 12 linked-record limit.');
  trip.links.push(linked.id);
  recordChange(state, trip, action.op, at, 'Linked existing record [' + linked.id + ']');
  return `Linked [${linked.id}] to ${trip.title} [${trip.id}].`;
}

export function previewTravelRequest(state, action) {
  const trip = resolveRecord(travelTrips(state), action.id);
  const item = trip.items.find(item => item.id === action.item);
  if (!item) throw new Error('Choose an itinerary item by its ID from this trip.');
  if (action.kind === 'cancel' && item.status !== 'booked') throw new Error('Choose an item recorded as booked.');
  if (action.kind === 'book' && item.status !== 'planned') throw new Error('Choose an item recorded as planned.');
  const details = plain(action.details);
  const amount = action.amount?.trim().toUpperCase();
  if ((amount && !/^[A-Z]{3} (?:0|[1-9]\d{0,7})(?:\.\d{1,3})?$/u.test(amount)) || (action.kind === 'spend' && !amount)) {
    throw new Error('Give the amount and currency, such as SGD 120.00.');
  }
  const verb = { book: 'Book', cancel: 'Cancel booking for', spend: 'Approve expenditure for' }[action.kind];
  return { action: { ...action, id: trip.id, details, amount: amount ?? null },
    description: `${verb} ${item.title} [${item.id}] on ${trip.title} [${trip.id}]. ${details}. Amount: ${amount || 'unverified'}.`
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
