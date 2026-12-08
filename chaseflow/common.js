/* ChaseFlow — shared helpers (home + app). Fully client-side.
   No keys, no secrets, no backend calls except an explicit health/AI
   status check against the API base URL the user sets in Settings. */
(function (global) {
  'use strict';

  var ACCOUNTS_KEY = 'chaseflow_accounts_v1';
  var SESSION_KEY = 'chaseflow_session_v1';
  var API_BASE_KEY = 'chaseflow_api_base_v1';

  function readJSON(key, fallback) {
    try {
      var raw = localStorage.getItem(key);
      if (!raw) return fallback;
      var v = JSON.parse(raw);
      return v === null || v === undefined ? fallback : v;
    } catch (e) { return fallback; }
  }
  function writeJSON(key, value) {
    try { localStorage.setItem(key, JSON.stringify(value)); } catch (e) { /* storage unavailable */ }
  }

  function bytesToHex(buf) {
    return Array.prototype.map.call(new Uint8Array(buf), function (b) {
      return ('0' + b.toString(16)).slice(-2);
    }).join('');
  }
  function randomHex(n) {
    var a = new Uint8Array(n);
    if (global.crypto && crypto.getRandomValues) crypto.getRandomValues(a);
    else for (var i = 0; i < n; i++) a[i] = Math.floor(Math.random() * 256);
    return bytesToHex(a.buffer);
  }
  /* One-way SHA-256 hash of salt + password. Never stores a plaintext password. */
  function sha256Hex(str) {
    if (global.crypto && crypto.subtle && crypto.subtle.digest) {
      return crypto.subtle.digest('SHA-256', new TextEncoder().encode(str)).then(bytesToHex);
    }
    return Promise.reject(new Error('This browser does not support secure hashing (crypto.subtle).'));
  }

  /* ---------- Accounts / session ---------- */
  function getAccounts() { return readJSON(ACCOUNTS_KEY, []); }
  function saveAccounts(list) { writeJSON(ACCOUNTS_KEY, list); }
  function getSessionEmail() {
    try { return localStorage.getItem(SESSION_KEY) || null; } catch (e) { return null; }
  }
  function setSessionEmail(email) {
    try {
      if (email) localStorage.setItem(SESSION_KEY, email);
      else localStorage.removeItem(SESSION_KEY);
    } catch (e) { /* ignore */ }
  }
  function getAccount(email) {
    var list = getAccounts();
    for (var i = 0; i < list.length; i++) {
      if (list[i].email === email) return list[i];
    }
    return null;
  }
  function validEmail(email) {
    return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email);
  }

  /* ---------- API base URL (hosted backend) ---------- */
  function getApiBase() {
    try { return (localStorage.getItem(API_BASE_KEY) || '').replace(/\/+$/, ''); } catch (e) { return ''; }
  }
  function setApiBase(url) {
    try {
      if (url) localStorage.setItem(API_BASE_KEY, url.replace(/\/+$/, ''));
      else localStorage.removeItem(API_BASE_KEY);
    } catch (e) { /* ignore */ }
  }

  function fetchWithTimeout(url, options, ms) {
    var controller = new AbortController();
    var timer = setTimeout(function () { controller.abort(); }, ms || 5000);
    var opts = options || {};
    opts.signal = controller.signal;
    return fetch(url, opts).finally(function () { clearTimeout(timer); });
  }
  /* ---------- Backend status ----------
     Pings {base}/health and {base}/ai/status with a short timeout.
     Returns { connected: bool, aiStatus: 'off'|'invalid'|'on', aiConfigured: bool, error: string|null }.
     aiStatus is read from the backend's own /ai/status report:
       - off:     no key configured on the backend
       - invalid: a key is configured but the provider rejects it (e.g. 401)
       - on:      a key is configured and verified working
     Never reports connected unless the server actually answered, and never
     reports AI on unless the backend says its key works. */
  function parseAiStatus(j) {
    if (!j || typeof j !== 'object') return 'off';
    var s = String(j.status || j.state || j.aiStatus || '').toLowerCase();
    if (s === 'on' || s === 'ok' || s === 'working' || s === 'valid') return 'on';
    if (s === 'invalid' || s === 'invalid_key' || s === 'unauthorized' || s === 'error') return 'invalid';
    if (s === 'off' || s === 'not_configured' || s === 'no_key' || s === 'disabled') return 'off';
    if (j.valid === true) return 'on';
    if (j.valid === false) return 'invalid';
    if (j.error && /invalid|unauthorized|401/i.test(String(j.error))) return 'invalid';
    if (j.configured === true || j.aiConfigured === true || j.ai === true || j.enabled === true) return 'on';
    return 'off';
  }
  function checkBackend() {
    var base = getApiBase();
    if (!base) return Promise.resolve({ connected: false, aiStatus: 'off', aiConfigured: false, error: 'No backend address set. Add one in Settings.' });
    return fetchWithTimeout(base + '/health', { method: 'GET' }, 5000).then(function (res) {
      if (!res.ok) return { connected: false, aiStatus: 'off', aiConfigured: false, error: 'Backend answered with HTTP ' + res.status + '.' };
      return fetchWithTimeout(base + '/ai/status', { method: 'GET' }, 5000).then(function (r2) {
        if (!r2.ok) return { connected: true, aiStatus: 'off', aiConfigured: false, error: null };
        return r2.json().then(function (j) {
          var st = parseAiStatus(j);
          return { connected: true, aiStatus: st, aiConfigured: st === 'on', error: null };
        }).catch(function () { return { connected: true, aiStatus: 'off', aiConfigured: false, error: null }; });
      }).catch(function () { return { connected: true, aiStatus: 'off', aiConfigured: false, error: null }; });
    }).catch(function (err) {
      var msg = (err && err.name === 'AbortError')
        ? 'Backend did not answer in time (5s). It may be off or unreachable from this page.'
        : 'Could not reach the backend. Check the address, and that the backend is running and reachable from the web.';
      return { connected: false, aiStatus: 'off', aiConfigured: false, error: msg };
    });
  }
  /* Ask the real backend AI to draft a reminder. Resolves null on any failure. */
  function requestAiDraft(base, invoice, business) {
    return fetchWithTimeout(base + '/ai/draft', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ invoice: invoice, business: business })
    }, 15000).then(function (res) {
      if (!res.ok) return null;
      return res.json().then(function (j) {
        if (!j) return null;
        var t = j.draft || j.text || j.message || null;
        return (typeof t === 'string' && t.trim()) ? t.trim() : null;
      }).catch(function () { return null; });
    }).catch(function () { return null; });
  }

  global.ChaseFlowCommon = {
    readJSON: readJSON, writeJSON: writeJSON,
    sha256Hex: sha256Hex, randomHex: randomHex,
    getAccounts: getAccounts, saveAccounts: saveAccounts,
    getAccount: getAccount, getSessionEmail: getSessionEmail, setSessionEmail: setSessionEmail,
    validEmail: validEmail,
    getApiBase: getApiBase, setApiBase: setApiBase,
    checkBackend: checkBackend, requestAiDraft: requestAiDraft
  };
})(window);
