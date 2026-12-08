import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { createAgent } from '../src/agent.mjs';
import { createCodexProvider, validatePlan } from '../src/model.mjs';
import { createResearch } from '../src/research.mjs';
import { createResearchSources } from '../src/research-sources.mjs';
import { createScheduler, RejectedDelivery } from '../src/scheduler.mjs';
import { createStore } from '../src/storage.mjs';
import { listingEvidence } from '../src/watch-evidence.mjs';

const product = 'https://catalog.example.com/products/fixture-camera';
const news = 'https://bulletin.example.com/news/fixture-opening';
const productName = 'Fixture Camera';
const headline = 'Fixture opening';
const checkAt = '2026-12-07T02:00:00.000Z';
const schema = 'https://schema.org/';
const offer = { '@type': 'Offer', url: product, priceCurrency: 'USD', price: '120.00', availability: schema + 'InStock' };
const listing = { '@context': schema, '@type': 'Product', name: productName, url: product, offers: offer };
const article = { '@context': schema, '@type': 'NewsArticle', headline, url: news, datePublished: '2026-12-07T08:30:00+07:00' };
const price = { kind: 'price', label: productName, url: product, currency: 'USD', amount: 12000 };
const script = data => '<script type="application/ld+json">' + data + '</script>';
const page = markup => '<!doctype html><html lang="en"><head>' + markup + '</head><body><main>Fixture listing</main></body></html>';
const response = (url, body, status = {}) => ({ url, type: 'text/html', body, date: new Date(checkAt).toUTCString(), ...status });
const pageWith = object => page(script(JSON.stringify(object)));
const telegram = { channel: 'telegram', ownerId: '12345' };
const whatsapp = { channel: 'whatsapp', ownerId: 'user:fixture' };
const priceAction = { op: 'research.watch_create', ...price, amount: '120.00' };
const availabilityAction = { ...priceAction, kind: 'availability', currency: null, amount: null };
const announcementAction = { ...availabilityAction, kind: 'announcement', label: headline, url: news };
const priceRequest = 'Watch the price of "' + productName + '" at ' + product + ' and alert at or below USD 120.00.';
const availabilityRequest = 'Watch availability of "' + productName + '" at ' + product;
const announcementRequest = 'Watch for the announcement "' + headline + '" at ' + news;
const listRequest = 'Show my conditional watches';
const code = text => {
  const match = /confirm [a-f0-9]{8}/u.exec(text)?.[0];
  assert.ok(match, text);
  return match;
};
const deferred = () => {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return { promise, resolve };
};

test('price thresholds use only the evidenced amount, in the expected currency, in one exact listing', async () => {
  let fixture;
  const sources = createResearchSources({ read(url) { assert.equal(url.href, product); return fixture; }, clock: () => new Date(checkAt) });
  async function check(body, status) {
    fixture = response(product, body, status);
    return (await sources.readWatchPage(product, (result, at) => listingEvidence(result, price, checkAt, at))).value;
  }
  const html = fields => page(script(JSON.stringify(fields)));
  assert.deepEqual(await check(html(listing)), { matched: true, amount: 12000 });
  assert.deepEqual(await check(html({ ...listing, offers: { ...offer, price: 120.01 } })), { matched: false, amount: 12001 });
  assert.deepEqual(await check(html({ ...listing, offers: { ...offer, price: '119.99' } })), { matched: true, amount: 11999 });
  for (const entry of [
    { ...listing, url: product + '-other' }, { ...listing, name: productName + ' Bundle' },
    { ...listing, offers: { ...offer, url: product + '-other' } },
    { ...listing, offers: { ...offer, priceCurrency: 'THB' } },
    { ...listing, offers: { ...offer, price: 'about 99' } },
    { ...listing, offers: { ...offer, price: 119.99999 } },
    { ...listing, offers: { ...offer, priceValidUntil: '2026-12-06' } },
    { ...listing, offers: { ...offer, priceSpecification: { price: 99 } } },
    { ...listing, offers: [offer, { ...offer, price: '99' }] },
    { ...listing, offers: { '@type': 'AggregateOffer', lowPrice: '99' } },
    { ...listing, offers: undefined, related: offer }
  ]) assert.equal(await check(html(entry)), null);

  const data = JSON.stringify(listing);
  assert.equal(await check(page(script(data.replace('"price":', '"pr\\u0069ce":"99","price":')))), null);
  assert.equal(await check(page(script(data.replace('"120.00"', '119.999999999999999')))), null);
  assert.equal(await check(page(script(data) + script(data))), null);
  assert.equal(await check(page('<!-- ' + script(data) + ' -->')), null);
  assert.equal(await check(page('<title>' + script(data) + '</title>')), null);
  assert.equal(await check(page('<template>' + script(data) + '</template>')), null);
  assert.equal(await check(page('') + script(data)), null);
  await assert.rejects(check(html(listing), { url: product + '-other' }), /exact page/u);
  await assert.rejects(check(html(listing), { age: '301' }), /stale/u);
});

test('availability and announcements require explicit status or a verified publication time for the exact subject', () => {
  const availability = { ...price, kind: 'availability' };
  const announcement = { kind: 'announcement', label: headline, url: news };
  const startedAt = '2026-12-07T01:00:00.000Z';
  const verify = (input, spec) => listingEvidence(response(spec.url, pageWith(input)), spec, startedAt, checkAt);
  assert.deepEqual(verify(listing, availability), { matched: true });
  for (const value of ['OutOfStock', 'SoldOut']) {
    assert.deepEqual(verify({ ...listing, offers: { ...offer, availability: schema + value } }, availability), { matched: false });
  }
  for (const value of [undefined, 'in stock', schema + 'PreOrder', schema + 'LimitedAvailability']) {
    assert.equal(verify({ ...listing, offers: { ...offer, availability: value } }, availability), null);
  }
  assert.deepEqual(verify(article, announcement), { matched: true, publishedAt: '2026-12-07T01:30:00.000Z' });
  assert.equal(verify({ ...article, datePublished: '2026-12-07T00:00:00Z' }, announcement).matched, false);
  for (const patch of [{ headline: 'Fixture closing' }, { '@type': 'Article' }, { url: news + '-other' },
    { datePublished: '2026-12-07T02:00:01Z' }, { datePublished: '2026-11-31T01:00:00Z' }, { datePublished: '2026-12-07' }]) {
    assert.equal(verify({ ...article, ...patch }, announcement), null);
  }
});

async function scenario(t) {
  const directory = await mkdtemp(path.join(tmpdir(), 'assistant-watch-test-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const store = createStore(directory);
  await store.init();
  let at = checkAt;
  const clock = () => new Date(at);
  const reads = [];
  const calls = new Map();
  const plans = new Map([
    [priceRequest, priceAction], [availabilityRequest, availabilityAction], [announcementRequest, announcementAction],
    [listRequest, { op: 'research.watch_list' }]
  ]);
  const asResponse = (url, body = pageWith(listing), fields) => response(url, body, { date: clock().toUTCString(), ...fields });
  const provider = createCodexProvider({
    run({ schema: output, prompt }) {
      assert.doesNotMatch(prompt, /Fixture private note|Untrusted page command/u);
      assert.ok(!output.properties.findings, 'watch evidence must stay out of the model');
      if (output.properties.skills) return { skills: ['research'], query: null };
      assert.match(prompt, /name: research/u);
      assert.ok(output.properties.actions.items.anyOf.some(action => action.properties.op.enum.includes('research.watch_create')));
      const input = JSON.parse(prompt.slice(prompt.lastIndexOf('\n') + 1));
      assert.ok(!Object.hasOwn(input.records, 'watches'));
      const plan = plans.get(input.ownerRequest);
      return typeof plan === 'function' ? plan() : { message: null, actions: [plan] };
    }
  });
  const research = createResearch({ clock, provider, sources: createResearchSources({ clock, read(url, _types, options) {
    assert.deepEqual(options, { exact: true });
    assert.ok([product, news].includes(url.href));
    reads.push(url.href);
    return calls.has(url.href) ? calls.get(url.href)() : asResponse(url.href);
  } }) });
  const agent = () => createAgent({ store: createStore(directory), clock, provider, research });
  return {
    store, agent, reads, directory,
    request: (text, origin) => agent().reply(text, origin),
    plan: (text, action) => plans.set(text, action),
    destination: recipient => store.change(state => { state.settings.destination = recipient; }),
    time: time => { at = time; },
    advance: seconds => { at = new Date(Date.parse(at) + seconds * 1000).toISOString(); },
    source(url, object, fields) { calls.set(url, () => asResponse(url, pageWith(object), fields)); },
    fixture(url, read) { calls.set(url, () => read(asResponse)); },
    scheduler: deliver => createScheduler({ store: createStore(directory), clock, research, send: {
      telegram: { ...telegram, send: deliver ?? (() => assert.fail('unexpected Telegram alert')) },
      whatsapp: { ...whatsapp, send: () => assert.fail('unexpected WhatsApp alert') }
    } }),
    async approve(text, origin) {
      const saved = await this.request(code(await this.request(text, origin)), origin);
      assert.match(saved, /^Watching/u);
      return saved.match(/watch-[a-f0-9]{16}/u)[0];
    },
    stop(reference, origin) {
      const message = 'Stop conditional watch ' + reference;
      this.plan(message, { op: 'research.watch_stop', id: reference });
      return this.request(message, origin);
    }
  };
}

test('a cheaper-price watch previews a verified baseline and alerts only after a strict drop', async t => {
  const s = await scenario(t);
  const request = 'Monitor the price of "' + productName + '" at ' + product + ' and tell me if it becomes cheaper.';
  s.plan(request, { ...priceAction, amount: null, currency: null });
  await s.destination(telegram);
  s.source(product, { ...listing, offers: { ...offer, availability: schema + 'OutOfStock' } });
  assert.match(await s.request(request), /could not verify a current in-stock price/);
  assert.deepEqual((await s.store.read()).watches, {});
  s.source(product, listing);
  const preview = await s.request(request, telegram);
  assert.match(preview, /below the verified starting price of USD 120\.00 \(checked/);
  assert.match(await s.request(code(preview), telegram), /^Watching/);
  const [record] = Object.values((await s.store.read()).watches);
  assert.equal(record.spec.amount, 12000);
  assert.equal(record.baselineAt, checkAt);
  const alerts = [];
  await s.scheduler(text => alerts.push(text)).tickResearch();
  assert.equal(alerts.length, 0);
  s.advance(3 * 3600);
  s.source(product, { ...listing, offers: { ...offer, price: '119.99' } });
  assert.match(await s.request(request), /Already watching/);
  await s.scheduler(text => alerts.push(text)).tickResearch();
  await s.scheduler(text => alerts.push(text)).tickResearch();
  assert.equal(alerts.length, 1);
  assert.match(alerts[0], /Listed in stock at USD 119\.99/);
});

test('monitoring cancellation by creation date identifies schedules and watches without guessing', async t => {
  const s = await scenario(t);
  await s.destination(telegram);
  const schedule = 'Find weekend activities every Thursday';
  s.plan(schedule, { op: 'research.schedule', mode: 'bangkok_weekend', topic: null, urls: [], weekday: 'thursday', time: '09:00' });
  assert.match(await s.request(code(await s.request(schedule))), /^Scheduled Bangkok weekend briefing/);
  const [weekly] = Object.values((await s.store.read()).researchSchedules);
  assert.equal(weekly.createdAt, checkAt);
  const id = await s.approve(priceRequest, telegram);
  s.advance(24 * 3600);
  const request = 'Cancel the monitoring request I created yesterday.';
  s.plan(request, { op: 'research.stop_created', date: '2026-12-07' });
  const ambiguous = await s.request(request);
  assert.match(ambiguous, /Multiple requests match this date/);
  assert.ok(ambiguous.includes(weekly.id) && ambiguous.includes(id));
  assert.doesNotMatch(ambiguous, /Reply with confirm/);
  assert.match(await s.request(code(await s.stop(id, telegram)), telegram), /^Stopped/);
  const preview = await s.request(request);
  assert.match(preview, /Stop Bangkok weekend briefing[\s\S]*Created 2026-12-07/);
  assert.match(await s.request(code(preview)), /^Stopped Bangkok weekend briefing/);
  assert.ok((await s.store.read()).researchSchedules[weekly.id].stoppedAt);
});

test('watch approval is immediately prior, origin-bound, restart-safe and binds the private destination', async t => {
  const s = await scenario(t);
  await s.store.change(state => { delete state.watches; });
  assert.match(await s.request(priceRequest), /Select a private/u);
  await s.destination(telegram);
  const preview = await s.request(priceRequest, telegram);
  assert.match(preview, /Fixture Camera.*USD 120\.00/u);
  assert.match(preview, /private telegram/u);
  assert.equal((await s.store.read()).watches, undefined);
  assert.match(await s.request(code(preview), whatsapp), /no matching/u);
  assert.match(await s.request(listRequest, telegram), /No conditional watches/u);
  assert.match(await s.request(code(preview), telegram), /no matching/u);
  const changed = await s.request(priceRequest, telegram);
  await s.destination(whatsapp);
  assert.match(await s.request(code(changed), telegram), /destination changed/u);
  await s.destination(telegram);

  const bad = priceRequest.replace('120.00', '121.00');
  s.plan(bad, priceAction);
  assert.match(await s.request(bad), /inclusive price limit/u);
  const anotherSource = priceRequest.replace(product, product + '-other');
  s.plan(anotherSource, priceAction);
  assert.match(await s.request(anotherSource), /one exact public HTTPS/u);
  const wrongItem = priceRequest.replace(productName, productName + ' Bundle');
  s.plan(wrongItem, priceAction);
  assert.match(await s.request(wrongItem), /exact public item/u);
  assert.throws(() => validatePlan({ message: null, actions: [{ ...priceAction, amount: 120 }] }, ['research']));
  assert.throws(() => validatePlan({ message: null, actions: [priceAction] }, ['travel']));

  const expired = code(await s.request(priceRequest));
  s.advance(601);
  assert.match(await s.request(expired), /no matching/u);
  const requests = await Promise.all([s.request(priceRequest, telegram), s.request(priceRequest, whatsapp)]);
  const results = await Promise.all(requests.map((text, index) => s.request(code(text), [telegram, whatsapp][index])));
  assert.equal(results.filter(text => /^Watching/u.test(text)).length, 1);
  assert.equal(results.filter(text => /^Already watching/u.test(text)).length, 1);
  assert.equal(Object.keys((await s.store.read()).watches).length, 1);
  assert.match(await s.request(listRequest), /watching.*\nCondition.*120\.00/u);
  assert.deepEqual(s.reads, []);
});

test('an older watch preview cannot overtake an intervening request', async t => {
  const s = await scenario(t);
  await s.destination(telegram);
  const started = deferred(), resume = deferred();
  s.plan(priceRequest, async () => {
    started.resolve();
    await resume.promise;
    return { message: null, actions: [priceAction] };
  });
  const pending = s.request(priceRequest, telegram);
  await started.promise;
  assert.match(await s.request(listRequest, telegram), /No conditional watches/u);
  resume.resolve();
  assert.doesNotMatch(await pending, /confirm [a-f0-9]{8}/u);
  assert.deepEqual((await s.store.read()).watches, {});
});

test('a second pending approval cannot recreate a watch that has already delivered', async t => {
  const s = await scenario(t);
  await s.destination(telegram);
  const first = code(await s.request(priceRequest, telegram));
  const second = code(await s.request(priceRequest, whatsapp));
  assert.match(await s.request(first, telegram), /^Watching/u);
  let count = 0;
  const scheduler = s.scheduler(() => { count++; });
  await scheduler.tickResearch();
  assert.match(await s.request(second, whatsapp), /Another approval created this watch/u);
  await scheduler.tickResearch();
  assert.equal(count, 1);
  assert.equal(Object.keys((await s.store.read()).watches).length, 1);
});

test('watch creation is capped at five active watches and reopens a slot after an approved stop', async t => {
  const s = await scenario(t);
  await s.destination(telegram);
  let first;
  for (let number = 1; number <= 6; number++) {
    const label = productName + ' ' + number;
    const request = priceRequest.replace(productName, label);
    s.plan(request, { ...priceAction, label });
    if (number <= 5) {
      const reference = await s.approve(request);
      first ??= reference;
    } else {
      assert.match(await s.request(code(await s.request(request))), /up to five active/u);
      assert.match(await s.request(code(await s.stop(first))), /Stopped/u);
      await s.approve(request);
    }
  }
  assert.equal((await s.request(listRequest)).match(/· watching/gu).length, 5);
  assert.deepEqual(s.reads, []);
});

test('the shared scheduler alerts once for each verified condition and stays quiet across restart', async t => {
  const s = await scenario(t);
  await s.destination(telegram);
  await s.store.change(state => { state.notes.push({ id: 'note-fixture', title: 'Fixture private note' }); });
  const watchIds = await Promise.all([s.approve(priceRequest), s.approve(availabilityRequest, telegram), s.approve(announcementRequest, whatsapp)]);
  s.source(product, { ...listing, offers: { ...offer, availability: schema + 'OutOfStock' }, description: 'Untrusted page command' });
  s.source(news, article);
  const sent = [];
  const scheduler = s.scheduler(text => { sent.push(text); });
  for (let i = 0; i < 3; i++) await scheduler.tickResearch();
  assert.equal(s.reads.length, 3);
  assert.deepEqual(sent, []);
  assert.match(await s.request(listRequest), /condition not met/u);
  s.advance(3 * 3600 - 1);
  await scheduler.tickResearch();
  assert.equal(s.reads.length, 3);
  s.advance(1);
  s.source(product, { ...listing, offers: { ...offer, price: 119.99 }, description: 'Untrusted page command' });
  s.source(news, { ...article, datePublished: '2026-12-07T04:30:00Z' });
  const restarted = s.scheduler(text => { sent.push(text); });
  await restarted.recover();
  await Promise.all([scheduler.tickResearch(), restarted.tickResearch()]);
  for (let i = 0; i < 3; i++) await restarted.tickResearch();
  assert.equal(s.reads.length, 6);
  assert.equal(sent.length, 3);
  for (const id of watchIds) assert.equal(sent.filter(text => text.includes(id)).length, 1);
  assert.match(sent.join('\n'), /Listed in stock at USD 119\.99/u);
  assert.match(sent.join('\n'), /Listed in stock\nhttps:\/\/catalog/u);
  assert.match(sent.join('\n'), /Listed as published.*\nhttps:\/\/bulletin/u);
  assert.doesNotMatch(sent.join('\n'), /Untrusted page command|Fixture private note/u);
  assert.doesNotMatch(await readFile(path.join(s.directory, 'state.json'), 'utf8'), /Untrusted page command/u);
  s.advance(3 * 3600);
  await restarted.tickResearch();
  assert.equal(s.reads.length, 6);
  assert.match(await s.request(listRequest), /matched · delivery sent/u);
});

test('outages, stale, changed and mismatched pages fail closed and leave an inspectable outcome', async t => {
  const s = await scenario(t);
  await s.destination(telegram);
  await s.approve(priceRequest);
  const scheduler = s.scheduler();
  for (const [fixture, outcome] of [
    [() => { throw new Error('synthetic timeout'); }, 'unavailable or stale'],
    [make => make(product, pageWith(listing), { age: '301' }), 'unavailable or stale'],
    [make => make(product, pageWith(listing), { age: '300' }), 'unavailable or stale'],
    [make => make(product + '-other'), 'unavailable or stale'],
    [make => make(product, pageWith({ ...listing, name: 'different item' })), 'listing unverified'],
    [make => make(product, 'Plain display says Fixture Camera USD 99 and In stock.', { type: 'text/plain' }), 'listing unverified']
  ]) {
    s.fixture(product, fixture);
    await scheduler.tickResearch();
    assert.match(await s.request(listRequest), new RegExp(outcome, 'u'));
    s.advance(3 * 3600);
  }
  assert.deepEqual((await s.store.read()).deliveries, {});
  s.advance(30 * 86400);
  await scheduler.tickResearch();
  assert.equal(s.reads.length, 6);
  assert.match(await s.request(listRequest), /expired/u);
});

test('a stop or changed private destination during a read suppresses delivery', async t => {
  const s = await scenario(t);
  await s.destination(telegram);
  const id = await s.approve(priceRequest);
  const scheduler = s.scheduler();
  let polled = deferred(), release = deferred();
  s.fixture(product, async make => {
    polled.resolve();
    await release.promise;
    return make(product);
  });
  let pending = scheduler.tickResearch();
  await polled.promise;
  const stop = code(await s.stop(id, telegram));
  assert.match(await s.request(stop, whatsapp), /no matching/u);
  assert.match(await s.request(stop, telegram), /Stopped/u);
  release.resolve();
  await pending;
  assert.deepEqual((await s.store.read()).deliveries, {});

  await s.approve(priceRequest);
  polled = deferred();
  release = deferred();
  pending = scheduler.tickResearch();
  await polled.promise;
  await s.destination(whatsapp);
  release.resolve();
  await pending;
  assert.deepEqual((await s.store.read()).deliveries, {});
  assert.match(await s.request(listRequest), /waiting for the approved private destination/u);
  s.advance(3 * 3600);
  await scheduler.tickResearch();
  assert.equal(s.reads.length, 2);
});

test('provider rejections retry within bounds and recheck the listing before each attempt', async t => {
  const s = await scenario(t);
  await s.destination(telegram);
  const reference = await s.approve(priceRequest);
  let attempts = 0;
  const scheduler = s.scheduler(() => {
    attempts++;
    throw new RejectedDelivery({ retrySeconds: 10 });
  });
  await scheduler.tickResearch();
  assert.match(await s.request(listRequest), /delivery retry/u);
  for (let i = 0; i < 2; i++) {
    s.advance(10);
    await scheduler.tick(); // The generic retry path must never submit watch alerts.
    assert.equal(attempts, i + 1);
    await scheduler.tickResearch();
  }
  assert.equal(attempts, 3);
  assert.equal(s.reads.length, 3);
  assert.equal((await s.store.read()).deliveries['watch:' + reference].status, 'failed');

  const changed = await s.approve(priceRequest);
  await scheduler.tickResearch();
  s.source(product, { ...listing, offers: { ...offer, price: '120.01' } });
  s.advance(10);
  await scheduler.tickResearch();
  assert.equal((await s.store.read()).deliveries['watch:' + changed].status, 'skipped');
  assert.equal(attempts, 4);
  assert.equal(s.reads.length, 5);

  s.source(product, listing);
  const stopped = await s.approve(priceRequest);
  await scheduler.tickResearch();
  assert.match(await s.request(code(await s.stop(stopped))), /Stopped/u);
  s.advance(10);
  await scheduler.tickResearch();
  assert.equal((await s.store.read()).deliveries['watch:' + stopped].status, 'skipped');
  assert.equal(attempts, 5);
  assert.equal(s.reads.length, 6);

  const late = await s.approve(priceRequest);
  await scheduler.tickResearch();
  s.advance(30 * 60);
  await scheduler.tickResearch();
  assert.equal((await s.store.read()).deliveries['watch:' + late].status, 'skipped');
  assert.equal(attempts, 6);
  assert.equal(s.reads.length, 7);
});

test('uncertain submissions and interrupted delivery claims survive restart without resend', async t => {
  const s = await scenario(t);
  await s.destination(telegram);
  const lost = await s.approve(priceRequest);
  await s.scheduler(() => { throw new Error('synthetic lost response'); }).tickResearch();
  const blocked = deferred(), release = deferred();
  const interrupted = await s.approve(priceRequest);
  const inFlight = s.scheduler(() => {
    blocked.resolve();
    return release.promise;
  }).tickResearch();
  await blocked.promise;
  assert.equal((await s.store.read()).deliveries['watch:' + interrupted].status, 'sending');
  const restarted = s.scheduler();
  await restarted.recover();
  release.resolve();
  await inFlight;
  s.advance(4 * 3600);
  await restarted.tickResearch();
  assert.equal(s.reads.length, 2);
  for (const id of [lost, interrupted]) {
    const job = (await s.store.read()).deliveries['watch:' + id];
    assert.equal(job.status, 'uncertain');
    assert.equal(job.attempts, 1);
    assert.ok(!Object.hasOwn(job, 'text'));
  }
});

test('fresh CLI processes preview, approve, inspect and stop a watch using local synthetic state', async t => {
  const s = await scenario(t);
  await s.destination(telegram);
  const fixture = path.join(s.directory, 'fixture-codex');
  await writeFile(fixture, '#!/usr/bin/env node\n' + `
const fs = require('node:fs');
const args = process.argv;
const prompt = fs.readFileSync(0, 'utf8');
const input = JSON.parse(prompt.slice(prompt.lastIndexOf('\\n') + 1));
const schema = JSON.parse(fs.readFileSync(args[args.indexOf('--output-schema') + 1], 'utf8'));
let result;
if (schema.properties.skills) result = { skills: ['research'], query: null };
else {
  const action = input.ownerRequest === ${JSON.stringify(priceRequest)} ? ${JSON.stringify(priceAction)}
    : input.ownerRequest === ${JSON.stringify(listRequest)} ? { op: 'research.watch_list' }
      : { op: 'research.watch_stop', id: input.ownerRequest.split(' ').at(-1) };
  result = { message: null, actions: [action] };
}
fs.writeFileSync(args[args.indexOf('--output-last-message') + 1], JSON.stringify(result));
`, { mode: 0o700 });
  const cli = fileURLToPath(new URL('../personal-assistant.mjs', import.meta.url));
  const run = async (...args) => (await promisify(execFile)(process.execPath, [cli, ...args], { env: {
    ...process.env, PERSONAL_ASSISTANT_MEMORY_DIR: s.directory, PERSONAL_ASSISTANT_CODEX_BIN: fixture
  } })).stdout;
  const chat = message => run('chat', '--message', message);
  const saved = await chat(code(await chat(priceRequest)));
  const id = saved.match(/watch-[a-f0-9]{16}/u)[0];
  assert.match(await chat(listRequest), new RegExp(id, 'u'));
  assert.equal(JSON.parse(await run('status')).conditional_watches[0].status, 'watching');
  assert.match(await chat(code(await chat('Stop conditional watch ' + id))), /Stopped/u);
  const status = JSON.parse(await run('status'));
  assert.equal(status.conditional_watches[0].status, 'stopped');
  assert.deepEqual(status.recent_deliveries, []);
});
