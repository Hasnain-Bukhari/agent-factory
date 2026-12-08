import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import { runOutlookTestSetup } from '../src/outlook-test-setup.mjs';

const clientId = '11111111-1111-4111-8111-111111111111';
const grant = { client_id: clientId, tenant: 'common', grant_id: '22222222-2222-4222-8222-222222222222',
  refresh_token: 'fixture-refresh', read_only: true };
const primary = '/v1.0/me/calendar';
const calendars = '/v1.0/me/calendars';
const selected = { id: 'test+calendar/=', name: 'Assistant Test', isDefaultCalendar: false, isSharedWithMe: false };
const target = calendars + '/' + encodeURIComponent(selected.id) + '/calendarView';
const fixtureEvent = { id: 'fixture-event', subject: 'Fixture subject must stay out of the report',
  start: { timeZone: 'UTC', dateTime: '2027-02-02T02:00:00.0000000' }, end: { timeZone: 'UTC', dateTime: '2027-02-02T03:00:00.0000000' } };

function setupFixture({ current = grant, choices = [selected], whatsapp = true, responseScope = 'Calendars.ReadBasic', expired = false } = {}) {
  let saved = current;
  let launches = 0;
  let receive;
  const output = [];
  const requests = [];
  const run = options => runOutlookTestSetup({ calendarName: selected.name, readCredentials: () => saved,
    saveCredentials: data => { saved = data; }, clock: () => new Date('2027-01-31T17:15:00Z'),
    whatsappLinked: () => whatsapp, report: line => output.push(line),
    serverFactory(handler) {
      receive = callback => handler({ url: callback.href, method: 'GET' }, { writeHead() { return this; }, end() {} });
      return Object.assign(new EventEmitter(), { listen(_port, _host, next) { next(); }, address: () => ({ port: 34567 }),
        closeAllConnections() {}, close() {} });
    },
    async launch(value) {
      launches++;
      const url = new URL(value);
      assert.equal(url.origin, 'https://login.microsoftonline.com');
      assert.equal(url.searchParams.get('scope'), 'https://graph.microsoft.com/Calendars.ReadBasic offline_access');
      const callback = new URL(url.searchParams.get('redirect_uri'));
      callback.search = new URLSearchParams({ code: 'fixture-code', state: url.searchParams.get('state') });
      receive(callback);
    },
    async fetchImpl(input, request) {
      const url = new URL(input);
      if (url.hostname === 'login.microsoftonline.com') {
        assert.equal(request.method, 'POST');
        assert.equal(request.body.get('scope'), 'https://graph.microsoft.com/Calendars.ReadBasic offline_access');
        if (expired && request.body.get('refresh_token') === grant.refresh_token) return Response.json({ error: 'invalid_grant' }, { status: 400 });
        return Response.json({ access_token: 'fixture-access', expires_in: 3600, scope: responseScope, refresh_token: 'fixture-test-refresh' });
      }
      assert.equal(url.origin, 'https://graph.microsoft.com');
      assert.equal(request.method, 'GET');
      requests.push(url.pathname);
      if (url.pathname === primary) {
        assert.equal(url.searchParams.get('$select'), 'id');
        return Response.json({ id: 'primary' });
      }
      if (url.pathname === calendars) return Response.json({ value: choices });
      if (url.pathname === target) {
        assert.equal(url.searchParams.get('$select'), 'id,start,end,isCancelled');
        assert.equal(url.searchParams.get('startDateTime'), '2027-01-31T17:00:00.000Z');
        assert.equal(url.searchParams.get('endDateTime'), '2027-02-07T17:00:00.000Z');
        return Response.json({ value: [fixtureEvent] });
      }
      assert.fail('Unexpected setup request ' + url.pathname);
    }, ...options });
  return { run, output, requests, launches: () => launches, saved: () => saved };
}

test('the existing link and read-only grant are reused for a single explicitly named test calendar', async () => {
  const s = setupFixture();
  await s.run();
  assert.equal(s.launches(), 0);
  assert.deepEqual(s.requests, [primary, calendars, target]);
  assert.match(s.output.join('\n'), /WhatsApp link found[\s\S]*Assistant Test[\s\S]*Read 1 event from 2027-02-01 through 2027-02-07/);
  assert.doesNotMatch(s.output.join('\n'), /Fixture subject|fixture-event|test\+calendar|fixture-refresh/);
});

test('missing setup is guided and new or expired test authorization opens browser consent once', async () => {
  const missing = setupFixture({ current: null, whatsapp: false });
  await assert.rejects(missing.run(), /register a Microsoft Entra public desktop app/);
  assert.match(missing.output.join('\n'), /WhatsApp link missing.*npm run whatsapp:setup/);
  assert.deepEqual(missing.requests, []);
  assert.equal(missing.launches(), 0);

  await missing.run({ clientId });
  assert.equal(missing.launches(), 1);
  assert.equal(missing.saved().read_only, true);
  assert.deepEqual(missing.requests, [primary, calendars, target]);

  const expired = setupFixture({ expired: true });
  await expired.run();
  assert.equal(expired.launches(), 1);
  assert.notEqual(expired.saved().grant_id, grant.grant_id);
  assert.deepEqual(expired.requests, [primary, calendars, target]);
});

test('missing, ambiguous, primary and shared test selections fail closed before event reads', async () => {
  for (const choices of [[{ ...selected, name: 'assistant test' }], [selected, { ...selected, id: 'duplicate' }],
    [{ ...selected, id: 'primary' }], [{ ...selected, isDefaultCalendar: true }], [{ ...selected, isSharedWithMe: true }]]) {
    const s = setupFixture({ choices });
    await assert.rejects(s.run(), /No events were read/);
    assert.deepEqual(s.requests, [primary, calendars]);
    assert.equal(s.launches(), 0);
  }
  const s = setupFixture({ responseScope: 'Calendars.ReadWrite' });
  await assert.rejects(s.run(), /granted permissions/);
  assert.deepEqual(s.requests, []);
  assert.equal(s.launches(), 0);
});

test('the setup CLI uses only the test Keychain grant and does not open the production store', async t => {
  const directory = await mkdtemp(path.join(tmpdir(), 'outlook-setup-cli-fixture-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const memory = path.join(directory, 'untouched');
  const preload = 'data:text/javascript,' + encodeURIComponent(`
    import assert from 'node:assert/strict';
    import cp from 'node:child_process';
    import { syncBuiltinESMExports } from 'node:module';
    cp.execFileSync=(executable,args)=>{
      assert.equal(executable,'/usr/bin/security');
      assert.equal(args[0],'find-generic-password');
      if(args[4]==='whatsapp-binding'){assert.ok(!args.includes('-w'));throw Object.assign(new Error('missing'),{status:44});}
      if(args[4]==='whatsapp-owner') return 'user:fixture';
      if(args[4]==='whatsapp-credential'){assert.ok(!args.includes('-w'));return '';}
      if(args[4]==='outlook-calendar-test-oauth') return Buffer.from(JSON.stringify(${JSON.stringify(grant)})).toString('base64url');
      assert.fail('Unexpected Keychain access');
    };
    syncBuiltinESMExports();
    globalThis.fetch=async (input,request)=>{
      const url=new URL(input);
      if(url.hostname==='login.microsoftonline.com') return Response.json({access_token:'fixture',expires_in:3600,scope:'Calendars.ReadBasic'});
      assert.equal(url.origin,'https://graph.microsoft.com');
      assert.equal(request.method,'GET');
      if(url.pathname===${JSON.stringify(primary)}) return Response.json({id:'primary'});
      if(url.pathname===${JSON.stringify(calendars)}) return Response.json({value:[${JSON.stringify(selected)}]});
      if(url.pathname===${JSON.stringify(target)}) return Response.json({value:[]});
      assert.fail('Unexpected setup request');
    };`);
  const result = await promisify(execFile)(process.execPath, ['--import', preload, 'personal-assistant.mjs', 'setup-outlook-test',
    '--calendar', selected.name], { cwd: new URL('../', import.meta.url), env: { ...process.env, PERSONAL_ASSISTANT_MEMORY_DIR: memory } });
  assert.match(result.stdout, /WhatsApp link found[\s\S]*Outlook test calendar “Assistant Test” verified. Read 0 events/);
  assert.equal(result.stderr, '');
  await assert.rejects(stat(memory), { code: 'ENOENT' });
});
