import assert from 'node:assert/strict';
import test from 'node:test';
import { inspectResourceCandidate, isPublicAddress, validateResourceInspection } from '../src/resource-inspector.mjs';

const publicResolver = async () => [{ address: '93.184.216.34', family: 4 }];

function response(body, headers = { 'content-type': 'text/html; charset=utf-8' }, status = 200) {
  return { status, headers, body: Buffer.from(body) };
}

test('requires confirmation and rejects unsafe URL and address boundaries before retrieval', async () => {
  let calls = 0;
  const transport = async () => { calls += 1; return response('never'); };
  await assert.rejects(inspectResourceCandidate('https://docs.example.com', {
    resolver: publicResolver, transport
  }), /explicit owner confirmation/);
  for (const url of [
    'http://docs.example.com', 'https://user:secret@docs.example.com',
    'https://localhost/guide', 'https://docs.example.com:8443/guide', 'https://127.0.0.1/guide', 'https://[::1]/guide'
  ]) {
    await assert.rejects(inspectResourceCandidate(url, {
      confirmed: true, resolver: publicResolver, transport
    }), /public HTTPS|not public|non-public/);
  }
  await assert.rejects(inspectResourceCandidate('https://docs.example.com/guide', {
    confirmed: true,
    resolver: async () => [{ address: '10.0.0.8', family: 4 }],
    transport
  }), /non-public/);
  assert.equal(calls, 0);
  assert.equal(isPublicAddress('93.184.216.34'), true);
  assert.equal(isPublicAddress('192.168.1.5'), false);
  assert.equal(isPublicAddress('2001:db8::1'), false);
});

test('revalidates every redirect and blocks a redirect to private infrastructure', async () => {
  const resolved = [];
  const resolver = async hostname => {
    resolved.push(hostname);
    return [{ address: hostname === 'private.example.test' ? '169.254.169.254' : '93.184.216.34', family: 4 }];
  };
  let calls = 0;
  const transport = async () => {
    calls += 1;
    return response('', { location: 'https://private.example.test/latest' }, 302);
  };
  await assert.rejects(inspectResourceCandidate('https://public.example.test/start', {
    confirmed: true, resolver, transport
  }), /non-public/);
  assert.equal(calls, 1);
  assert.deepEqual(resolved, ['public.example.test', 'private.example.test']);
});

test('produces a bounded citation-grade inspection without executing page instructions', async () => {
  const html = `<!doctype html><title>Official Synthetic Guide</title>
    <script>throw new Error('do not execute');</script>
    <h1 id="overview">Overview</h1><h2>Practice</h2>`;
  const inspection = await inspectResourceCandidate('https://docs.example.test/guide#old', {
    confirmed: true,
    at: '2026-12-02T08:00:00.000Z',
    resolver: publicResolver,
    transport: async () => response(html)
  });
  assert.equal(inspection.requested_url, 'https://docs.example.test/guide');
  assert.equal(inspection.title, 'Official Synthetic Guide');
  assert.equal(inspection.publisher_host, 'docs.example.test');
  assert.deepEqual(inspection.inspected_sections.map(item => item.label), ['Overview', 'Practice']);
  assert.match(inspection.content_sha256, /^[0-9a-f]{64}$/);
  assert.equal(validateResourceInspection(inspection).id, inspection.id);
});

test('rejects unsupported, compressed, oversized, and excessive-redirect responses', async () => {
  await assert.rejects(inspectResourceCandidate('https://docs.example.test/file.pdf', {
    confirmed: true, resolver: publicResolver,
    transport: async () => response('%PDF', { 'content-type': 'application/pdf' })
  }), /not inspectable/);
  await assert.rejects(inspectResourceCandidate('https://docs.example.test/compressed', {
    confirmed: true, resolver: publicResolver,
    transport: async () => response('body', { 'content-type': 'text/plain', 'content-encoding': 'gzip' })
  }), /Compressed/);
  await assert.rejects(inspectResourceCandidate('https://docs.example.test/large', {
    confirmed: true, resolver: publicResolver, maxBytes: 1024,
    transport: async () => response('x'.repeat(1025), { 'content-type': 'text/plain' })
  }), /size limit/);
  await assert.rejects(inspectResourceCandidate('https://docs.example.test/loop', {
    confirmed: true, resolver: publicResolver, maxRedirects: 1,
    transport: async ({ url }) => response('', { location: `${url.origin}${url.pathname}?next=1` }, 302)
  }), /redirect limit/);
});
