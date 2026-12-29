/**
 * StallFlow — client kernel
 * ===========================================================================
 * Offline-first, plugin-hosted. Nothing here knows what a stall sells.
 *
 *   SF.api      talking to the server
 *   SF.store    what the phone remembers: cached reads, an outbox of writes
 *   SF.sync     draining the outbox, in order, exactly once
 *   SF.plugin   registering screens, slots, filters and events
 *   SF.ui       the small set of helpers every screen uses
 *
 * The whole app is one code path online and offline. The only difference is
 * how long a change sits in the outbox before the server hears about it.
 */
window.SF = (function () {
  'use strict';

  var CFG = window.STALLFLOW || { api: '' };
  var SITE = new URL('../', location.href).href;

  var S = {
    ready: false,
    view: 'till',
    online: navigator.onLine !== false,
    syncing: false,
    boot: null,
    token: null,
    role: null,
    device: null,
    data: {},
    at: {},
    marketId: '',
    vocab: { unit: 'item', units: 'items', run: 'batch', runs: 'batches' }
  };

  /* ==================================================================
     Small helpers
     ================================================================== */

  function el(id) { return document.getElementById(id); }

  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  /* Rands the South African way: space thousands, point decimal. Written by
     hand — toLocaleString('en-ZA') uses a comma as the decimal separator, so
     swapping separators after the fact destroys the decimal point. */
  function money(v) {
    var n = Number(v) || 0, neg = n < 0; n = Math.abs(n);
    var p = n.toFixed(2).split('.');
    return (neg ? '-' : '') + 'R ' + p[0].replace(/\B(?=(\d{3})+(?!\d))/g, ' ') + '.' + p[1];
  }
  function moneyShort(v) {
    var n = Math.round(Number(v) || 0), neg = n < 0; n = Math.abs(n);
    return (neg ? '-' : '') + 'R ' + String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
  }

  var UNITS = {
    each: { label: '', step: 1, dp: 0, weighed: false },
    kg: { label: 'kg', step: 0.01, dp: 3, weighed: true },
    '100g': { label: '×100 g', step: 1, dp: 0, weighed: true },
    litre: { label: 'ℓ', step: 0.1, dp: 2, weighed: true }
  };

  /** Quantity written the way the product is actually sold. */
  function qty(n, unit) {
    var u = UNITS[unit] || UNITS.each;
    if (!u.weighed) return String(Math.round(Number(n) || 0));
    var v = Number(n) || 0;
    return (u.dp ? v.toFixed(u.dp).replace(/\.?0+$/, '') : String(Math.round(v))) +
      (u.label ? ' ' + u.label : '');
  }

  /** "3 jars" / "1 jar" — the noun comes from the market preset. */
  function countOf(n, one, many) {
    var v = Math.round(Number(n) || 0);
    return v + ' ' + esc(v === 1 ? (one || S.vocab.unit) : (many || S.vocab.units));
  }

  /** The shop's words ("jar", "pots") as plain text, whatever was stored. */
  function cleanVocab(v) {
    var out = {};
    Object.keys(v || {}).forEach(function (k) {
      out[k] = String(v[k] == null ? '' : v[k]).replace(/[<>&"'`=\\\/(){};]/g, '').slice(0, 24);
    });
    return out;
  }

  function clock(ts) {
    var d = new Date(ts);
    return ('0' + d.getHours()).slice(-2) + ':' + ('0' + d.getMinutes()).slice(-2);
  }

  function uid(prefix) {
    return (prefix || 'o') + '-' + Date.now().toString(36) + '-' +
      Math.random().toString(36).slice(2, 8);
  }

  function find(list, id) {
    for (var i = 0; i < (list || []).length; i++) if (list[i].id === id) return list[i];
    return null;
  }

  function toast(msg, bad) {
    var t = el('toast');
    if (!t) return;
    // Sit above whatever is docked at the bottom — the till cart is the tall
    // one — so a message never lands on top of the button she is reaching for.
    var docked = document.querySelector('.cart');
    var lift = docked ? Math.ceil(docked.getBoundingClientRect().height) : 0;
    t.style.bottom = 'calc(var(--tabbar) + ' + (20 + lift) + 'px + env(safe-area-inset-bottom))';
    t.textContent = msg;
    t.className = 'show' + (bad ? ' bad' : '');
    clearTimeout(t._t);
    t._t = setTimeout(function () { t.className = ''; }, bad ? 4500 : 2600);
  }

  /* ==================================================================
     Persistence
     ================================================================== */

  /**
   * Every stall is served from the same origin (stallflow.github.io), so they
   * all share one localStorage. Keys carry the stall's slug, or one stall's
   * sign-in, outbox and cached shop would be read by another stall's app.
   */
  var NS = CFG.stall ? 'stall:' + CFG.stall + ':' : '';

  var LS = {
    get: function (k, dflt) {
      try { var v = localStorage.getItem(NS + k); return v ? JSON.parse(v) : dflt; }
      catch (e) { return dflt; }
    },
    set: function (k, v) {
      try { localStorage.setItem(NS + k, JSON.stringify(v)); } catch (e) { /* full or blocked */ }
    },
    del: function (k) { try { localStorage.removeItem(NS + k); } catch (e) {} }
  };

  var Cache = {
    put: function (view, data) { LS.set('sf.cache.' + view, { data: data, at: Date.now() }); },
    get: function (view) { return LS.get('sf.cache.' + view, null); },
    clear: function () {
      Object.keys(localStorage).forEach(function (k) {
        if (k.indexOf(NS + 'sf.cache.') === 0) {
          try { localStorage.removeItem(k); } catch (e) {}
        }
      });
    }
  };

  var Outbox = {
    all: function () { return LS.get('sf.outbox', []); },
    save: function (l) { LS.set('sf.outbox', l); },
    add: function (op) { var l = Outbox.all(); l.push(op); Outbox.save(l); },
    remove: function (id) {
      Outbox.save(Outbox.all().filter(function (o) { return o.opId !== id; }));
    },
    fail: function (id, message) {
      var l = Outbox.all();
      l.forEach(function (o) { if (o.opId === id) { o.failed = true; o.message = message; } });
      Outbox.save(l);
    },
    pending: function () { return Outbox.all().filter(function (o) { return !o.failed; }); },
    failed: function () { return Outbox.all().filter(function (o) { return o.failed; }); }
  };

  /* ==================================================================
     Server
     ================================================================== */

  /**
   * Reads go in a POST body too. In a GET the sign-in token (and a Google
   * credential) would sit in the address, where browser history and server
   * logs keep it.
   */
  function get(action, params) {
    var body = { action: action };
    Object.keys(params || {}).forEach(function (k) {
      if (params[k] != null && params[k] !== '') body[k] = params[k];
    });
    return post(body);
  }

  /**
   * Every request is timed: how long the whole round trip took and how much of that was the
   * server itself (the reply carries `ms`). The last 60 are kept on the phone so the speed
   * can be checked at the stall (More > Health) instead of guessed at.
   */
  var timings = LS.get('sf.timings', []);
  function note(action, ms, serverMs) {
    timings.push({ a: action, ms: ms, s: serverMs === undefined ? null : serverMs, at: Date.now() });
    if (timings.length > 60) timings.shift();
    LS.set('sf.timings', timings);
  }
  function speed() {
    var writes = timings.filter(function (t) { return t.a !== 'till' && t.a !== 'stock' && t.a !== 'dashboard' && t.a !== 'queue' && t.a !== 'labels' && t.a !== 'boot' && t.a !== 'health'; });
    var avg = function (list, k) {
      var v = list.map(function (t) { return t[k]; }).filter(function (n) { return typeof n === 'number'; });
      return v.length ? Math.round(v.reduce(function (a, b) { return a + b; }, 0) / v.length) : null;
    };
    return { recent: timings.slice(-12).reverse(), avgWrite: avg(writes, 'ms'), avgWriteServer: avg(writes, 's'),
             avgAll: avg(timings, 'ms'), avgAllServer: avg(timings, 's'), count: timings.length };
  }

  function post(body) {
    // text/plain keeps this a "simple" cross-origin request. application/json
    // triggers a CORS preflight, which Apps Script cannot answer.
    var payload = {};
    Object.keys(body).forEach(function (k) { payload[k] = body[k]; });
    if (S.token) payload.token = S.token;
    var t0 = Date.now();
    return fetch(CFG.api, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify(payload)
    }).then(function (r) { return r.json(); }).then(function (res) {
      note(String(body.action), Date.now() - t0, res && typeof res.ms === 'number' ? res.ms : undefined);
      return res;
    });
  }

  /* ==================================================================
     Plugin host
     ================================================================== */

  var registry = { plugins: [], screens: [], slots: {}, filters: {}, events: {} };

  function plugin(spec) {
    if (!spec || !spec.id) throw new Error('A plugin needs an id.');
    registry.plugins.push(spec);
    (spec.screens || []).forEach(function (sc) {
      registry.screens.push({
        id: sc.id, title: sc.title, icon: sc.icon, cap: sc.cap || 'sell',
        render: sc.render, plugin: spec.id, tab: !!sc.tab
      });
    });
    Object.keys(spec.slots || {}).forEach(function (name) {
      (registry.slots[name] = registry.slots[name] || [])
        .push({ fn: spec.slots[name], plugin: spec.id });
    });
    Object.keys(spec.filters || {}).forEach(function (name) {
      (registry.filters[name] = registry.filters[name] || [])
        .push({ fn: spec.filters[name], plugin: spec.id });
    });
    Object.keys(spec.events || {}).forEach(function (name) {
      (registry.events[name] = registry.events[name] || [])
        .push({ fn: spec.events[name], plugin: spec.id });
    });
  }

  function pluginOn(id) {
    if (!S.boot) return false;
    return (S.boot.plugins || []).some(function (p) { return p.id === id; });
  }

  /** All HTML contributed to a named slot, in registration order. */
  function slot(name, ctx) {
    return (registry.slots[name] || []).map(function (h) {
      if (!pluginOn(h.plugin)) return '';
      try { return h.fn(ctx) || ''; }
      catch (e) { console.warn('slot ' + name + ' in ' + h.plugin, e); return ''; }
    }).join('');
  }

  function apply(name, value, ctx) {
    (registry.filters[name] || []).forEach(function (h) {
      if (!pluginOn(h.plugin)) return;
      try { var out = h.fn(value, ctx); if (out !== undefined) value = out; }
      catch (e) { console.warn('filter ' + name + ' in ' + h.plugin, e); }
    });
    return value;
  }

  function fire(name, payload) {
    (registry.events[name] || []).forEach(function (h) {
      if (!pluginOn(h.plugin)) return;
      try { h.fn(payload); }
      catch (e) { console.warn('event ' + name + ' in ' + h.plugin, e); }
    });
  }

  function settingsOf(pluginId) {
    var stored = (S.boot && S.boot.settings && S.boot.settings[pluginId]) || {};
    var out = {};
    (S.boot.plugins || []).forEach(function (p) {
      if (p.id !== pluginId) return;
      (p.settings || []).forEach(function (s) {
        out[s.key] = stored[s.key] !== undefined ? stored[s.key] : s.default;
      });
    });
    return out;
  }

  /* ==================================================================
     Screens
     ================================================================== */

  var screens = {};      // id -> {id, title, icon, cap, render, tab}

  function screen(def) { screens[def.id] = def; }

  function allScreens() {
    var out = Object.keys(screens).map(function (k) { return screens[k]; });
    registry.screens.forEach(function (sc) { if (pluginOn(sc.plugin)) out.push(sc); });
    return out;
  }

  var CAPS = {
    owner: ['*'],
    manager: ['sell', 'orders', 'stock', 'price', 'labels', 'reports', 'expenses', 'report', 'count', 'settings'],
    cashier: ['sell', 'orders', 'labels', 'report', 'count'],
    viewer: ['reports', 'report', 'count']
  };

  function can(cap) {
    if (cap === null) return true;                  // open to everyone signed in (How-to videos)
    var list = CAPS[S.role] || [];
    return list.indexOf('*') !== -1 || list.indexOf(cap) !== -1;
  }

  /* ==================================================================
     Reading
     ================================================================== */

  var SOURCE = {
    till: 'till', collect: 'queue', stock: 'stock',
    labels: 'labels', numbers: 'dashboard'
  };

  /** Numbers shows the market picked on Numbers; Till and Collect the market this phone is at. */
  function paramsFor(view) {
    if (view === 'numbers' && S.marketId) return { marketId: S.marketId };
    var at = LS.get('sf.sellAt', '');
    if ((view === 'till' || view === 'collect') && at) return { marketId: at };
    return {};
  }

  function load(view) {
    var action = SOURCE[view];
    if (!action) { render(true); return Promise.resolve(); }

    var cached = Cache.get(view);
    if (cached) { S.data[view] = cached.data; S.at[view] = cached.at; }
    render(true);

    var params = paramsFor(view);
    return get(action, params).then(function (res) {
      if (res && res.code === 'auth') { signOut(true); return; }
      if (!res || res.ok === false) throw new Error((res && res.message) || 'refused');
      S.data[view] = res.data;
      S.at[view] = Date.now();
      Cache.put(view, res.data);
      if (view === 'numbers') S.marketId = res.data.marketId;
      S.online = true;
      render(true);
    }).catch(function () { S.online = false; render(true); });
  }

  function fetchInto(view) {
    var action = SOURCE[view];
    if (!action) return Promise.resolve();
    var params = paramsFor(view);
    return get(action, params).then(function (res) {
      if (!res || res.ok === false) return;
      S.data[view] = res.data;
      S.at[view] = Date.now();
      Cache.put(view, res.data);
    });
  }

  /**
   * Pull every screen down while there is still signal, so a screen she has
   * not opened is not blank at the market. Skipped while writes are queued —
   * a fetch must never overwrite a change that has not gone up yet.
   */
  function warm() {
    if (Outbox.pending().length) return Promise.resolve();
    S.warmAt = Date.now();
    return Promise.all(Object.keys(SOURCE)
      .filter(function (v) { return can(screens[v] ? screens[v].cap : 'sell'); })
      .map(function (v) { return fetchInto(v).catch(function () {}); })
    ).then(function () { S.online = true; render(true); })
      .catch(function () { /* the caches we have will do */ });
  }

  /* ==================================================================
     Writing
     ================================================================== */

  /**
   * Queue a change and show it immediately. `optimistic` mutates the cached
   * data so the screen stays truthful with no signal. `opId` only when the caller
   * needs to name this change again later (undoing a sale).
   */
  function write(action, payload, optimistic, opId) {
    var op = { opId: opId || uid(), action: action, payload: payload || {}, at: Date.now() };
    if (optimistic) {
      try { optimistic(); } catch (e) { /* a stale cache must never block a sale */ }
      Object.keys(SOURCE).forEach(function (v) {
        if (S.data[v]) Cache.put(v, S.data[v]);
      });
    }
    Outbox.add(op);
    render();
    return sync();
  }

  var syncAgain = false;
  var BATCH = 15;

  function opBody(op) {
    var body = { action: op.action, opId: op.opId };
    Object.keys(op.payload).forEach(function (k) { body[k] = op.payload[k]; });
    return body;
  }

  /**
   * What to do with the server's answer to one queued change. Only an explicit answer counts:
   * anything unreadable (an empty body, a captive-portal login page, a truncated reply) is "did
   * not arrive", so the change stays queued and is retried. Removing it on a guess would lose a
   * sale silently, which is the one outcome this whole design exists to prevent.
   */
  function settle(op, res) {
    if (res && res.code === 'auth') throw new Error('auth');
    if (!res || typeof res.ok === 'undefined') throw new Error('unreadable');
    if (res.ok === false && res.retry) {
      // The server was busy and did nothing: the same request will do next time.
      throw new Error('busy');
    }
    if (res.ok === false && /^Unknown action/.test(String(res.message || ''))) {
      // The app has updated before the server did (or the other way round). Nothing
      // ran, so keep the change and send it again later, once the server knows it.
      var l = Outbox.all();
      l.forEach(function (o) {
        if (o.opId !== op.opId) return;
        o.tries = (o.tries || 0) + 1;
        if (o.tries > 40) { o.failed = true; o.message = res.message; }
      });
      Outbox.save(l);
    } else if (res.ok === false && /^Not found/i.test(String(res.message || '')) && /^(delete|drop|remove)/i.test(op.action)) {
      // Deleting something that is already gone is the outcome that was asked for.
      Outbox.remove(op.opId);
      fire('write.done', { action: op.action, result: res });
    } else if (res.ok === false) {
      // The server refused on its own terms, not a signal problem.
      // Keep it and show why, rather than dropping it quietly.
      Outbox.fail(op.opId, res.message || 'The server would not accept this.');
    } else {
      Outbox.remove(op.opId);
      fire('write.done', { action: op.action, result: res });
    }
  }

  function sendOne(op) {
    return post(opBody(op)).then(function (res) { settle(op, res); });
  }

  /**
   * Several waiting changes in one request: a phone that has been offline (or a slow server)
   * pays for one round trip, not one each. Each change is still checked and de-duplicated by
   * the server on its own opId. A server that has not updated yet does not know `batch`; the
   * changes then go one at a time as before.
   */
  function sendBatch(ops) {
    return post({ action: 'batch', ops: ops.map(opBody) }).then(function (res) {
      if (res && res.code === 'auth') throw new Error('auth');
      if (!res || typeof res.ok === 'undefined') throw new Error('unreadable');
      if (res.ok === false && /^Unknown action/.test(String(res.message || ''))) {
        S.noBatch = true;
        return ops.reduce(function (c, op) { return c.then(function () { return sendOne(op); }); }, Promise.resolve());
      }
      var answers = {};
      ((res.data && res.data.results) || []).forEach(function (r) { answers[r.opId] = r.res; });
      for (var i = 0; i < ops.length; i++) {
        // An unanswered change was not run (the server stopped at a busy one): keep it and go again.
        if (!(ops[i].opId in answers)) throw new Error('busy');
        settle(ops[i], answers[ops[i].opId]);
      }
    });
  }

  function sync() {
    // A write that lands mid-flush must not be forgotten: remember that
    // another pass is owed and run it as soon as this one finishes.
    if (S.syncing) { syncAgain = true; return Promise.resolve(); }
    var queue = Outbox.pending();
    if (!queue.length) return Promise.resolve();

    S.syncing = true;
    render(true);

    var chunks = [];
    for (var i = 0; i < queue.length; i += BATCH) chunks.push(queue.slice(i, i + BATCH));

    return chunks.reduce(function (chain, chunk) {
      return chain.then(function () {
        if (chunk.length === 1 || S.noBatch) {
          return chunk.reduce(function (c, op) { return c.then(function () { return sendOne(op); }); }, Promise.resolve());
        }
        return sendBatch(chunk);
      });
    }, Promise.resolve())
      .then(function () {
        S.syncing = false; S.online = true;
        S.savedAt = Date.now();
        render(true);
        setTimeout(function () { if (!S.syncing) render(true); }, 2600);   // let the "Saved" tick fade
        refreshSoon();                  // checks again when it fires: skipped if more is still going up
        if (syncAgain) { syncAgain = false; return sync(); }
      })
      .catch(function (err) {
        S.syncing = false;
        syncAgain = false;
        if (err && err.message === 'auth') { signOut(true); return; }
        if (err && err.message === 'busy') {
          // Still online, just a moment too busy: everything stays queued and goes again shortly.
          render(true);
          setTimeout(function () { if (Outbox.pending().length) sync(); }, 6000);
          return;
        }
        S.online = false;               // out of signal: the rest stays queued, in order
        render(true);
      });
  }

  /**
   * After a save the screen already shows the change (see write). Fetch the server's version of
   * the screen that is open once things go quiet, not after every single write, and do not pull
   * down every other screen: those refresh when they are opened, or every few minutes.
   */
  var refreshTimer = null;
  function refreshSoon() {
    clearTimeout(refreshTimer);
    refreshTimer = setTimeout(function () {
      if (S.syncing || Outbox.pending().length) return;
      load(S.view);
      // A screen that is not open but still shows something marked "saving" (a new market on the
      // till, say) gets the server's version too, so nothing stays grey. Nothing else is re-read.
      Object.keys(SOURCE).forEach(function (v) {
        if (v !== S.view && S.data[v] && JSON.stringify(S.data[v]).indexOf('"pending":true') !== -1) {
          fetchInto(v).then(function () { render(true); }).catch(function () {});
        }
      });
      if (Date.now() - (S.warmAt || 0) > 5 * 60e3) warm();
    }, 900);
  }

  /* ==================================================================
     Identity
     ================================================================== */

  function device() {
    var d = LS.get('sf.device', null);
    if (!d) { d = uid('d'); LS.set('sf.device', d); }
    return d;
  }

  function signInWith(action, params) {
    params.device = device();
    return get(action, params).then(function (res) {
      var d = res && res.data;
      // A refusal comes back inside data; a server error comes back on the
      // outside. Show whichever message there is.
      if (!d || !d.ok) {
        return { ok: false, message: (d && d.message) || (res && res.message) || 'Could not sign in.' };
      }
      S.token = d.token; S.role = d.role; S.user = d.user || '';
      LS.set('sf.auth', { token: d.token, role: d.role, user: S.user });
      return { ok: true, role: d.role, unlocked: d.unlocked };
    });
  }

  function signIn(pin) { return signInWith('signIn', { pin: pin }); }

  /** Google's sign-in button script, loaded once and only when needed. */
  var gsi = null;
  function loadGoogleOnce() {
    return new Promise(function (resolve, reject) {
      var s = document.createElement('script');
      s.src = 'https://accounts.google.com/gsi/client';
      s.async = true;
      var late = setTimeout(function () { reject(new Error('timeout')); }, 10000);
      s.onload = function () { clearTimeout(late); resolve(); };
      s.onerror = function () { clearTimeout(late); if (s.parentNode) s.parentNode.removeChild(s); reject(new Error('gsi')); };
      document.head.appendChild(s);
    });
  }
  /** A weak signal often drops the first try: one more go, after a breath, before giving up. */
  function loadGoogle() {
    if (gsi) return gsi;
    gsi = loadGoogleOnce().catch(function (e) {
      if (e && e.message === 'timeout') throw e;
      return new Promise(function (r) { setTimeout(r, 1500); }).then(loadGoogleOnce);
    });
    gsi.catch(function () { gsi = null; });
    return gsi;
  }

  /* ---- Google sign-in on Google's own page (no script needed) -------------
     Some Android phones will not load Google's button script (a data saver, a
     blocking DNS, a flaky signal). Google's own sign-in page still works: the
     phone goes there in the same tab and comes back to the app with an ID token
     in the address (#id_token=…), which goes to signInGoogle exactly like the
     button's. The state value proves the answer is for the request this phone
     made; the address is cleaned at once so the token never stays in history.
     Needs the app's address in the Google client's "Authorized redirect URIs". */
  function googleRedirect() {
    var cfg = LS.get('sf.authcfg', null);
    if (!cfg || !cfg.clientId) { paintSignIn(); return; }
    var rnd = function () { return Math.random().toString(36).slice(2) + Date.now().toString(36); };
    var state = rnd(), nonce = rnd();
    LS.set('sf.gredirect', { state: state, at: Date.now() });
    var url = 'https://accounts.google.com/o/oauth2/v2/auth?client_id=' + encodeURIComponent(cfg.clientId) +
      '&redirect_uri=' + encodeURIComponent(location.origin + location.pathname) +
      '&response_type=id_token&scope=openid%20email&prompt=select_account' +
      '&state=' + encodeURIComponent(state) + '&nonce=' + encodeURIComponent(nonce);
    // Leaving the page cancels a request still on its way, so "started" never reached Health and
    // a phone stuck on Google's own error page (redirect_uri_mismatch) left no trace. Give the
    // report a moment to land, but never hold the phone up for more than 1.5 s.
    var gone = false, go = function () { if (gone) return; gone = true; location.href = url; };
    reportAuthError('redirect', 'started').then(go, go);
    setTimeout(go, 1500);
  }

  /** Back from Google's page? Take the token out of the address and sign in with it. */
  function googleReturn() {
    var h = String(location.hash || '');
    if (!/[#&](id_token|error|state)=/.test(h)) return false;
    var q = {};
    h.replace(/^#/, '').split('&').forEach(function (kv) {
      var i = kv.indexOf('=');
      if (i > 0) q[decodeURIComponent(kv.slice(0, i))] = decodeURIComponent(kv.slice(i + 1).replace(/\+/g, ' '));
    });
    try { history.replaceState(null, '', location.pathname + location.search + '#till'); } catch (e) { location.hash = '#till'; }
    var asked = LS.get('sf.gredirect', null);
    LS.set('sf.gredirect', null);
    var cfg = LS.get('sf.authcfg', null) || { google: true };
    if (q.error || !q.id_token) {
      reportAuthError('redirect', 'denied');
      drawSignIn(cfg, 'Google did not sign you in. Tap the button to try again.');
      return true;
    }
    if (!asked || asked.state !== q.state || Date.now() - asked.at > 15 * 60e3) {
      reportAuthError('redirect', 'state-mismatch');
      drawSignIn(cfg, 'That sign-in was not started from this phone just now. Please sign in again.');
      return true;
    }
    reportAuthError('redirect', 'returned');
    el('view').innerHTML = '<div class="wrap" style="max-width:420px;padding-top:40px">' +
      '<div class="card"><div class="loading">Checking…</div></div></div>';
    signInWith('signInGoogle', { credential: q.id_token }).then(function (res) {
      if (!res.ok) { drawSignIn(cfg, res.message); return; }
      start();
    }).catch(function () { drawGoogleSignIn(cfg, '', ['network', 'unreachable']); });
    return true;
  }

  /**
   * Signing out has to close the sheet it was tapped from, or the sign-in
   * screen paints underneath it and nothing appears to happen.
   *
   * Anything still waiting to go up needs a token to send, so it cannot sync
   * while nobody is signed in. Say so rather than losing it quietly.
   */
  function signOut(expired) {
    closeSheet();
    var waiting = Outbox.pending().length;
    if (!expired && waiting) {
      openSheet(
        '<h2>Sign out?</h2>' +
        '<div class="notice warn" style="border-radius:10px;margin:10px 0 14px;' +
          'display:block;text-align:left">' + waiting + ' change' +
          (waiting === 1 ? '' : 's') + ' still needs to go up. It is kept on this ' +
          'phone, but nothing can be sent until somebody signs in again.</div>' +
        '<div class="row">' +
          '<button class="ghost" onclick="SF.closeSheet()">Stay signed in</button>' +
          '<button class="bad" style="flex:2" onclick="SF.forceSignOut()">' +
            'Sign out anyway</button>' +
        '</div>');
      return;
    }
    forceSignOut(expired);
  }

  function forceSignOut(expired) {
    closeSheet();
    LS.del('sf.auth');
    Cache.clear();                 // cached reads only — the outbox survives
    S.token = null; S.role = null; S.user = ''; S.ready = false;
    if (window.google && google.accounts && google.accounts.id) {
      google.accounts.id.disableAutoSelect();   // so the next person picks their own account
    }
    S.data = {}; S.at = {};        // nothing of the last person left in memory
    if (expired) toast('Please sign in again.', true);
    paintSignIn();
  }

  /* ==================================================================
     Chrome
     ================================================================== */

  var ICONS = {
    till: '<path d="M3 8h18v11H3z"/><path d="M3 12h18"/><path d="M7.5 15.5h3"/>',
    collect: '<path d="M4 6h16"/><path d="M4 12h16"/><path d="M4 18h9"/>',
    stock: '<path d="M5 8.5 12 5l7 3.5v7L12 19l-7-3.5z"/><path d="M5 8.5 12 12l7-3.5M12 12v7"/>',
    labels: '<path d="M4 4h7v7H4zM13 4h7v7h-7zM4 13h7v7H4zM13 13h7v7h-7z"/>',
    numbers: '<path d="M4 19V10"/><path d="M10 19V5"/><path d="M16 19v-6"/><path d="M21 19H3"/>',
    more: '<circle cx="5" cy="12" r="1.4"/><circle cx="12" cy="12" r="1.4"/><circle cx="19" cy="12" r="1.4"/>',
    kitchen: '<path d="M6 3v8a3 3 0 0 0 6 0V3"/><path d="M9 11v10"/><path d="M17 3c-1.5 2-2 4-2 6s.5 3 2 3 2-1 2-3-.5-4-2-6z"/><path d="M17 12v9"/>',
    scale: '<path d="M12 4v16"/><path d="M6 20h12"/><path d="M4 9h16"/><path d="M4 9 2 15h4zM20 9l-2 6h4z"/>',
    cashup: '<path d="M4 7h16v10H4z"/><circle cx="12" cy="12" r="2.5"/><path d="M7 10v4M17 10v4"/>'
  };

  var TABS = ['till', 'collect', 'stock', 'numbers'];

  /** Where this phone's sales are going: { id, name, date, state } or null before the Till has loaded.
      state: 'today', 'past', 'soon' (a later day), 'home' (between markets), 'none' (no date). */
  function sellingAt() {
    var t = S.data.till;
    if (!t || !t.marketId) return null;
    if (t.marketId === 'HOME') return { id: 'HOME', name: 'Between markets', date: '', state: 'home' };
    var m = null;
    (t.allMarkets || []).concat(t.markets || []).forEach(function (x) { if (x.id === t.marketId) m = x; });
    if (!m) return null;
    var state = !m.date ? 'none' : m.date === t.today ? 'today' : m.date < t.today ? 'past' : 'soon';
    return { id: m.id, name: m.name, date: m.date || '', state: state };
  }

  function paintRail() {
    var p = S.boot.profile;
    var queued = Outbox.pending().length;
    // "Sending" only while there is something to send it over. An attempt that
    // is failing must not read as progress.
    var chip = (S.syncing && S.online)
      ? { cls: 'chip sync', text: 'Saving' + (queued > 1 ? ' ' + queued : '') + '…' }
      : !S.online
        ? { cls: 'chip off', text: queued ? queued + ' waiting' : 'No signal' }
        : queued ? { cls: 'chip', text: queued + ' waiting' }
        : (S.savedAt && Date.now() - S.savedAt < 2500) ? { cls: 'chip', text: 'Saved \u2713' }
        : { cls: 'chip', text: 'Online' };

    // The market this phone is selling at (what the Till is using), not the one
    // last looked at on Numbers: the cashier must see where her sales go.
    var at = sellingAt(), market = at ? at.name : '';
    if (!market) {
      var d = S.data.numbers;
      if (d && d.markets) {
        d.markets.forEach(function (m) { if (m.id === d.marketId) market = m.name; });
      }
    }

    el('rail').innerHTML =
      '<div class="line">' +
        '<span class="shop">' + esc(p.name) + '</span>' +
        (market ? '<span class="meta">' + esc(market) + '</span>' : '') +
        '<span class="' + chip.cls + '"><span class="dot"></span>' + chip.text + '</span>' +
      '</div>';
  }

  /* ==================================================================
     Installing to the home screen
     ------------------------------------------------------------------
     Chrome fires beforeinstallprompt only when it decides the app is
     installable. We hold that event and offer it on the first open, because
     a till that lives behind a browser tab gets lost.
     ================================================================== */

  var installEvent = null;
  var updateReady = false;

  /**
   * A new version has installed underneath us. Reload straight away if she is
   * idle; otherwise wait and offer it, because reloading mid-sale would throw
   * away the till.
   */
  function updateArrived() {
    updateReady = true;
    var busy = (window.SFT && SFT.busy && SFT.busy()) || document.querySelector('.sheet') ||
               snapshot().fields.length;
    if (!busy) { applyUpdate(); return; }
    render(true);
  }

  /** Ask for the newest version now. If there is one it installs and the app reloads. */
  function checkUpdate() {
    if (!('serviceWorker' in navigator)) { location.reload(); return; }
    navigator.serviceWorker.getRegistration().then(function (reg) {
      if (!reg) { location.reload(); return; }
      SF.toast('Checking…');
      return reg.update().then(function () {
        if (reg.installing || reg.waiting) SF.toast('A new version is on its way. The app will reload.');
        else SF.toast('You have the latest version (' + (CFG.build || 'dev') + ').');
      });
    }).catch(function () { SF.toast('No signal to check. Try again when you have some.', true); });
  }

  /**
   * The escape hatch: forget this app's saved copy and load it fresh. Sales
   * waiting to go up stay put; they live in this phone's storage, not the copy.
   */
  function repairUpdate() {
    closeSheet();
    var done = function () { location.reload(); };
    if (!('serviceWorker' in navigator)) { done(); return; }
    navigator.serviceWorker.getRegistration().then(function (reg) {
      var scope = reg ? reg.scope : '';
      var wipe = window.caches ? caches.keys().then(function (keys) {
        return Promise.all(keys.filter(function (k) { return k.indexOf('stallflow:' + scope) === 0; })
          .map(function (k) { return caches.delete(k); }));
      }) : Promise.resolve();
      return wipe.then(function () { return reg ? reg.unregister() : null; });
    }).then(done, done);
  }

  function applyUpdate() {
    updateReady = false;
    location.reload();
  }

  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.addEventListener('message', function (e) {
      if (e.data && e.data.type === 'sf-updated') updateArrived();
    });
  }

  window.addEventListener('beforeinstallprompt', function (e) {
    e.preventDefault();
    installEvent = e;
    if (S.ready) render(true);
  });

  window.addEventListener('appinstalled', function () {
    installEvent = null;
    LS.set('sf.installed', true);
    render();
  });

  function installable() {
    if (!installEvent) return false;
    if (LS.get('sf.installDismissed', false)) return false;
    // Already running as an installed app? Then there is nothing to offer.
    if (window.matchMedia('(display-mode: standalone)').matches) return false;
    return true;
  }

  function install() {
    if (!installEvent) return;
    installEvent.prompt();
    installEvent.userChoice.then(function () { installEvent = null; render(true); });
  }

  function dismissInstall() {
    LS.set('sf.installDismissed', true);
    render();
  }

  function paintNotices() {
    var out = '';
    var failed = Outbox.failed();
    var at = S.at[S.view];

    if (updateReady) {
      out += '<div class="notice warn">A newer version is ready.' +
        '<button class="quiet" onclick="SF.applyUpdate()">Update now</button></div>';
    }
    if (installable()) {
      out += '<div class="install"><img src="icon-192.png" alt="">' +
        '<div class="t"><b>Put this on your home screen</b>' +
        '<span>It opens full screen and works without signal.</span></div>' +
        '<button class="sm" onclick="SF.install()">Install</button>' +
        '<button class="quiet" onclick="SF.dismissInstall()">Not now</button></div>';
    }

    if (!S.online) {
      var q = Outbox.pending().length;
      out += '<div class="notice warn">Working without signal.' +
        (q ? ' ' + q + ' change' + (q === 1 ? '' : 's') + ' will go up when it returns.' : '') +
        (at ? ' Numbers from ' + clock(at) + '.' : '') + '</div>';
    }
    if (failed.length) {
      out += '<div class="notice bad">' + failed.length + ' change' +
        (failed.length === 1 ? '' : 's') + ' could not go through' +
        '<button class="quiet" onclick="SF.go(\'failed\')">See why</button></div>';
    }
    el('notices').innerHTML = out;
  }

  /** The Collect screen exists only where the stall has a separate hand-over step. */
  function collectOn() { return !!(S.boot && S.boot.collect === true); }

  function paintTabs() {
    var items = TABS.filter(function (id) {
      if (id === 'collect' && !collectOn()) return false;
      return screens[id] && can(screens[id].cap);
    }).map(function (id) {
      return { id: id, title: screens[id].title, icon: ICONS[id] };
    });
    items.push({ id: 'more', title: 'More', icon: ICONS.more });

    el('tabs').innerHTML = items.map(function (t) {
      var on = (t.id === S.view) || (t.id === 'more' && TABS.indexOf(S.view) === -1);
      return '<a href="#' + t.id + '" class="' + (on ? 'on' : '') + '">' +
        '<svg viewBox="0 0 24 24" aria-hidden="true">' + t.icon + '</svg>' +
        '<span>' + esc(t.title) + '</span></a>';
    }).join('');
  }

  /* What the person has typed into the current screen, so a background redraw
     (coming back from Maps, the signal returning, a refresh finishing) does not
     wipe a half-filled form or throw them to the top of the page. Only fields
     they actually changed are kept; untouched ones take the fresh values. */
  var drawnView = null;

  function snapshot() {
    var snap = { fields: [], focus: null, y: window.pageYOffset || 0 };
    var view = el('view');
    if (!view) return snap;
    Array.prototype.forEach.call(view.querySelectorAll('input[id],textarea[id]'), function (f) {
      var t = (f.type || 'text').toLowerCase();
      if (t === 'checkbox' || t === 'radio') {
        if (f.checked !== f.defaultChecked) snap.fields.push({ id: f.id, checked: f.checked });
      } else if (['button', 'submit', 'file', 'hidden', 'password'].indexOf(t) === -1 &&
                 f.value !== f.defaultValue) {
        snap.fields.push({ id: f.id, value: f.value });
      }
    });
    var a = document.activeElement;
    if (a && a.id && view.contains(a) && /^(INPUT|TEXTAREA)$/.test(a.tagName)) {
      snap.focus = { id: a.id, start: a.selectionStart, end: a.selectionEnd };
    }
    return snap;
  }

  function restore(snap) {
    snap.fields.forEach(function (f) {
      var n = el(f.id);
      if (!n) return;
      if ('checked' in f) n.checked = f.checked;
      else {
        n.value = f.value;
        // Anything that reacts to typing (like the Open in Maps link) catches up.
        try { n.dispatchEvent(new Event('input', { bubbles: true })); } catch (e) {}
      }
    });
    if (snap.focus && el(snap.focus.id)) {
      var n = el(snap.focus.id);
      try { n.focus({ preventScroll: true }); n.setSelectionRange(snap.focus.start, snap.focus.end); }
      catch (e) { /* number and date boxes have no caret */ }
    }
    window.scrollTo(0, snap.y);
  }

  /** `keep` is true for redraws nobody asked for; a button the person pressed redraws fresh. */
  function render(keep) {
    if (!S.ready) return;
    paintRail();
    paintNotices();
    paintTabs();

    var snap = keep === true && drawnView === S.view ? snapshot() : null;
    drawScreen();
    drawnView = S.view;
    if (snap) restore(snap);
    fitDock();
  }

  /** Room at the bottom of the page for the docked basket, at any text size or zoom. */
  function fitDock() {
    var c = document.querySelector('#view .cart');
    var h = c ? Math.ceil(c.getBoundingClientRect().height) : 0;
    document.documentElement.style.setProperty('--dock', h + 'px');
  }
  window.addEventListener('resize', function () { fitDock(); });

  function drawScreen() {
    var def = screens[S.view] || registry.screens.filter(function (sc) {
      return sc.id === S.view && pluginOn(sc.plugin);
    })[0];

    if (!def) { el('view').innerHTML = notFound(); return; }
    if (!can(def.cap)) {
      el('view').innerHTML = '<div class="wrap"><div class="card"><div class="empty">' +
        'A ' + esc(S.role) + ' does not have this screen. Ask the owner.</div></div></div>';
      return;
    }
    var source = SOURCE[def.id];
    if (source && !S.data[def.id]) {
      el('view').innerHTML = '<div class="wrap"><div class="card"><div class="empty">' +
        (S.online ? 'Loading…'
          : 'Nothing saved for this screen yet, and no signal to fetch it. ' +
            'It will fill in the moment you are back on.') + '</div></div></div>';
      return;
    }
    try {
      el('view').innerHTML = def.render({ data: S.data[def.id], state: S });
    } catch (e) {
      console.error(e);
      el('view').innerHTML = '<div class="wrap"><div class="card"><div class="empty">' +
        'This screen could not draw itself. The rest of the app is fine.</div></div></div>';
    }
  }

  function notFound() {
    return '<div class="wrap"><div class="card"><div class="empty">' +
      'That screen is not here.</div></div></div>';
  }

  /* ==================================================================
     Router
     ================================================================== */

  function route() {
    var v = (location.hash || '#till').slice(1);
    // Somebody who does not sell (a viewer) has no till: their first screen is Numbers.
    if (v === 'till' && S.ready && !can('sell') && can('reports')) { location.replace('#numbers'); return; }
    if (v === 'more') { openMore(); location.replace('#' + S.view); return; }
    // An old bookmark to Collect, at a stall without one, goes to the till.
    if (v === 'collect' && S.ready && !collectOn()) { location.replace('#till'); return; }
    S.view = v;
    // Not signed in yet: remember where they were heading, but ask the server
    // for nothing. A request without a token is refused and signs them out.
    if (!S.ready) return;
    render();
    load((screens[v] && screens[v].from) || v);      // `from`: a screen drawn from another one's data
    window.scrollTo(0, 0);
  }

  function go(id) { location.hash = '#' + id; }

  /* ==================================================================
     Sheets (the slide-up panel)
     ================================================================== */

  function openSheet(html) {
    closeSheet();                    // never stack two — the old one would win the tap
    var wrap = document.createElement('div');
    wrap.className = 'sheet';
    wrap.innerHTML = '<div class="panel"><div class="grab"></div>' + html + '</div>';
    wrap.addEventListener('click', function (e) { if (e.target === wrap) closeSheet(); });
    document.body.appendChild(wrap);
    return wrap;
  }
  function closeSheet() {
    var s = document.querySelector('.sheet');
    if (s) s.remove();
  }

  function openMore() {
    S.from = S.view === 'report' ? S.from : S.view;   // the screen they were on when something went wrong
    var extra = registry.screens.filter(function (sc) {
      return pluginOn(sc.plugin) && can(sc.cap);
    });
    var core = ['baking', 'guide', 'stocktake', 'labels', 'clients', 'specials', 'people', 'settings', 'health', 'report'].filter(function (id) {
      return screens[id] && can(screens[id].cap) &&
             !(id === 'clients' && !(S.boot && S.boot.clients && S.boot.clients.on)) &&
             !(id === 'baking' && pluginOn('kitchen'));       // the kitchen board does that job there
    }).map(function (id) { return screens[id]; });

    openSheet(
      '<h2>More</h2><div class="sub">Everything that is not the day-to-day.</div>' +
      core.concat(extra).map(function (sc) {
        return '<button class="ghost block" style="margin-bottom:8px;text-align:left" ' +
          'onclick="SF.closeSheet();SF.go(\'' + sc.id + '\')">' + esc(sc.title) + '</button>';
      }).join('') +
      supportButton() +
      '<div class="hr"></div>' +
      '<div class="row">' +
        '<button class="ghost" onclick="SF.toggleTheme()">Light / dark</button>' +
        '<button class="ghost" onclick="SF.signOut()">Sign out</button>' +
      '</div>' +
      '<div class="hr"></div>' +
      '<div class="row"><button class="ghost" onclick="SF.checkUpdate()">Check for update</button>' +
        '<button class="ghost" onclick="SF.repairUpdate()">Fix a stuck update</button></div>' +
      '<div class="foot">App version ' + esc(CFG.build || 'dev') + ' · server ' +
        esc((S.boot && S.boot.version) || '') +
        ' · signed in as ' + (S.user ? esc(S.user) + ' (' + esc(S.role) + ')' : esc(S.role)) +
        '</div>');
  }

  /* ------------------------------------------------------------------
     Get help: opens WhatsApp to the person who looks after this app,
     with a short message already typed. The number comes from config.js
     (stalls/platform.json, or the stall's own stall.json), set when the site
     is built; no number, no button. The message names only the stall, the
     screen, the role and the app version: never a customer, a sale or an email.
     ------------------------------------------------------------------ */
  function supportNumber() {
    return String(CFG.supportWhatsApp || '').replace(/\D/g, '');
  }
  function supportName() {
    return String(CFG.supportName || '').trim();
  }
  function supportButton() {
    if (!supportNumber()) return '';
    var who = supportName();
    return '<div class="hr"></div>' +
      '<button class="block" id="supportbtn" onclick="SF.getHelp()">' +
        (who ? 'WhatsApp ' + esc(who) + ' for help' : 'Get help on WhatsApp') + '</button>' +
      '<div class="muted small" style="margin-top:6px">Opens WhatsApp with a message ready. ' +
        'Add what you need before you send it.</div>';
  }
  function getHelp() {
    var n = supportNumber();
    if (!n) return;
    var who = supportName();
    var stall = (S.boot && S.boot.profile && S.boot.profile.name) || 'the stall';
    var from = S.view === 'report' ? S.from : S.view;
    var sc = screens[from] || allScreens().filter(function (x) { return x.id === from; })[0];
    var text = 'Hi' + (who ? ' ' + who : '') + ', I need help with the ' + stall + ' app.\n\n' +
      'What I need: \n\n' +
      '(Screen: ' + ((sc && sc.title) || from || 'Till') + ' · ' + (S.role || '') +
      ' · app ' + (CFG.build || 'dev') + ')';
    closeSheet();
    window.open('https://wa.me/' + n + '?text=' + encodeURIComponent(text), '_blank', 'noopener');
  }

  function toggleTheme() {
    var now = document.documentElement.getAttribute('data-theme');
    var next = now === 'dark' ? 'light' : 'dark';
    document.documentElement.setAttribute('data-theme', next);
    LS.set('sf.theme', next);
    closeSheet();
  }

  /* ==================================================================
     Boot
     ================================================================== */

  /**
   * Only the stall's own colour is taken from the profile.
   *
   * Its `ink` and `paper` are light-theme values. Setting them here wrote an
   * inline style on :root, which outranks the dark-mode block — so on a phone
   * set to dark the app kept near-black text and put it on dark cards. The
   * neutrals belong to the theme, never to the tenant.
   */
  function paintTheme(profile) {
    var r = document.documentElement.style;
    if (profile.colour) brandVars(profile.colour).forEach(function (v) { r.setProperty(v[0], v[1]); });
    var saved = LS.get('sf.theme', null);
    if (saved) document.documentElement.setAttribute('data-theme', saved);
  }

  /**
   * The server says whether this stall uses Google or PINs. The last answer
   * is kept on the phone so the right screen paints at once; a fresh answer
   * only repaints if it changed, so nobody loses a half-typed PIN.
   */
  function paintSignIn(message) {
    el('rail').innerHTML = '<div class="line"><span class="shop">StallFlow</span></div>';
    el('notices').innerHTML = '';
    el('tabs').innerHTML = '';
    var known = LS.get('sf.authcfg', null);
    if (known) drawSignIn(known, message);
    else el('view').innerHTML = '<div class="wrap" style="max-width:420px;padding-top:40px">' +
      '<div class="card"><div class="loading">Opening the shop…</div></div></div>';

    get('authConfig').then(function (res) {
      // A server from before Google sign-in does not know this action: that
      // simply means PINs, not an error.
      var d = res && res.ok !== false && res.data ? res.data : {};
      var cfg = { google: !!d.google, clientId: d.clientId || '' };
      LS.set('sf.authcfg', cfg);
      if (!known || JSON.stringify(known) !== JSON.stringify(cfg)) drawSignIn(cfg, message);
    }).catch(function () {
      if (!known) drawSignIn({ google: false }, message ||
        'Could not reach the shop. Sign in once with signal, then it works offline.');
    });
  }

  function drawSignIn(cfg, message) {
    if (cfg.google) { drawGoogleSignIn(cfg, message); return; }
    drawPinSignIn(message);
  }

  /* ---- Google sign-in, and what to do when it goes wrong ----------------
     Google shows its own error page when something between the phone and Google
     is off (a blocked popup, an old tab, a stale request). We cannot see inside
     that page, so the screen always offers Try again, which cancels the old
     request, loads Google's script afresh and starts a new one. When we CAN tell
     what failed (script blocked, no button, no signal, the server refusing) we
     say so in plain words and report the stage, never a token or an email. */
  var authSeen = {};
  function browserFamily() {
    var ua = navigator.userAgent || '', mm = window.matchMedia && matchMedia('(display-mode: standalone)').matches;
    var f = /; wv\)|FBAN|FBAV|Instagram|MicroMessenger|Snapchat|TikTok|Line\//i.test(ua) ? 'webview'
      : /SamsungBrowser/i.test(ua) ? 'samsung' : /Firefox|FxiOS/i.test(ua) ? 'firefox'
      : /CriOS|Chrome/i.test(ua) ? (/Android/i.test(ua) ? 'chrome-android' : /iPhone|iPad/i.test(ua) ? 'chrome-ios' : 'chrome')
      : /Safari/i.test(ua) ? (/iPhone|iPad/i.test(ua) ? 'safari-ios' : 'safari') : 'other';
    return f + (mm ? '-app' : '');
  }
  /** Best effort, and never throws. Returns a promise that settles when the report is sent (or failed). */
  function reportAuthError(stage, code) {
    var key = stage + '|' + code;
    if (authSeen[key]) return Promise.resolve();
    authSeen[key] = 1;
    try {
      return get('authError', { stage: stage, code: code, browser: browserFamily(), device: device() })
        .catch(function () {});
    } catch (e) { return Promise.resolve(); /* reporting is best effort */ }
  }

  /** Forget the old Google request completely, so the next one starts clean. */
  function freshGoogle() {
    try {
      if (window.google && google.accounts && google.accounts.id) {
        google.accounts.id.cancel();
        google.accounts.id.disableAutoSelect();
      }
    } catch (e) { /* nothing to cancel */ }
    Array.prototype.forEach.call(document.querySelectorAll('script[src^="https://accounts.google.com/gsi/"]'),
      function (n) { n.parentNode.removeChild(n); });
    gsi = null;
    if (window.google) window.google.accounts = undefined;   // leave google.maps alone
  }

  var TROUBLE = {
    load: 'Google sign-in could not load. Check your signal, then tap Try again.',
    render: 'The Google button did not appear. Tap Try again.',
    init: 'Google sign-in could not start. Tap Try again.',
    network: 'Could not reach the shop. Check your signal, then tap Try again.',
    offline: 'There is no signal. Signing in needs signal the first time. Tap Try again once you are back on.',
    webview: 'Google does not let you sign in from inside this app. Open this address in Chrome instead.'
  };

  function showTrouble(stage, code, text) {
    reportAuthError(stage, code);
    var box = el('gsitrouble');
    if (!box) return;
    box.innerHTML = '<div class="notice bad" style="border-radius:10px;margin:12px 0 0;display:block;' +
      'text-align:left">' + esc(text || TROUBLE[stage] || 'Sign-in did not work. Tap Try again.') + '</div>';
  }

  function drawGoogleSignIn(cfg, message, trouble) {
    var embedded = browserFamily().indexOf('webview') === 0;
    el('view').innerHTML =
      '<div class="wrap" style="max-width:420px;padding-top:40px">' +
        '<div class="card">' +
          '<h2>Sign in</h2>' +
          '<div class="sub">Use the Google account the owner added to this stall.</div>' +
          (message ? '<div class="notice bad" style="border-radius:10px;margin-bottom:12px">' +
            esc(message) + '</div>' : '') +
          (embedded ? '<div class="notice warn" style="border-radius:10px;margin-bottom:12px;display:block;' +
            'text-align:left">' + esc(TROUBLE.webview) + '</div>' : '') +
          '<div id="gsi" style="display:flex;justify-content:center;min-height:44px">' +
            '<div class="loading">Loading Google sign-in…</div></div>' +
          '<div id="gsitrouble"></div>' +
          '<div style="text-align:center;margin-top:14px">' +
            '<button class="ghost sm" id="gsiretry" onclick="SF.retryGoogle()">Google showing an error? Try again</button></div>' +
          '<div style="text-align:center;margin-top:8px">' +
            '<button class="quiet sm" id="gsiredirect" onclick="SF.googleRedirect()" ' +
              'style="text-decoration:underline">Still stuck? Sign in on Google\'s own page</button></div>' +
          '<p class="muted small" style="margin-top:12px;text-align:center">' +
            'Not on the list yet? Ask the owner to add your email address under ' +
            'More &rsaquo; People.</p>' +
        '</div>' +
      '</div>';

    if (embedded) reportAuthError('webview', 'embedded');
    if (trouble) showTrouble(trouble[0], trouble[1]);
    else if (navigator.onLine === false) showTrouble('offline', 'offline');

    var shown = false;
    loadGoogle().then(function () {
      var box = el('gsi');
      if (!box) return;
      box.innerHTML = '';
      try {
        google.accounts.id.initialize({
          client_id: cfg.clientId,
          callback: function (r) {
            var b = el('gsi');
            if (b) b.innerHTML = '<div class="loading">Checking…</div>';
            signInWith('signInGoogle', { credential: r.credential }).then(function (res) {
              if (!res.ok) { drawGoogleSignIn(cfg, res.message); return; }
              start();
            }).catch(function () {
              drawGoogleSignIn(cfg, '', ['network', 'unreachable']);
            });
          }
        });
        var dark = document.documentElement.getAttribute('data-theme') === 'dark' ||
          (!document.documentElement.getAttribute('data-theme') &&
           window.matchMedia && matchMedia('(prefers-color-scheme: dark)').matches);
        google.accounts.id.renderButton(box, {
          theme: dark ? 'filled_black' : 'outline', size: 'large', shape: 'pill',
          text: 'signin_with', width: Math.min(340, box.clientWidth || 340)
        });
      } catch (e) {
        showTrouble('init', 'init-threw');
        return;
      }
      // Google draws its button in an iframe. If none turns up, say so.
      var tries = 0;
      (function watch() {
        var b = el('gsi');
        if (!b || shown) return;
        if (b.querySelector('iframe, div[role="button"]')) { shown = true; return; }
        if (++tries > 16) { showTrouble('render', 'no-button'); return; }
        setTimeout(watch, 500);
      })();
    }).catch(function (e) {
      var b = el('gsi');
      // The button cannot load here, so Google's own page becomes the main way in.
      if (b) b.innerHTML = '<button class="block" onclick="SF.googleRedirect()">Sign in with Google</button>';
      showTrouble('load', e && e.message === 'timeout' ? 'timeout' : 'blocked',
        'Google\'s sign-in button could not load on this phone. Tap Sign in with Google: it opens ' +
        'Google\'s own page and brings you straight back.');
    });
  }

  /** Try again: forget the old request, then draw the screen anew. */
  function retryGoogle() {
    var cfg = LS.get('sf.authcfg', null);
    if (!cfg || !cfg.google) { paintSignIn(); return; }
    reportAuthError('retry', 'tapped');
    freshGoogle();
    drawGoogleSignIn(cfg, '');
  }

  function drawPinSignIn(message) {
    el('view').innerHTML =
      '<div class="wrap" style="max-width:420px;padding-top:40px">' +
        '<div class="card">' +
          '<h2>Sign in</h2>' +
          '<div class="sub">Your PIN decides what you can do on this phone.</div>' +
          (message ? '<div class="notice bad" style="border-radius:10px;margin-bottom:12px">' +
            esc(message) + '</div>' : '') +
          '<div class="field"><label for="pin">PIN</label>' +
            '<input id="pin" type="tel" inputmode="numeric" autocomplete="one-time-code" ' +
            'placeholder="••••" style="font-size:24px;text-align:center;letter-spacing:.4em"></div>' +
          '<button class="block" id="signin">Sign in</button>' +
          '<p class="muted small" style="margin-top:12px;text-align:center">' +
            'No PIN set yet? Leave it blank and press sign in — then set one straight away ' +
            'under More &rsaquo; Settings.</p>' +
        '</div>' +
      '</div>';
    el('signin').onclick = function () {
      var btn = el('signin');
      btn.disabled = true; btn.textContent = 'Checking…';
      signIn(el('pin').value || '').then(function (r) {
        if (!r.ok) { drawPinSignIn(r.message); return; }
        start();
      }).catch(function () {
        drawPinSignIn('Could not reach the shop. Sign in once with signal, then it works offline.');
      });
    };
    el('pin').addEventListener('keydown', function (e) {
      if (e.key === 'Enter') el('signin').click();
    });
  }

  /**
   * A phone that has opened the shop before paints it straight from its saved
   * copy and refreshes underneath, so nobody waits on the server to see the
   * till. A first visit still waits for boot.
   */
  function start() {
    var cached = LS.get('sf.boot', null);
    if (cached) { S.boot = cached; begin(); }
    return get('boot').then(function (res) {
      if (res && res.code === 'auth') { signOut(true); return; }
      if (res && res.ok === false && !res.retry && !cached) {
        // The shop answered and said no: do not blame the signal.
        paintSignIn(res.message || 'The shop did not open. Ask the owner.');
        return;
      }
      if (!res || res.ok === false) throw new Error('boot refused');
      S.boot = res.data;
      LS.set('sf.boot', res.data);
      if (cached) refreshBoot(); else begin();
    }).catch(function () {
      if (cached) { S.online = false; render(true); return; }
      paintSignIn('No signal, and this phone has not loaded the shop yet.');
    });
  }

  function refreshBoot() {
    S.vocab = S.boot.profile.vocab ? cleanVocab(S.boot.profile.vocab) : S.vocab;
    S.marketId = S.boot.marketId || S.marketId;
    paintTheme(S.boot.profile);
    render(true);
  }

  /**
   * An app installed from Chrome keeps the orientation it was installed with
   * (older installs say portrait) until Chrome refreshes its copy, which can
   * take days. Asking to rotate freely overrides that, so a phone turned on its
   * side goes landscape straight away. Harmless where it is not allowed.
   */
  function allowRotation() {
    try {
      if (window.matchMedia && matchMedia('(display-mode: standalone), (display-mode: fullscreen)').matches &&
          window.screen.orientation && window.screen.orientation.lock) {
        // window.screen: in this file `screen` is the screen registry above.
        var p = window.screen.orientation.lock('any');
        if (p && p.catch) p.catch(function () {});
      }
    } catch (e) { /* not available here */ }
  }

  function begin() {
    S.vocab = S.boot.profile.vocab ? cleanVocab(S.boot.profile.vocab) : S.vocab;
    S.marketId = S.boot.marketId || '';
    paintTheme(S.boot.profile);
    document.title = S.boot.profile.name + ' — StallFlow';
    S.ready = true;
    allowRotation();
    route();
    sync().then(warm);
    // The weekly copy of the sheet. The server does nothing unless a week has
    // passed; it runs in the background, long after the screen has loaded.
    if (can('settings')) setTimeout(function () { if (S.online) get('autoBackup').catch(function () {}); }, 20000);
  }

  function init() {
    if (!CFG.api) {
      el('view').innerHTML = '<div class="wrap"><div class="card"><h2>Not connected yet</h2>' +
        '<p class="sub">The <b>api</b> address is still blank in <code>config.js</code>. ' +
        'In the spreadsheet choose <b>StallFlow &rsaquo; Show my web address</b> and paste ' +
        'it in.</p></div></div>';
      return;
    }
    var saved = LS.get('sf.theme', null);
    if (saved) document.documentElement.setAttribute('data-theme', saved);
    var density = LS.get('sf.density', null);
    if (density) document.documentElement.setAttribute('data-density', density);

    var auth = LS.get('sf.auth', null);
    if (googleReturn()) { /* back from Google's own sign-in page: that takes it from here */ }
    else if (auth && auth.token) {
      S.token = auth.token; S.role = auth.role; S.user = auth.user || ''; start();
    }
    else paintSignIn();

    window.addEventListener('hashchange', route);
    window.addEventListener('online', function () {
      S.online = true; render(true); sync().then(warm);
    });
    window.addEventListener('offline', function () { S.online = false; render(true); });
    document.addEventListener('visibilitychange', function () {
      if (!document.hidden && S.ready) { allowRotation(); sync(); load(S.view); }
    });
    setInterval(function () { if (Outbox.pending().length) sync(); }, 30000);
  }

  return {
    // lifecycle
    init: init, start: start, speed: speed, render: render, load: load, go: go, route: route,
    signOut: signOut, forceSignOut: forceSignOut, toggleTheme: toggleTheme,
    // data
    state: S, write: write, sync: sync, get: get, post: post, retryGoogle: retryGoogle, googleRedirect: googleRedirect,
    cache: Cache, outbox: Outbox, site: SITE, ls: LS,
    // extension
    plugin: plugin, screen: screen, screens: screens, allScreens: allScreens,
    slot: slot, apply: apply, fire: fire, pluginOn: pluginOn, settingsOf: settingsOf,
    // helpers
    el: el, esc: esc, money: money, moneyShort: moneyShort, qty: qty, countOf: countOf,
    clock: clock, uid: uid, find: find, sellingAt: sellingAt, toast: toast, can: can, units: UNITS,
    openSheet: openSheet, closeSheet: closeSheet, openMore: openMore, getHelp: getHelp, supportButton: supportButton, collectOn: collectOn,
    install: install, dismissInstall: dismissInstall, applyUpdate: applyUpdate,
    checkUpdate: checkUpdate, repairUpdate: repairUpdate
  };
})();
