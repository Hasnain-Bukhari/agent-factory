import { createHash, randomBytes } from 'node:crypto';
import { execFile } from 'node:child_process';
import { createServer } from 'node:http';
import { readFile, realpath } from 'node:fs/promises';
import path from 'node:path';

const TOKEN_ENDPOINT = 'https://oauth2.googleapis.com/token';

export async function exchangeGoogleToken(fields, fetchImpl, authorizationError) {
  try {
    const response = await fetchImpl(TOKEN_ENDPOINT, {
      method: 'POST', body: new URLSearchParams(fields), signal: AbortSignal.timeout(12000), redirect: 'error'
    });
    if (!response.ok) throw new Error();
    const body = await response.json();
    if (typeof body.access_token !== 'string' || !body.access_token || !Number.isFinite(body.expires_in)) throw new Error();
    return body;
  } catch {
    throw authorizationError();
  }
}

function openConsent(url, ConsentError) {
  return new Promise((resolve, reject) => execFile('/usr/bin/open', [url], error =>
    error ? reject(new ConsentError('Could not open the Google consent page.')) : resolve()));
}

export async function connectGoogle({
  clientFile, repositoryDir, saveCredentials, scope, product, ConsentError, requestToken, verifyGrant,
  fetchImpl = fetch, launch = openConsent, serverFactory = createServer
}) {
  const file = await realpath(clientFile);
  const relative = path.relative(repositoryDir, file);
  if (relative === '' || (!relative.startsWith('..' + path.sep) && !path.isAbsolute(relative))) {
    throw new ConsentError('Keep the Google OAuth client file outside this repository.');
  }
  let client;
  try { client = JSON.parse(await readFile(file, 'utf8')).installed; }
  catch { throw new ConsentError('The Google Desktop OAuth client file is invalid.'); }
  if (typeof client?.client_id !== 'string' || !client.client_id.endsWith('.apps.googleusercontent.com')
    || typeof client.client_secret !== 'string' || !client.client_secret) {
    throw new ConsentError('Use the OAuth client JSON downloaded for a Google Desktop app.');
  }
  const state = randomBytes(24).toString('base64url');
  const verifier = randomBytes(36).toString('base64url');
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  const callback = Promise.withResolvers();
  let redirect;
  const server = serverFactory((request, response) => {
    let url;
    try { url = new URL(request.url, redirect); } catch {}
    if (request.method !== 'GET' || url?.pathname !== '/oauth' || url.searchParams.get('state') !== state) {
      response.writeHead(400).end('Invalid authorization callback.');
      return;
    }
    const code = url.searchParams.get('code');
    response.writeHead(code ? 200 : 400, { 'content-type': 'text/plain', 'cache-control': 'no-store' }).end(
      code ? 'Consent received. Return to the Personal Assistant in your terminal.' : 'Consent was denied. Return to the Personal Assistant in your terminal.');
    if (code) callback.resolve(code);
    else callback.reject(new ConsentError(product + ' consent was denied.'));
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const timeout = setTimeout(() => callback.reject(new ConsentError(product + ' consent timed out.')), 180000);
  try {
    redirect = 'http://127.0.0.1:' + server.address().port + '/oauth';
    const url = new URL('https://accounts.google.com/o/oauth2/v2/auth');
    const { client_id, client_secret } = client;
    url.search = new URLSearchParams({
      client_id, redirect_uri: redirect, response_type: 'code', scope, state,
      code_challenge: challenge, code_challenge_method: 'S256', access_type: 'offline', prompt: 'consent'
    });
    const [, code] = await Promise.all([launch(url.href, ConsentError), callback.promise]);
    const result = await requestToken({ client_id, client_secret, code, code_verifier: verifier,
      redirect_uri: redirect, grant_type: 'authorization_code' }, fetchImpl);
    if (verifyGrant) verifyGrant(result);
    if (!result.refresh_token) throw new ConsentError('Google returned no refresh token. Reconnect and grant offline access.');
    await saveCredentials({ client_id, client_secret, refresh_token: result.refresh_token });
  } finally {
    clearTimeout(timeout);
    server.closeAllConnections();
    server.close();
  }
}
