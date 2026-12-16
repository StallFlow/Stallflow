// StallFlow sign-in connector (Cloudflare Worker), for ChatGPT (artwork) and for Claude (the till).
//
// One Worker, two profiles, chosen by the CONNECTOR setting:
//   CONNECTOR=chatgpt (or unset)  ChatGPT's design connector: ?design=STALL_KEY, SF.DESIGN_TOOLS
//   CONNECTOR=claude              Claude's connector:         ?mcp=STALL_KEY,    SF.ASSISTANT_TOOLS
// Either way the app (ChatGPT or claude.ai) is added once by its address, the person signs in with
// Google, and the app keeps a refresh token: no key is ever pasted into the app or its address.
//
// ChatGPT's custom apps (developer mode) want a remote MCP server that signs people in with
// OAuth. Google Apps Script cannot be that server (it answers every request with a redirect and
// cannot publish the OAuth addresses ChatGPT looks for), so this Worker sits in front of it:
//
//   ChatGPT ──OAuth──▶ this Worker ──Google sign-in──▶ only the emails in ALLOWED_EMAILS
//           ──/mcp───▶ this Worker ──?design=STALL_KEY──▶ the stall's Apps Script
//
// ChatGPT never sees STALL_KEY: it holds only a token this Worker gave it after Google said who
// the person is. The stall decides what the key may do (server/Support.gs, SF.DESIGN_TOOLS):
// read the brand kit, products, prices and order links, and save one design note. Nothing else.
//
// Settings (Cloudflare › Worker › Settings › Variables):
//   STALL_API              the stall's Apps Script /exec address (stalls/<slug>/stall.json "api")
//   ALLOWED_EMAILS         Google accounts that may connect, comma separated
//   GOOGLE_CLIENT_ID       a Google OAuth "Web application" client
//   GOOGLE_CLIENT_SECRET   (secret) that client's secret
//   STALL_KEY              (secret) the key from StallFlow › Settings › ChatGPT for artwork
//                          (CONNECTOR=claude: the key from Settings › Claude connector)
//   CONNECTOR              chatgpt (default) or claude
//   OAUTH_KV               a KV namespace binding (tokens, stored hashed by the library)

import { OAuthProvider, authorizationErrorRedirect, AuthorizationError } from '@cloudflare/workers-oauth-provider';

const GOOGLE_AUTH = 'https://accounts.google.com/o/oauth2/v2/auth';
const GOOGLE_TOKEN = 'https://oauth2.googleapis.com/token';
const MAX_BODY = 20000;
const DAY = 60 * 60 * 24;

/** What each kind of connector may reach and how its sign-in reads. The stall enforces the tools. */
const PROFILES = {
  chatgpt: {
    param: 'design', scope: 'design', requireScope: true, title: 'StallFlow for ChatGPT', name: 'StallFlow design connector',
    app: 'ChatGPT', wants: 'wants to use StallFlow for artwork',
    can: ['read the shop\'s name, colours, label look and order page links',
          'read the products that are on sale, with prices and stock',
          'save one short design note for the owner'],
    cannot: 'It cannot see cost prices, money, orders or customers, and cannot change stock or prices.',
    refresh: { refreshTokenTTL: DAY * 30 }
  },
  claude: {
    // Claude may not ask for a scope, so none is required. The grant lives as long as Claude uses
    // it: every refresh moves its end 90 days on, so it only lapses after 90 days without a call.
    param: 'mcp', scope: 'stallflow', requireScope: false, title: 'StallFlow for Claude', name: 'StallFlow connector',
    app: 'Claude', wants: 'wants to help run StallFlow',
    can: ['read stock, products, problems and the latest stocktake',
          'add a product, set a price, adjust stock, switch a product on or off',
          'read a market\'s sales and correct them when the owner asks (every change is noted and audited)'],
    cannot: 'It never sees customers\' names or numbers, and cannot touch markets, PINs or people.',
    refresh: { refreshTokenTTL: DAY * 90, refreshTokenIdleTTL: DAY * 90 }
  }
};
const profileOf = (env) => PROFILES[String((env && env.CONNECTOR) || 'chatgpt').toLowerCase()] || PROFILES.chatgpt;

const allowed = (env, email) => String(env.ALLOWED_EMAILS || '').toLowerCase().split(',')
  .map((s) => s.trim()).filter(Boolean).includes(String(email || '').toLowerCase());

const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const page = (title, body, headers, status) => {
  const h = headers || new Headers();
  h.set('content-type', 'text/html; charset=utf-8');
  h.set('cache-control', 'no-store');
  h.set('content-security-policy', "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'");
  h.set('x-frame-options', 'DENY');
  return new Response('<!doctype html><html lang="en"><head><meta charset="utf-8">' +
    '<meta name="viewport" content="width=device-width,initial-scale=1"><title>' + esc(title) + '</title>' +
    '<style>body{font:16px/1.5 system-ui,sans-serif;max-width:30rem;margin:3rem auto;padding:0 1rem;color:#2a2421;background:#fbf7f2}' +
    'h1{font-size:1.3rem}ul{padding-left:1.2rem}.btn{display:inline-block;text-decoration:none;font:inherit;padding:.7rem 1.2rem;border-radius:.6rem;border:0;margin:.3rem .4rem 0 0;cursor:pointer}' +
    '.go{background:#3d6b4f;color:#fff}.no{background:#e8e1d9;color:#2a2421}.small{font-size:.85rem;color:#6b625b}</style></head><body>' +
    body + '</body></html>', { status: status || 200, headers: h });
};

const b64url = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const s256 = async (v) => b64url(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(v)));

/** The claims of an ID token that came straight from Google's token endpoint over TLS (OIDC §3.1.3.7: no signature check needed on that path). */
const claims = (idToken) => {
  const part = String(idToken || '').split('.')[1] || '';
  const json = atob(part.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((part.length + 3) % 4));
  return JSON.parse(new TextDecoder().decode(Uint8Array.from(json, (c) => c.charCodeAt(0))));
};

/* ---- sign-in steps kept in KV for 10 minutes, each id used once ---- */

const STEP_TTL = 600;
const stash = async (env, kind, record) => {
  const id = b64url(crypto.getRandomValues(new Uint8Array(32)));
  await env.OAUTH_KV.put('sf-step:' + kind + ':' + id, JSON.stringify(record), { expirationTtl: STEP_TTL });
  return id;
};
const unstash = async (env, kind, id) => {
  if (!id || !/^[A-Za-z0-9_-]{20,80}$/.test(id)) return null;
  const key = 'sf-step:' + kind + ':' + id, raw = await env.OAUTH_KV.get(key);
  if (!raw) return null;
  await env.OAUTH_KV.delete(key);
  try { return JSON.parse(raw); } catch (e) { return null; }
};
const stopped = (pf, step, why) => {
  console.log('sign-in stopped', step, why);
  return page('Sign-in stopped', '<h1>That sign-in has expired</h1><p>Go back to ' + esc(pf.app) + ' and connect again.</p>' +
    '<p class="small">Stopped ' + esc(step) + ': ' + esc(why) + '</p>', null, 400);
};

/* ---- /authorize, /callback: who is connecting ---- */

const defaultHandler = {
  async fetch(req, env) {
    const url = new URL(req.url), oauth = env.OAUTH_PROVIDER, pf = profileOf(env);
    try {
      // Sign-in steps are kept server-side in KV under a random single-use id, not tied to a browser
      // cookie: Claude's sign-in window keeps no cookies between pages, so the library's cookie-bound
      // consent ("not started in this browser") always failed there. What the cookie guarded against, a
      // stranger's app getting your sign-in, is covered by the consent page naming the app and where it
      // sends you back to, by Google's own sign-in, and by ALLOWED_EMAILS.
      if (url.pathname === '/authorize' && req.method === 'GET') {
        const request = await oauth.parseAuthRequest(req);
        const client = await oauth.lookupClient(request.clientId);
        const id = await stash(env, 'consent', { request });
        const who = esc((client && client.clientName) || 'An app');
        let back = '';
        try { back = new URL(request.redirectUri).host; } catch (e) { back = ''; }
        const go = (d) => '/authorize/decide?' + new URLSearchParams({ handle: id, decision: d });
        return page('Connect to StallFlow',
          '<h1>' + who + ' ' + esc(pf.wants) + '</h1>' +
          '<p>If you allow it, it can:</p><ul>' + pf.can.map((c) => '<li>' + esc(c) + '</li>').join('') + '</ul>' +
          '<p>' + esc(pf.cannot) + '</p>' +
          '<p class="small">After signing in you go back to <b>' + esc(back) + '</b>. Only allow it if you started this from ' + esc(pf.app) + '.' +
          ' Next you sign in with Google. Only accounts StallFlow has allowed get in.</p>' +
          '<p><a class="btn go" href="' + esc(go('approve')) + '">Allow and sign in with Google</a>' +
          '<a class="btn no" href="' + esc(go('deny')) + '">Cancel</a></p>');
      }

      if (url.pathname === '/authorize/decide' && req.method === 'GET') {
        const kept = await unstash(env, 'consent', url.searchParams.get('handle'));
        if (!kept) return stopped(pf, 'after Allow', 'this sign-in page has expired or was already used');
        if (url.searchParams.get('decision') !== 'approve') {
          return Response.redirect(authorizationErrorRedirect(kept.request, 'access_denied'), 302);
        }
        const verifier = crypto.randomUUID() + crypto.randomUUID();
        const state = await stash(env, 'upstream', { request: kept.request, verifier });
        const g = new URL(GOOGLE_AUTH);
        g.searchParams.set('client_id', env.GOOGLE_CLIENT_ID);
        g.searchParams.set('redirect_uri', url.origin + '/callback');
        g.searchParams.set('response_type', 'code');
        g.searchParams.set('scope', 'openid email');
        g.searchParams.set('state', state);
        g.searchParams.set('code_challenge', await s256(verifier));
        g.searchParams.set('code_challenge_method', 'S256');
        g.searchParams.set('prompt', 'select_account');
        return new Response(null, { status: 302, headers: { Location: g.toString(), 'cache-control': 'no-store' } });
      }

      if (url.pathname === '/callback' && req.method === 'GET') {
        const kept = await unstash(env, 'upstream', url.searchParams.get('state'));
        if (!kept) return stopped(pf, 'coming back from Google', 'this sign-in has expired or was already used');
        const original = kept.request, data = { verifier: kept.verifier }, headers = new Headers({ 'cache-control': 'no-store' });
        const code = url.searchParams.get('code');
        const refuse = () => { headers.set('Location', authorizationErrorRedirect(original, 'access_denied')); return new Response(null, { status: 302, headers }); };
        if (url.searchParams.get('error') || !code) return refuse();
        const tr = await fetch(env.GOOGLE_TOKEN_URL || GOOGLE_TOKEN, {          // the override is for tests only
          method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({ code, client_id: env.GOOGLE_CLIENT_ID, client_secret: env.GOOGLE_CLIENT_SECRET,
            redirect_uri: url.origin + '/callback', grant_type: 'authorization_code', code_verifier: data.verifier })
        });
        if (!tr.ok) return refuse();
        const c = claims((await tr.json()).id_token);
        const good = c && c.aud === env.GOOGLE_CLIENT_ID && /^(https:\/\/)?accounts\.google\.com$/.test(c.iss) &&
          (c.email_verified === true || c.email_verified === 'true') && Number(c.exp) * 1000 > Date.now();
        if (!good || !allowed(env, c.email)) {
          return page('Not allowed', '<h1>That Google account is not allowed</h1>' +
            '<p>Only the StallFlow administrator can connect ' + esc(pf.app) + ' to this shop. Close this window and sign in with the right account.</p>', headers, 403);
        }
        const email = String(c.email).toLowerCase();
        const { redirectTo } = await oauth.completeAuthorization({
          request: original, userId: encodeURIComponent(email), metadata: { email },
          scope: original.scope, props: { email }
        });
        headers.set('Location', redirectTo);
        return new Response(null, { status: 302, headers });
      }

      if (url.pathname === '/' || url.pathname === '') {
        return page(pf.title, '<h1>' + esc(pf.name) + '</h1><p>Add <b>' + esc(url.origin) + '/mcp</b> in ' + esc(pf.app) +
          ' as a custom ' + (pf.app === 'Claude' ? 'connector' : 'app') + '.</p>');
      }
      return new Response('Not found', { status: 404 });
    } catch (e) {
      if (e instanceof AuthorizationError) {
        if (e.redirectTo) return Response.redirect(e.redirectTo, 302);
        // Say which step stopped and why (the library's own words, never a token), and log it for Cloudflare's logs.
        const step = url.pathname === '/callback' ? 'coming back from Google' : url.pathname === '/authorize/decide' ? 'after Allow' : 'opening';
        console.log('sign-in stopped', url.pathname, e.code || '', e.description || e.message || '');
        return page('Sign-in stopped', '<h1>That sign-in has expired</h1><p>Go back to ' + esc(pf.app) + ' and connect again.</p>' +
          '<p class="small">Stopped ' + esc(step) + ': ' + esc(e.description || e.message || e.code || 'no reason given') + '</p>', null, 400);
      }
      throw e;
    }
  }
};

/* ---- /mcp: pass the request on to the stall, with the stall's key added here ---- */

const mcpHandler = {
  async fetch(req, env, ctx) {
    const email = ctx && ctx.props && ctx.props.email;
    if (!allowed(env, email)) {                                   // taken off the list since signing in
      return Response.json({ jsonrpc: '2.0', id: null, error: { code: -32001, message: 'This Google account is no longer allowed.' } }, { status: 403 });
    }
    if (req.method !== 'POST') return new Response(null, { status: 405, headers: { Allow: 'POST' } });
    const body = await req.text();
    if (body.length > MAX_BODY) return Response.json({ error: 'too large' }, { status: 413 });
    let up;
    try {
      up = await fetch(env.STALL_API + '?' + profileOf(env).param + '=' + encodeURIComponent(env.STALL_KEY), {
        method: 'POST', headers: { 'content-type': 'text/plain' }, body, redirect: 'follow'
      });
    } catch (e) { return Response.json({ error: 'could not reach the stall' }, { status: 502 }); }
    const text = (await up.text()).trim();
    if (!text) return new Response(null, { status: 202 });       // a notification: nothing to say back
    if (text.charAt(0) !== '{' && text.charAt(0) !== '[') {       // an Apps Script error page, not JSON
      return Response.json({ jsonrpc: '2.0', id: null, error: { code: -32603, message: 'The stall did not answer properly. Try again in a minute.' } }, { status: 502 });
    }
    return new Response(text, { status: 200, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });
  }
};

/* ---- the provider: built once per address, since the resource must name its own URL ---- */

let provider = null, origin = '', built = '';
const build = (o, pf) => new OAuthProvider({
  apiRoute: '/mcp',
  apiHandler: mcpHandler,
  defaultHandler,
  authorizeEndpoint: '/authorize',
  tokenEndpoint: '/token',
  clientRegistrationEndpoint: '/register',
  clientIdMetadataDocumentEnabled: true,
  scopesSupported: [pf.scope],
  ...(pf.requireScope ? { requiredScopes: [pf.scope] } : {}),
  resourceMetadata: { resource: o + '/mcp', authorization_servers: [o], resource_name: pf.name },
  accessTokenTTL: 3600,
  ...pf.refresh
});

export default {
  async fetch(req, env, ctx) {
    const o = new URL(req.url).origin, pf = profileOf(env);
    if (!provider || origin !== o || built !== pf.param) { provider = build(o, pf); origin = o; built = pf.param; }
    return provider.fetch(req, env, ctx);
  }
};

// For tests only.
export { defaultHandler, mcpHandler, claims, allowed, PROFILES, profileOf };
