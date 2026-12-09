import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createAgent } from '../src/agent.mjs';
import { createCodexProvider, validatePlan } from '../src/model.mjs';
import { createResearch } from '../src/research.mjs';
import { createResearchSources } from '../src/research-sources.mjs';
import { createScheduler } from '../src/scheduler.mjs';
import { createStore } from '../src/storage.mjs';
import { travelInstant, travelMilestones } from '../src/travel-items.mjs';

const telegram = { channel: 'telegram', ownerId: '12345' };
const whatsapp = { channel: 'whatsapp', ownerId: 'user:fixture' };
const at = '2026-12-07T02:00:00.000Z';
const create = { op: 'travel.create', title: 'Sample Singapore Weekend', destination: 'Singapore', start: '2027-02-12', end: '2027-02-14' };
const modify = (id, values) => ({ op: 'travel.update', id, title: null, destination: null, start: null, end: null, status: null, ...values });
const itinerary = (id, values) => ({ op: 'travel.item', id, item: null, kind: null, title: null, start: null, end: null, reference: null, status: null, ...values });
const details = values => ({ direction: null, flight_number: null, from: null, to: null, start_timezone: null, end_timezone: null,
  check_in: null, check_in_timezone: null, hotel: null, room: null, period: null, location: null, transport: null, ...values });
const show = id => ({ op: 'travel.show', id, history: true });
const list = status => ({ op: 'travel.list', query: null, status });
const entry = { op: 'travel.research', kind: 'requirements', topic: 'Singapore', urls: [] };
const advisory = 'https://www.ica.gov.sg/about-ica/news-and-publications/public-advisories/visiting-singapore';
const checker = 'https://www.ica.gov.sg/information-and-e-services/entry-and-departure/entering-singapore';
const flight = { kind: 'flight', title: 'Outbound flight', start: '2027-02-12T09:00', status: 'booked', reference: 'Airline receipt' };
const code = preview => {
  const value = preview.match(/confirm [a-f0-9]{8}/u)?.[0];
  assert.ok(value, preview);
  return value;
};
const evidence = (source_id, excerpt) => ({ source_id, excerpt, label: null, date_evidence: null });

async function scenario(t) {
  const directory = await mkdtemp(path.join(tmpdir(), 'assistant-travel-test-'));
  t.after(() => rm(directory, { force: true, recursive: true }));
  const store = createStore(directory);
  await store.init();
  const requests = new Map();
  const sourceCalls = [];
  let time = at;
  let read = () => { throw new Error('Synthetic provider unavailable'); };
  let examine = () => ({ findings: [] });
  const clock = () => new Date(time);
  const provider = createCodexProvider({ async run({ schema, prompt }) {
    const input = JSON.parse(prompt.slice(prompt.lastIndexOf('\n') + 1));
    if (schema.properties.findings) return examine(input);
    const request = requests.get(input.ownerRequest);
    assert.ok(request, input.ownerRequest);
    if (schema.properties.skills) {
      assert.ok(schema.properties.skills.items.enum.includes('travel'));
      return { skills: request.skills, query: request.query };
    }
    if (request.skills.includes('travel')) {
      assert.match(prompt, /name: travel/);
      assert.ok(schema.properties.actions.items.anyOf.some(option => option.properties.op.enum.includes('travel.item')));
    }
    return typeof request.result === 'function' ? request.result(input) : { message: null, actions: [request.result] };
  } });
  const research = createResearch({ provider, clock, sources: createResearchSources({ read(url, types) {
    sourceCalls.push({ url: url.href, types });
    return read(url);
  } }) });
  const agent = () => createAgent({ store: createStore(directory), provider, research, clock });
  return {
    agent, store, sourceCalls, setTime: value => { time = value; },
    setRead: fn => { read = fn; }, setAnalysis: fn => { examine = fn; },
    request(message, result, { origin, skills = ['travel'], query = null } = {}) {
      requests.set(message, { result, skills, query });
      return agent().reply(message, origin);
    },
    async trip() {
      assert.match(await this.request('Save a sample Singapore trip for February 12 to 14', create), /Added trip.*Sample Singapore Weekend/u);
      return (await store.read()).trips[0].id;
    },
    scheduler(send) { return createScheduler({ store, clock, send: { telegram: { ...telegram, send } } }); }
  };
}

test('an upcoming trip recalls only active confirmed decisions explicitly linked to that trip', async t => {
  const s = await scenario(t);
  const trip = await s.trip();
  await s.store.change(state => {
    state.notes.push({ id: 'note-confirmed', kind: 'decision', certainty: 'confirmed', title: 'Ground travel',
      body: 'Use public transit.', archived: false });
    state.notes.push({ id: 'note-inferred', kind: 'decision', certainty: 'inferred', title: 'Inferred hotel', body: 'Do not show.', archived: false });
    state.notes.push({ id: 'note-unlinked', kind: 'decision', certainty: 'confirmed', title: 'Different trip', body: 'Do not show.', archived: false });
    state.trips[0].links.push('note-confirmed', 'note-inferred');
  });
  const reply = await s.request('What did I decide about my upcoming trip?', { op: 'travel.decisions', id: null });
  assert.match(reply, /Saved trip decisions[\s\S]*Use public transit/);
  assert.doesNotMatch(reply, /Inferred hotel|Different trip|Do not show/);
  assert.match(await s.request('What did I decide about my Singapore trip?', { op: 'travel.decisions', id: trip }), /Use public transit/);
});

test('a synthetic itinerary survives restart with its bookings, existing records, deadlines, and trip history', async t => {
  const s = await scenario(t);
  const trip = await s.trip();
  const stay = { kind: 'accommodation', title: 'Sample hotel', start: '2027-02-12', end: '2027-02-14', status: 'booked', reference: 'Hotel confirmation folder' };
  const rail = { kind: 'ground_transport', title: 'Airport rail transfer', start: '2027-02-12T13:00', reference: 'Rail map' };
  for (const item of [stay, rail, flight]) assert.match(await s.request('Record ' + item.title, itinerary(trip, item)), /Saved to the local itinerary/u);
  assert.match(await s.request('Repeat the outbound record', itinerary(trip, flight)), /Already in the itinerary/u);
  const storedTrip = (await s.store.read()).trips[0];
  const outbound = storedTrip.items.find(item => item.kind === 'flight');
  assert.match(await s.request('Show that trip', input => {
    assert.equal(input.focus.trip.id, trip);
    assert.equal(input.records.trips[0].items.find(item => item.id === outbound.id).reference, undefined);
    return { actions: [show(trip)], message: null };
  }, { query: 'Singapore' }), /Flights[\s\S]*Outbound flight[\s\S]*Accommodation[\s\S]*Sample hotel[\s\S]*Transportation[\s\S]*Airport rail transfer/u);

  const noteAction = { op: 'note.create', title: 'Morning flights', body: 'Prefer morning flights in this fixture', kind: 'preference', category: null };
  await s.request('Remember morning flights', noteAction, { skills: ['memory'] });
  await s.request('Track sample passport expiry', { op: 'admin.track', kind: 'passport', label: null, due: '2027-12-01', reference: 'Home travel folder', advance_days: null }, { skills: ['administration'] });
  await s.request('Add a packing task', { op: 'task.create', title: 'Pack headphones', due: null, priority: null, category: null, parent: null, repeat: null }, { skills: ['tasks'] });
  const { notes: [note], obligations: [passport], tasks: [packing] } = await s.store.read();
  for (const record of [note.id, passport.id, packing.id]) {
    assert.match(await s.request('Link ' + record, { op: 'travel.link', id: trip, record }), /Linked/u);
  }
  const prepare = { op: 'travel.prepare', id: trip, steps: [
    { title: 'Review official entry guidance', due: null },
    { title: 'Review hotel cancellation deadline', due: '2027-02-09' },
    { title: 'Check in for outbound flight', due: '2027-02-11T18:00' }
  ] };
  assert.match(await s.request('Set custom preparation deadlines', prepare), /Check in for outbound flight · due 2027-02-11 18:00/u);
  assert.match(await s.request('Repeat preparation deadlines', prepare), /already on the checklist/u);
  const checkIn = (await s.store.read()).tasks.find(task => task.title.startsWith('Check in'));
  assert.equal(checkIn.preparation.trip, trip);
  await s.request('Complete check-in', { op: 'task.complete', id: checkIn.id }, { skills: ['tasks'] });
  await s.request('The provider already cancelled my flight', itinerary(trip, { item: outbound.id, status: 'cancelled' }));
  const details = await s.request('Show the full itinerary', show(trip));
  assert.match(details, /cancelled in itinerary · Reference label Airline receipt/u);
  assert.match(details, /Pack headphones[\s\S]*📋 Preparation — 1\/3[\s\S]*2027-02-09[\s\S]*✅ Check in for outbound flight/u);
  assert.match(details, /Linked records[\s\S]*Morning flights[\s\S]*Passport · 2027-12-01/u);
  assert.doesNotMatch(details, /Home travel folder|Prefer morning flights in this fixture/u);
  assert.match(details, /Recent history[\s\S]*Updated flight · Outbound flight · cancelled/u);
  assert.match(await s.request('I finished the sample trip', modify(trip, { status: 'completed' })), /completed/u);
  assert.equal(await s.request('List active trips', list('active')), 'No matching trips.');
  assert.match(await s.request('Show my trip history', list('completed')), /Sample Singapore Weekend.*completed/u);
});

test('legacy state and concurrent writes work, and invalid details leave records untouched', async t => {
  const s = await scenario(t);
  await s.store.change(state => { delete state.trips; });
  assert.equal(await s.request('List old trips', list('all')), 'No matching trips.');
  const result = await Promise.all([s.request('Create a sample trip', create), s.request('Save the sample trip again', create)]);
  assert.equal(result.filter(reply => reply.startsWith('Added trip')).length, 1);
  const [{ id: trip }] = (await s.store.read()).trips;
  assert.match(await s.request('Move the trip to an invalid date', modify(trip, { start: '2027-02-30' })), /calendar date is invalid/u);
  const invalid = { op: 'travel.prepare', id: trip, steps: [{ title: 'Review passport', due: null }, { title: 'Pack', due: '2027-02-30' }] };
  assert.match(await s.request('Create checklist with an invalid deadline', invalid), /calendar date is invalid/u);
  assert.equal((await s.store.read()).tasks.length, 0);
  assert.match(await s.request('Add an invalid stay', itinerary(trip, { kind: 'accommodation', title: 'Synthetic hotel',
    start: '2027-02-12', end: '2027-02-11' })), /end needs to be on or after the start/u);
  assert.match(await s.request('Store a booking locator', itinerary(trip, { ...flight, reference: 'AB12CD' })), /short descriptive label/u);
  assert.equal((await s.store.read()).trips[0].items.length, 0);
  const replies = await Promise.all([s.request('Generate default preparation', { ...invalid, steps: [] }), s.request('Regenerate the defaults', { ...invalid, steps: [] })]);
  assert.equal(replies.filter(reply => reply.startsWith('Added preparation')).length, 1);
  assert.equal((await s.store.read()).tasks.length, 4);
  assert.throws(() => validatePlan({ message: null, actions: [{ ...create, checkout: true }] }, ['travel']), /invalid action/u);
  assert.throws(() => validatePlan({ message: null, actions: [entry] }, ['research']), /invalid action/u);
});

test('trip overview resets the room target and a correction restores the earlier room and its reminder', async t => {
  const s = await scenario(t);
  const trip = await s.trip();
  await s.request('Add Harbor Hotel', itinerary(trip, { kind: 'accommodation', title: 'Harbor Hotel', start: '2027-02-12', end: '2027-02-14',
    details: details({ hotel: 'Harbor Hotel' }) }));
  for (const room of ['Garden Room', 'Family Room']) {
    await s.request('Add ' + room, itinerary(trip, { kind: 'accommodation', status: 'booked', end: '12:00',
      details: details({ hotel: 'Harbor Hotel', room, stay: 'same stay' }) }));
  }
  await s.request('A reminder for the Garden Room', { op: 'travel.reminder', id: trip, kind: 'accommodation', item: 'Garden Room',
    milestone: 'end', lead_minutes: 60, title: null });
  const before = await s.store.read();
  const [stay, garden, family] = before.trips[0].items;
  assert.ok([garden, family].every(room => room.stay === stay.id && room.hotel === stay.hotel));
  await s.request('Show the trip overview', show(trip));
  const ambiguous = await s.request('Change checkout to 11 AM', itinerary(trip, { kind: 'accommodation', item: 'Garden Room', end: '11:00' }));
  assert.match(ambiguous, /Which accommodation\?[\s\S]*Garden Room[\s\S]*Family Room/);
  assert.deepEqual((await s.store.read()).trips[0].items, before.trips[0].items);
  assert.match(await s.agent().reply('Garden Room'), /Garden Room[\s\S]*11:00/);
  const corrected = await s.request('No, I meant Family Room', { op: 'travel.correct', id: null, item: 'Family Room' });
  assert.match(corrected, /Corrected the earlier change[\s\S]*Family Room[\s\S]*11:00/);
  const after = await s.store.read();
  assert.deepEqual(after.trips[0].items[1], garden);
  assert.equal(after.trips[0].items[2].end, '2027-02-14T11:00');
  assert.deepEqual(after.reminders, before.reminders);
  await s.request('Add Juniper Lodge', itinerary(trip, { kind: 'accommodation', title: 'Juniper Lodge', start: '2027-02-18', end: '2027-02-20',
    details: details({ hotel: 'Juniper Lodge' }) }));
  assert.match(await s.request('Move Harbor checkout', itinerary(trip, { kind: 'accommodation', item: stay.id, title: 'Harbor Hotel', end: '10:45',
    details: details({ hotel: 'Harbor Hotel' }) })), /Which accommodation\?/);
  assert.match(await s.agent().reply('1'), /Harbor Hotel[\s\S]*10:45/);
  assert.match(await s.request('I meant Juniper Lodge', { op: 'travel.correct', id: null, item: 'Juniper Lodge' }), /Juniper Lodge[\s\S]*2027-02-20 10:45/);
  const final = (await s.store.read()).trips[0];
  assert.equal(final.items.at(-1).hotel, final.hotels.find(hotel => hotel.title === 'Juniper Lodge').id);
  assert.deepEqual(final.items[0], stay);
});

test('check-in deadlines use ordinary tasks and the existing private reminder scheduler', async t => {
  const s = await scenario(t);
  const trip = await s.trip();
  await s.request('Make check-in task due on February 11 at 18:00', { op: 'travel.prepare', id: trip,
    steps: [{ title: 'Check in for outbound flight', due: '2027-02-11T18:00' }] });
  const [task] = (await s.store.read()).tasks;
  await s.store.change(state => { state.settings.destination = telegram; });
  assert.match(await s.request('Remind me that day at noon', { op: 'reminder.create', title: 'Flight check in', when: '2027-02-11T12:00',
    repeat: null, advance_days: null, task: task.id }, { skills: ['reminders'] }), /Scheduled reminder/u);
  s.setTime('2027-02-11T05:00:00.000Z');
  const delivered = [];
  await s.scheduler(message => delivered.push(message)).tick();
  await s.scheduler(message => delivered.push(message)).tick();
  assert.equal(delivered.length, 1);
  assert.match(delivered[0], /Flight check in/u);
});

test('destination-local itinerary changes keep stable items and recalculate private notifications', async t => {
  const s = await scenario(t);
  const trip = await s.trip();
  const hotel = (room, start, end) => itinerary(trip, { kind: 'accommodation', start, end, status: 'booked',
    details: details({ hotel: 'Fictional Hotel', room, start_timezone: 'Asia/Singapore' }) });
  await s.request('Book the recorded twin room', hotel('Twin room', '2027-02-12', '2027-02-14'));
  await s.request('Record another suite at the same hotel', hotel('Suite', '2027-02-12', '2027-02-14T13:00'));
  assert.match(await s.request('Record the same suite again', hotel('Suite', '2027-02-12', '2027-02-14T13:00')), /Already in the itinerary/u);
  const firstRead = (await s.store.read()).trips[0];
  assert.equal(firstRead.hotels.length, 1);
  assert.equal(firstRead.items.length, 2);
  assert.deepEqual(firstRead.items.map(item => item.hotel), [firstRead.hotels[0].id, firstRead.hotels[0].id]);
  await s.request('Show my trip', show(trip));
  assert.match(await s.request('Change checkout to ten', itinerary(trip, { item: 'checkout', kind: 'accommodation', end: '10:00' })),
    /Which accommodation\?[\s\S]*Twin room[\s\S]*Suite/u);
  assert.match(await s.agent().reply('Twin room'), /Checkout 2027-02-14 10:00 · Asia\/Singapore/u);
  const reminder = { op: 'travel.reminder', id: trip, item: 'Twin room', kind: 'accommodation', milestone: 'end', lead_minutes: 120, title: null };
  assert.match(await s.request('Remind me two hours before the twin checkout', reminder), /Scheduled reminder[\s\S]*2027-02-14 07:00/u);
  assert.match(await s.request('Move twin room checkout to eleven', itinerary(trip, { item: 'Twin room', end: '11:00' })), /Updated 1 linked reminder/u);
  const changed = await s.store.read();
  assert.equal(changed.trips[0].items[0].id, firstRead.items[0].id);
  assert.equal(changed.trips[0].items[1].end, firstRead.items[1].end);
  assert.equal(changed.reminders[0].nextAt, '2027-02-14T01:00:00.000Z');
  assert.match(await s.request('Undo the checkout change', { op: 'checklist.undo' }, { skills: ['checklists'] }), /Undid the last trip change/u);
  assert.equal((await s.store.read()).reminders[0].nextAt, '2027-02-14T00:00:00.000Z');
  await s.request('Change twin checkout to eleven after all', itinerary(trip, { item: 'Twin room', end: '11:00' }));
  await s.request('Record another hotel after the twin stay', itinerary(trip, { kind: 'accommodation', start: '2027-02-14', end: '2027-02-15',
    status: 'booked', details: details({ hotel: 'Sample Lodge' }) }));
  const withSecondHotel = (await s.store.read()).trips[0];
  assert.equal(withSecondHotel.hotels.length, 2);
  assert.notEqual(withSecondHotel.items[2].hotel, withSecondHotel.items[0].hotel);
  assert.match(await s.request('Leave the suite reminder waiting for time', { ...reminder, item: 'Suite', milestone: 'start' }), /time is still unknown/u);
  await s.store.change(state => { state.settings.destination = telegram; });
  s.setTime('2027-02-14T01:00:00.000Z');
  const delivered = [];
  await s.scheduler(message => delivered.push(message)).tick();
  await s.scheduler(message => delivered.push(message)).tick();
  assert.deepEqual(delivered.map(message => message.includes('Twin room')), [true]);
});

test('flight direction and activities support partial dates and approximate time without duplicate itinerary entries', async t => {
  const s = await scenario(t);
  const trip = await s.trip();
  await s.request('Record flight SG 101 back from Singapore', itinerary(trip, { kind: 'flight', start: '2027-02-14T23:30', end: '2027-02-14T23:50',
    details: details({ direction: 'return', flight_number: 'SG 101', from: 'SIN', to: 'BKK', start_timezone: 'Asia/Singapore' }) }));
  assert.match(await s.request('Return flight moved to the fifteenth', itinerary(trip, { item: 'return flight', kind: 'flight', start: '2027-02-15' })),
    /Departure · 2027-02-14 23:30 → 2027-02-15 23:30/u);
  await s.request('Visit the Sample Museum Thursday afternoon', itinerary(trip, { kind: 'activity', title: 'Sample Museum', start: '2027-02-11',
    details: details({ period: 'afternoon' }) }));
  const [saved] = (await s.store.read()).trips;
  assert.equal(saved.items.length, 2);
  assert.equal(saved.items[0].end, '2027-02-15T23:50');
  assert.equal(saved.items[0].flight_number, 'SG101');
  assert.deepEqual(travelMilestones(saved, saved.items[1]).map(({ when, at, period }) => ({ when, at, period })),
    [{ when: '2027-02-11', at: null, period: 'afternoon' }]);
  assert.throws(() => travelInstant('2027-11-07T01:30', 'America/New_York'), /ambiguous or unavailable/u);
  assert.equal(travelInstant('2027-11-07T01:30', '-04:00'), '2027-11-07T05:30:00.000Z');
});

test('travel research has bounded provider coverage and accepts entry evidence only from configured government pages', async t => {
  const s = await scenario(t);
  const report = 'Synthetic entry guidance applies according to the travel document and visitor profile.';
  s.setRead(url => {
    if (url.href === checker) return { url: 'https://example.net/untrusted', type: 'text/plain', body: 'Unverified conflicting entry guidance.' };
    return { url: url.href, type: 'text/plain', body: report };
  });
  s.setAnalysis(input => {
    assert.deepEqual(Object.keys(input).sort(), ['mode', 'pages', 'topic', 'window']);
    assert.equal(input.mode, 'travel_requirements');
    assert.equal(input.topic, 'Singapore');
    assert.deepEqual(input.pages, [{ id: 'S1', text: report }]);
    return { findings: [evidence('S1', report), evidence('S1', 'Fabricated universal entry requirement.'), evidence('S2', report)] };
  });
  const details = await s.request('Research entry requirements for Singapore', entry);
  assert.match(details, /Official entry guidance · Singapore[\s\S]*Synthetic entry guidance[\s\S]*Read 1 public page\(s\) on 2026-12-07[\s\S]*1 source\(s\) were unavailable[\s\S]*Eligibility is unverified/u);
  assert.ok(details.includes(advisory));
  assert.doesNotMatch(details, /Fabricated|untrusted/u);
  assert.deepEqual(s.sourceCalls.map(call => call.url), [advisory, checker]);
  assert.ok(s.sourceCalls.every(call => !call.types.includes('application/json')));
  assert.match(await s.request('Research entry requirements for France', { ...entry, topic: 'France' }), /configured for Singapore and Japan/u);
  assert.match(await s.request('Research requirements for Singapore https://example.net/entry', { ...entry, urls: ['https://example.net/entry'] }), /configured government pages/u);
  assert.equal(s.sourceCalls.length, 2);

  s.setRead(() => { throw new Error('Synthetic outage'); });
  const unavailable = await s.request('Read the entry requirements for Singapore again', entry);
  assert.match(unavailable, /No public page was verified as read[\s\S]*2 source\(s\) were unavailable[\s\S]*Official pages/u);
  assert.ok(unavailable.includes(checker));

  s.setRead(url => ({ url: url.href, type: 'text/plain', body: 'Synthetic service details are published here.' }));
  s.setAnalysis(({ mode, pages }) => {
    assert.equal(mode, 'travel_public');
    return { findings: pages.map(page => evidence(page.id, page.text)) };
  });
  for (const [kind, pathname] of Object.entries({ flight: 'routes', accommodation: 'hotel', ground_transport: 'rail' })) {
    const url = 'https://example.com/' + pathname;
    const details = await s.request('Research Sample City using ' + url, { ...entry, kind, topic: 'Sample City', urls: [url] });
    assert.match(details, /Public travel options[\s\S]*Synthetic service details[\s\S]*Fare quotes, live availability, and schedule or booking changes are unverified/u);
    assert.ok(details.includes(url));
  }
  const flightResearch = { ...entry, kind: 'flight', topic: 'Sample City' };
  assert.match(await s.request('Research Sample City', flightResearch), /Supply up to three exact public provider pages/u);
  for (const privatePage of ['https://example.com/manage-booking', 'https://example.com/cancel%2Dbooking']) {
    assert.match(await s.request('Research Sample City ' + privatePage, { ...flightResearch, urls: [privatePage] }), /Keep booking portals and private links/u);
  }
  assert.match(await s.request('Research Sample City then send me the itinerary', () => ({ message: null, actions: [flightResearch, list('active')] })), /separately/u);
  assert.equal(s.sourceCalls.length, 7);
  assert.equal((await s.store.read()).trips.length, 0);
});

test('booking, cancellation and spending approvals are immediate, single-use and origin-bound without provider operations', async t => {
  const s = await scenario(t);
  const trip = await s.trip();
  await s.request('Save the booked flight', itinerary(trip, flight));
  await s.request('Save a hotel option', itinerary(trip, { kind: 'accommodation', title: 'Sample hotel' }));
  const [{ items: [booked, planned] }] = (await s.store.read()).trips;
  const request = (kind, item) => ({ op: 'travel.request', id: trip, item, kind, details: 'Synthetic provider terms', amount: 'SGD 120.00' });
  assert.match(await s.request('Spend on the hotel with an unknown amount', { ...request('spend', planned.id), amount: null }), /amount and currency/u);
  const preview = await s.request('Book the sample hotel', request('book', planned.id), { origin: telegram });
  assert.match(preview, /Book Sample hotel.*SGD 120\.00.*Provider actions are unavailable/u);
  assert.match(await s.agent().reply(code(preview), whatsapp), /no matching active confirmation/u);
  assert.match(await s.agent().reply(code(preview), telegram), /Recorded your approval locally\. No booking, cancellation, or payment was performed/u);
  assert.match(await s.agent().reply(code(preview), telegram), /no matching active confirmation/u);
  const cancel = () => s.request('Cancel the booked outbound', request('cancel', booked.id), { origin: telegram });
  const cancelPreview = await cancel();
  await s.agent().reply(' '.repeat(10), telegram);
  assert.match(await s.agent().reply(code(cancelPreview), telegram), /no matching active confirmation/u);
  const stale = await cancel();
  await s.request('Correct the outbound time', itinerary(trip, { item: booked.id, start: '2027-02-12T09:30' }));
  assert.match(await s.agent().reply(code(stale), telegram), /preview is out of date/u);
  const current = await cancel();
  assert.match(await s.agent().reply(code(current), telegram), /Recorded your approval locally/u);
  const spend = () => s.request('Spend SGD 120 on the sample hotel', request('spend', planned.id), { origin: telegram });
  const elapsed = await spend();
  s.setTime('2026-12-07T02:10:00.000Z');
  assert.match(await s.agent().reply(code(elapsed), telegram), /no matching active confirmation/u);
  assert.match(await s.agent().reply(code(await spend()), telegram), /Recorded your approval locally/u);
  assert.equal(s.sourceCalls.length, 0);
  const state = await s.store.read();
  assert.deepEqual(state.trips[0].items.map(item => item.status), ['booked', 'planned']);
  assert.deepEqual(state.history.filter(item => item.outcome === 'approved').map(item => item.action), ['travel.request.book', 'travel.request.cancel', 'travel.request.spend']);
  assert.match(await s.request('Show recorded trip approvals', show(trip)), /Approved spend request.*provider action unavailable/u);
});

test('a travel preview still being prepared cannot overtake a newer turn in its conversation', async t => {
  const s = await scenario(t);
  const trip = await s.trip();
  await s.request('Save a hotel option', itinerary(trip, { kind: 'accommodation', title: 'Sample hotel' }));
  const [{ items: [stay] }] = (await s.store.read()).trips;
  const entered = Promise.withResolvers();
  const resume = Promise.withResolvers();
  const pending = s.request('Book the hotel slowly', async () => {
    entered.resolve();
    await resume.promise;
    return { message: null, actions: [{ op: 'travel.request', id: trip, item: stay.id, kind: 'book', details: 'Synthetic terms', amount: null }] };
  }, { origin: telegram });
  await entered.promise;
  try {
    assert.match(await s.request('Inspect the itinerary instead', show(trip), { origin: telegram }), /Sample hotel/u);
  } finally { resume.resolve(); }
  assert.match(await pending, /A newer request replaced this preview/u);
  assert.equal(Object.keys((await s.store.read()).confirmations).length, 0);
});
