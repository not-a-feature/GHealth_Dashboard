import { store } from './util.js';
import { show } from './ui.js';
import { AUTH_URL, TOKEN_URL, REVOKE_URL, SCOPES, REDIRECT_URI, CFG_KEY, TOK_KEY, CACHE_KEY, OAUTH_KEY } from './constants.js';

const b64url = (buf) =>
  btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

export async function signIn() {
  const cfg = store.get(CFG_KEY);
  if (!cfg) return show('view-setup');
  const verifier = b64url(crypto.getRandomValues(new Uint8Array(32)));
  const state = b64url(crypto.getRandomValues(new Uint8Array(16)));
  // localStorage, not sessionStorage: Firefox can hand the OAuth redirect to
  // a fresh tab context (session restore, container tabs), which loses
  // sessionStorage and made sign-in fail with a state mismatch.
  store.set(OAUTH_KEY, { verifier, state, t: Date.now() });
  const challenge = b64url(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier)));
  const p = new URLSearchParams({
    client_id: cfg.clientId,
    redirect_uri: REDIRECT_URI,
    response_type: 'code',
    scope: SCOPES,
    code_challenge: challenge,
    code_challenge_method: 'S256',
    state,
    access_type: 'offline',
    prompt: 'consent',
  });
  location.href = `${AUTH_URL}?${p}`;
}

async function tokenCall(form, revoke = false) {
  const r = await fetch(revoke ? REVOKE_URL : TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(form).toString(),
  });
  let j = {};
  try { j = await r.json(); } catch { /* revoke returns empty */ }
  if (!r.ok) {
    const msg = (j.error_description || (j.error && j.error.message) || j.error || `HTTP ${r.status}`);
    const err = new Error('Google sign-in failed: ' + msg);
    err.status = r.status;
    err.oauthError = typeof j.error === 'string' ? j.error : null; // e.g. 'invalid_grant'
    throw err;
  }
  return j;
}

// forRefreshToken: this result came from refreshing that token. Save it only
// if that is still the session on record: a refresh finishing after sign-out,
// or after signing in again (maybe as someone else), must not touch it.
function saveTokens(j, { forRefreshToken } = {}) {
  const prev = store.get(TOK_KEY);
  if (forRefreshToken !== undefined && (!prev || prev.refresh_token !== forRefreshToken)) return;
  store.set(TOK_KEY, {
    access_token: j.access_token,
    refresh_token: j.refresh_token || (prev && prev.refresh_token),
    expires_at: Date.now() + Math.max(60, (j.expires_in || 3600) - 120) * 1000,
  });
}

export async function exchangeCode(code, verifier) {
  const cfg = store.get(CFG_KEY);
  const form = {
    grant_type: 'authorization_code',
    code,
    client_id: cfg.clientId,
    redirect_uri: REDIRECT_URI,
    code_verifier: verifier || '',
  };
  if (cfg.clientSecret) form.client_secret = cfg.clientSecret;
  saveTokens(await tokenCall(form));
}

let refreshing = null;
export async function refreshTokens() {
  if (refreshing) return refreshing;
  refreshing = (async () => {
    const cfg = store.get(CFG_KEY);
    const tok = store.get(TOK_KEY);
    if (!tok || !tok.refresh_token) throw new Error('Not signed in.');
    const form = {
      grant_type: 'refresh_token',
      refresh_token: tok.refresh_token,
      client_id: cfg.clientId,
    };
    if (cfg.clientSecret) form.client_secret = cfg.clientSecret;
    try {
      saveTokens(await tokenCall(form), { forRefreshToken: tok.refresh_token });
    } catch (e) {
      // Only Google saying the refresh token is dead (expired, revoked, or the
      // 7-day Testing-mode limit) ends the session. Being offline, a timeout or
      // a 5xx must not throw away a still-valid token.
      if (e.oauthError === 'invalid_grant') {
        const cur = store.get(TOK_KEY);
        if (cur && cur.refresh_token === tok.refresh_token) store.del(TOK_KEY); // only the dead session
        throw new Error('Your Google session has expired — please sign in again.');
      }
      throw new Error(`Couldn't refresh your Google session (${e.message}). Check your connection and press Refresh.`);
    } finally {
      refreshing = null;
    }
  })();
  return refreshing;
}

export async function ensureToken() {
  const tok = store.get(TOK_KEY);
  if (!tok) throw new Error('Not signed in.');
  if (Date.now() >= tok.expires_at) await refreshTokens();
  return store.get(TOK_KEY).access_token;
}

export async function signOut() {
  const tok = store.get(TOK_KEY);
  // clear local data first, so a slow or hung revoke can't delay it
  store.del(TOK_KEY);
  store.del(CACHE_KEY);
  if (tok && tok.refresh_token) {
    // best effort, bounded: keepalive lets it finish after the reload
    await Promise.race([
      fetch(REVOKE_URL, {
        method: 'POST', keepalive: true,
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ token: tok.refresh_token }).toString(),
      }).catch(() => {}),
      new Promise((r) => setTimeout(r, 1500)),
    ]);
  }
  // Reload instead of just switching views: that drops the health data held
  // in memory and the rendered DOM, and cancels loads still in flight (which
  // could otherwise re-render the dashboard or re-fill the cache).
  location.replace(location.pathname);
}

// Signed out in another tab: drop this tab's in-memory data too.
window.addEventListener('storage', (ev) => {
  if (ev.key === TOK_KEY && ev.newValue === null && ev.oldValue) location.replace(location.pathname);
});
