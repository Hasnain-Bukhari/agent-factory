import { readFile, realpath } from 'node:fs/promises';
import path from 'node:path';
import { browserAuthorization } from './oauth-loopback.mjs';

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

export async function connectGoogle({
  clientFile, repositoryDir, saveCredentials, scope, product, ConsentError, requestToken, verifyGrant,
  fetchImpl = fetch, launch, serverFactory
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
  const { client_id, client_secret } = client;
  const code = await browserAuthorization({
    url: 'https://accounts.google.com/o/oauth2/v2/auth',
    params: { client_id, scope, access_type: 'offline', prompt: 'consent' }, product, ConsentError, launch, serverFactory
  });
  const result = await requestToken({ client_id, client_secret, ...code, grant_type: 'authorization_code' }, fetchImpl);
  if (verifyGrant) verifyGrant(result);
  if (!result.refresh_token) throw new ConsentError('Google returned no refresh token. Reconnect and grant offline access.');
  await saveCredentials({ client_id, client_secret, refresh_token: result.refresh_token });
}
