import { createHash, randomBytes } from 'node:crypto';
import { execFile } from 'node:child_process';
import { createServer } from 'node:http';

function openConsent(url, ConsentError) {
  return new Promise((resolve, reject) => execFile('/usr/bin/open', [url], error =>
    error ? reject(new ConsentError('Could not open the consent page.')) : resolve()));
}

export async function browserAuthorization({ url, params, product, ConsentError, redirectHost = '127.0.0.1',
  launch = openConsent, serverFactory = createServer }) {
  const state = randomBytes(24).toString('base64url');
  const verifier = randomBytes(36).toString('base64url');
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  const callback = Promise.withResolvers();
  let redirect;
  const server = serverFactory((request, response) => {
    let returned;
    try { returned = new URL(request.url, redirect); } catch {}
    if (request.method !== 'GET' || returned?.pathname !== '/oauth' || returned.searchParams.get('state') !== state) {
      response.writeHead(400).end('Invalid authorization callback.');
      return;
    }
    const code = returned.searchParams.get('code');
    response.writeHead(code ? 200 : 400, { 'content-type': 'text/plain', 'cache-control': 'no-store' }).end(
      code ? 'Consent received. Return to the Personal Assistant in your terminal.' : 'Consent was denied. Return to the Personal Assistant in your terminal.');
    if (code) callback.resolve(code);
    else callback.reject(new ConsentError(product + ' consent was denied.'));
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const timeout = setTimeout(() => callback.reject(new ConsentError(product + ' consent timed out.')), 180_000);
  try {
    redirect = 'http://' + redirectHost + ':' + server.address().port + '/oauth';
    const consent = new URL(url);
    consent.search = new URLSearchParams({ ...params, redirect_uri: redirect, response_type: 'code', state,
      code_challenge: challenge, code_challenge_method: 'S256' });
    const [, code] = await Promise.all([launch(consent.href, ConsentError), callback.promise]);
    return { code, code_verifier: verifier, redirect_uri: redirect };
  } finally {
    clearTimeout(timeout);
    server.closeAllConnections();
    server.close();
  }
}
