import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { test } from 'node:test';
import { createWhatsAppClient, channelLinkCode } from '../src/channels.mjs';
import { runChannelSetup } from '../src/channel-setup.mjs';

const runWhatsAppSetup = options => runChannelSetup('whatsapp', options);

const key = 'synthetic-whatsapp-key';
const owner = 'user:fixture-owner';
const message = (body, extra) => ({ from: owner, id: 'wamid.synthetic', type: 'text', timestamp: '1796740000', text: { body }, ...extra });
const envelope = messages => ({ object: 'whatsapp_agent_platform', entry: [{ id: '123456789', changes: [
  { field: 'messages', value: { messaging_product: 'whatsapp', messages } }
] }], next_offset: 'offset-fixture' });
const updates = messages => new Response(JSON.stringify(envelope(messages)).replace('"offset-fixture"', '9223372036854775806'));

function fixture(respond, overrides = {}) {
  const output = [];
  const saved = [];
  const options = { linkState: () => 'missing', readKey: () => key, saveBinding: binding => saved.push(binding),
    report: line => output.push(line), wait: async () => {}, ...overrides };
  const requests = [];
  options.fetchImpl = async (url, request) => {
    assert.equal(url.origin + url.pathname, 'https://api.whatsapp.com/agent/v1/updates');
    assert.equal(request.method ?? 'GET', 'GET');
    assert.equal(request.headers.authorization, 'Bearer ' + key);
    assert.equal(request.redirect, 'error');
    requests.push(url.searchParams.get('offset'));
    await Promise.resolve();
    return respond(output.find(line => channelLinkCode.test(line)), requests.length);
  };
  return { options, output, saved, requests };
}

test('WhatsApp setup binds a fresh private creator message through the authenticated read-only poll', async () => {
  const s = fixture((code, call) => {
    assert.match(code, channelLinkCode);
    if (call === 1) return updates([message('old private message'), message(code, { group_id: 'fixture-group' }),
      message(code, { chat: { type: 'group' } }), message(code, { timestamp: undefined }),
      message(code, { from: 'agent:fixture' }), message(code, { type: 'audio' })]);
    return updates([message(code)]);
  });
  await runWhatsAppSetup(s.options);
  assert.deepEqual(s.requests, [null, '9223372036854775806']);
  assert.deepEqual(s.saved, [{ owner, credential: key }]);
  assert.match(s.output.at(-1), /link verified and saved/);
  assert.ok(s.output.every(line => !line.includes(key) && !line.includes(owner)));
});

test('WhatsApp setup preserves linked, partial, and concurrently changed settings', async () => {
  for (const state of ['linked', 'incomplete']) {
    const s = fixture(() => assert.fail('No request for an existing link'), { linkState: () => state,
      readKey: () => assert.fail('No key prompt for an existing link') });
    if (state === 'linked') await runWhatsAppSetup(s.options);
    else await assert.rejects(runWhatsAppSetup(s.options), /incomplete WhatsApp link/);
    assert.deepEqual(s.saved, []);
  }
  let checks = 0;
  const concurrent = fixture(code => updates([message(code)]), { linkState: () => ++checks === 1 ? 'missing' : 'linked' });
  await assert.rejects(runWhatsAppSetup(concurrent.options), /link changed/);
  assert.deepEqual(concurrent.saved, []);
});

test('WhatsApp setup rejects unverified, conflicting, and interrupted enrollments without saving', async () => {
  const cases = [
    [code => Response.json({ ...envelope([message(code)]), object: 'whatsapp_business_account' }), /verified Personal Agent/],
    [code => updates([message(code), message(code, { from: 'user:other' })]), /conflicting sender identities/],
    [() => new Response(key, { status: 400 }), /did not accept/],
    [() => new Response(key, { status: 409 }), /Another process/],
    [() => { throw new Error(key); }, /polling failed/]
  ];
  for (const [respond, expected] of cases) {
    const s = fixture(respond);
    await assert.rejects(runWhatsAppSetup(s.options), error => {
      assert.match(error.message, expected);
      assert.ok(!error.message.includes(key));
      return true;
    });
    assert.deepEqual(s.saved, []);
  }
  const stop = new AbortController();
  const interrupted = fixture(() => new Response(null, { status: 204 }), {
    signal: stop.signal, wait: async () => stop.abort()
  });
  await assert.rejects(runWhatsAppSetup(interrupted.options), /No matching private WhatsApp message/);
  assert.deepEqual(interrupted.saved, []);
});

test('WhatsApp runtime discards setup codes before interpreting normal messages', async () => {
  const client = createWhatsAppClient({ credential: key,
    fetchImpl: async () => updates([message('Link PA ' + 'a'.repeat(32)), message('Show my tasks', { id: 'wamid.normal' })]) });
  assert.deepEqual((await client.poll(null)).messages, [{ ownerId: owner, id: 'wamid.normal', text: 'Show my tasks' }]);
});

for (const channel of ['whatsapp', 'telegram']) test(`${channel} setup CLI writes one creation-only entry and keeps the other legacy link`, async () => {
  const telegram = channel === 'telegram';
  const selectedOwner = telegram ? '123456' : owner;
  const selectedKey = telegram ? '123456:synthetic-telegram-token' : key;
  const other = telegram ? 'whatsapp' : 'telegram';
  const otherOwner = telegram ? owner : '123456';
  const preload = 'data:text/javascript,' + encodeURIComponent(`
    import assert from 'node:assert/strict';
    import cp from 'node:child_process';
    import readline from 'node:readline';
    import { EventEmitter } from 'node:events';
    import { syncBuiltinESMExports } from 'node:module';
    import { resolve } from 'node:path';
    import { pathToFileURL } from 'node:url';
    const channel = ${JSON.stringify(channel)};
    const credential = ${JSON.stringify(selectedKey)};
    const owner = ${JSON.stringify(selectedOwner)};
    const other = ${JSON.stringify(other)};
    const otherOwner = ${JSON.stringify(otherOwner)};
    let saved, code, verified = false;
    const originalLog = console.log;
    console.log = line => { if (/^Link PA /.test(line)) code = line; originalLog(line); };
    Object.defineProperty(process.stdin,'isTTY',{value:true});
    Object.defineProperty(process.stderr,'isTTY',{value:true});
    readline.createInterface = ({output,terminal,historySize}) => {
      assert.ok(terminal && historySize===0);
      const input = new EventEmitter();
      input.close = () => input.emit('close');
      queueMicrotask(() => { output.write(credential); input.emit('line',credential); });
      return input;
    };
    cp.execFileSync = (executable, args, options) => {
      assert.equal(executable,'/usr/bin/security');
      if (args[0] === '-i') {
        assert.ok(verified && !saved);
        const write = /^add-generic-password -s agent-factory\\.personal-assistant-agent -a (whatsapp|telegram)-binding -w ([\\w-]+)\\n$/.exec(options.input);
        assert.ok(write);
        assert.equal(write[1],channel);
        saved = write[2];
        assert.deepEqual(JSON.parse(Buffer.from(saved,'base64url')),{owner,credential});
        return '';
      }
      assert.equal(args[0],'find-generic-password');
      if (args[4] === channel+'-binding' && saved) return args.includes('-w') ? saved : '';
      if (args[4] === other+'-owner') return otherOwner;
      if (args[4] === other+'-credential') return 'synthetic-legacy-key';
      throw Object.assign(new Error('missing'),{status:44});
    };
    syncBuiltinESMExports();
    globalThis.fetch = async (input,request) => {
      const url = new URL(input);
      if (channel === 'telegram') {
        assert.equal(url.origin,'https://api.telegram.org');
        if (url.pathname === '/bot'+credential+'/getWebhookInfo') return Response.json({ok:true,result:{url:''}});
        assert.equal(url.pathname,'/bot'+credential+'/getUpdates');
        assert.deepEqual(JSON.parse(request.body),{timeout:0});
      } else {
        assert.equal(url.origin+url.pathname,'https://api.whatsapp.com/agent/v1/updates');
        assert.equal(request.headers.authorization,'Bearer '+credential);
        assert.equal(request.method,undefined);
      }
      await Promise.resolve();
      assert.match(code,/^Link PA [a-f0-9]{32}$/);
      verified = true;
      if (channel === 'telegram') return Response.json({ok:true,result:[{update_id:1,message:{
        message_id:1, date:Math.floor(Date.now()/1000), chat:{id:Number(owner),type:'private'},
        from:{id:Number(owner),is_bot:false},text:code
      }}]});
      const envelope = ${JSON.stringify(envelope([message('pending')]))};
      envelope.entry[0].changes[0].value.messages[0].text.body = code;
      return Response.json(envelope);
    };
    process.once('beforeExit', async () => {
      if (!saved) return;
      const { configuredChannels, channelLinkState } = await import(pathToFileURL(resolve('src/channels.mjs')).href);
      const channels = configuredChannels();
      assert.equal(channelLinkState(channel),'linked');
      assert.equal(channelLinkState(other),'linked');
      assert.equal(channels[channel].owner,owner);
      assert.equal(channels[other].owner,otherOwner);
    });`);
  const result = await promisify(execFile)(process.execPath, ['--import', preload, 'personal-assistant.mjs', `${channel}-setup`], {
    cwd: new URL('../', import.meta.url)
  });
  assert.match(result.stdout, telegram ? /Private Telegram link verified and saved/ : /Private WhatsApp link verified and saved/);
  assert.match(result.stderr, /input hidden/);
  assert.ok(!`${result.stdout}${result.stderr}`.includes(selectedKey));
});
