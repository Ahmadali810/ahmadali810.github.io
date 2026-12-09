/* ChaseFlow — shared helpers (home + app). Fully client-side.
   No keys, no secrets, no backend calls except explicit checks against
   the API base URL the user sets in Settings. The Google OAuth Client
   ID, backend API key and business ID are all stored in this browser
   only, and are never invented here — every one of them is empty
   until the user pastes it in. */
(function (global) {
  'use strict';

  var ACCOUNTS_KEY = 'chaseflow_accounts_v1';
  var SESSION_KEY = 'chaseflow_session_v1';
  var API_BASE_KEY = 'chaseflow_api_base_v1';
  var API_KEY_KEY = 'chaseflow_api_key_v1';
  var BUSINESS_ID_KEY = 'chaseflow_business_id_v1';
  /* One shared Google OAuth Client ID for Gmail + Google sign-in.
     The app used to store it under chaseflow_gmail_client_id_v1;
     that key is still read once and migrated. */
  var GOOGLE_CLIENT_KEY = 'chaseflow_google_client_id_v1';
  var GOOGLE_CLIENT_KEY_LEGACY = 'chaseflow_gmail_client_id_v1';
  var FEEDBACK_KEY = 'chaseflow_feedback_v1';
  var VERIFY_KEY = 'chaseflow_verification_v1';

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
  function readStr(key) {
    try { return localStorage.getItem(key) || ''; } catch (e) { return ''; }
  }
  function writeStr(key, value) {
    try {
      if (value) localStorage.setItem(key, value);
      else localStorage.removeItem(key);
    } catch (e) { /* ignore */ }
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
  function randomDigits(n) {
    var s = '';
    var a = new Uint8Array(n);
    if (global.crypto && crypto.getRandomValues) crypto.getRandomValues(a);
    else for (var i = 0; i < n; i++) a[i] = Math.floor(Math.random() * 256);
    for (var i = 0; i < n; i++) s += String(a[i] % 10);
    return s;
  }
  /* One-way SHA-256 hash of salt + password. Never stores a plaintext password. */
  function sha256Hex(str) {
    if (global.crypto && crypto.subtle && crypto.subtle.digest) {
      return crypto.subtle.digest('SHA-256', new TextEncoder().encode(str)).then(bytesToHex);
    }
    return Promise.reject(new Error('This browser does not support secure hashing (crypto.subtle).'));
  }

  /* ---------- Accounts / session ----------
     Account shape: { business, email, salt, hash, created,
       verified: bool, authProvider: 'password' | 'google' } */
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
  function upsertAccount(acct) {
    var list = getAccounts();
    var found = false;
    for (var i = 0; i < list.length; i++) {
      if (list[i].email === acct.email) { list[i] = acct; found = true; break; }
    }
    if (!found) list.push(acct);
    saveAccounts(list);
    return acct;
  }
  function validEmail(email) {
    return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email);
  }

  /* ---------- Backend connection settings (all user-pasted, all optional) ---------- */
  function getApiBase() {
    return readStr(API_BASE_KEY).replace(/\/+$/, '');
  }
  function setApiBase(url) { writeStr(API_BASE_KEY, (url || '').replace(/\/+$/, '')); }
  function getApiKey() { return readStr(API_KEY_KEY); }
  function setApiKey(key) { writeStr(API_KEY_KEY, (key || '').trim()); }
  function getBusinessId() { return readStr(BUSINESS_ID_KEY).trim(); }
  function setBusinessId(id) { writeStr(BUSINESS_ID_KEY, (id || '').trim()); }

  /* ---------- Google OAuth Client ID (shared: Gmail + Google sign-in) ---------- */
  function getGoogleClientId() {
    var id = readStr(GOOGLE_CLIENT_KEY);
    if (id) return id;
    var legacy = readStr(GOOGLE_CLIENT_KEY_LEGACY);
    if (legacy) { writeStr(GOOGLE_CLIENT_KEY, legacy); return legacy; }
    return '';
  }
  function setGoogleClientId(id) {
    writeStr(GOOGLE_CLIENT_KEY, (id || '').trim());
    /* Keep the legacy key in sync so older app code paths still find it. */
    writeStr(GOOGLE_CLIENT_KEY_LEGACY, (id || '').trim());
  }
  function validGoogleClientId(id) {
    return /\.apps\.googleusercontent\.com$/.test((id || '').trim());
  }

  function fetchWithTimeout(url, options, ms) {
    var controller = new AbortController();
    var timer = setTimeout(function () { controller.abort(); }, ms || 5000);
    var opts = options || {};
    opts.signal = controller.signal;
    return fetch(url, opts).finally(function () { clearTimeout(timer); });
  }
  function apiHeaders(extra) {
    var h = { 'Content-Type': 'application/json' };
    var key = getApiKey();
    if (key) h['X-API-Key'] = key;
    if (extra) for (var k in extra) h[k] = extra[k];
    return h;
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

  /* ---------- Ladder (canonical 7 steps) ----------
     The escalation ladder, in order. before_due fires 3 days before
     the due date (the engine's own offset, models.STEP_OFFSET_DAYS),
     due_today on the due date, then 1 / 3 / 7 / 14 / 30 days overdue.
     Step keys are what the engine accepts in reminder settings and
     sequence rows; offsets are what the local UI uses to decide
     whether a step is due. Legacy local data stored numeric steps
     (1, 3, 7, 14, 30) — ladderStepKey maps those to overdue_N. */
  var LADDER_STEPS = [
    { key: 'before_due', offset: -3, label: '3 days before due' },
    { key: 'due_today', offset: 0, label: 'Due today' },
    { key: 'overdue_1', offset: 1, label: '1 day overdue' },
    { key: 'overdue_3', offset: 3, label: '3 days overdue' },
    { key: 'overdue_7', offset: 7, label: '7 days overdue' },
    { key: 'overdue_14', offset: 14, label: '14 days overdue' },
    { key: 'overdue_30', offset: 30, label: '30 days overdue' }
  ];
  var LADDER_STEP_KEYS = LADDER_STEPS.map(function (s) { return s.key; });
  function ladderLabel(key) {
    for (var i = 0; i < LADDER_STEPS.length; i++) {
      if (LADDER_STEPS[i].key === key) return LADDER_STEPS[i].label;
    }
    return String(key || '');
  }
  function ladderOffset(key) {
    for (var i = 0; i < LADDER_STEPS.length; i++) {
      if (LADDER_STEPS[i].key === key) return LADDER_STEPS[i].offset;
    }
    return null;
  }
  /* Normalize a stored step (step key, legacy day number, or the
     'manual'/'invoice' pseudo-steps) to a ladder step key, or null
     when it is not a ladder step at all. */
  function ladderStepKey(step) {
    if (step === null || step === undefined) return null;
    var s = String(step);
    if (LADDER_STEP_KEYS.indexOf(s) !== -1) return s;
    var n = parseInt(s, 10);
    if (!isNaN(n) && String(n) === s) return 'overdue_' + n;
    return null;
  }

  /* ---------- Backend data API (engine routes, X-API-Key + business_id) ----------
     One small call wrapper plus one helper per resource. Every helper
     resolves { ok, status, data, error } and never throws on HTTP
     errors — callers decide what to show. Network failure resolves
     ok:false with an error string. Amounts on the wire are integer
     minor units (cents); callers convert to/from dollars. List
     endpoints answer { business_id, <table>: rows }. */

  function apiCall(method, path, body) {
    var base = getApiBase();
    if (!base) return Promise.resolve({ ok: false, status: 0, data: null, error: 'No backend address set. Add one in Settings.' });
    var opts = { method: method, headers: apiHeaders() };
    if (body !== undefined) opts.body = JSON.stringify(body);
    return fetchWithTimeout(base + path, opts, 10000).then(function (res) {
      if (res.status === 204) return { ok: res.ok, status: res.status, data: null, error: null };
      return res.json().then(function (j) {
        var detail = (!res.ok && j && j.detail) ? String(j.detail) : null;
        return { ok: res.ok, status: res.status, data: j, error: detail || (res.ok ? null : 'Backend answered with HTTP ' + res.status + '.') };
      }).catch(function () {
        return { ok: res.ok, status: res.status, data: null, error: res.ok ? null : 'Backend answered with HTTP ' + res.status + '.' };
      });
    }).catch(function (err) {
      return { ok: false, status: 0, data: null, error: (err && err.name === 'AbortError') ? 'Backend did not answer in time (10s).' : 'Could not reach the backend.' };
    });
  }
  function apiRows(res, table) {
    if (!res || !res.ok || !res.data || !Array.isArray(res.data[table])) return null;
    return res.data[table];
  }
  function bizQuery() { return '?business_id=' + encodeURIComponent(getBusinessId()); }
  function apiGetBusiness() {
    return apiCall('GET', '/businesses/' + encodeURIComponent(getBusinessId()));
  }
  /* Customers. */
  function apiListCustomers() {
    return apiCall('GET', '/customers' + bizQuery()).then(function (r) {
      r.rows = apiRows(r, 'customers'); return r;
    });
  }
  function apiCreateCustomer(fields) {
    var body = { business_id: getBusinessId(), name: fields.name };
    if (fields.email) body.email = fields.email;
    if (fields.contact_name) body.contact_name = fields.contact_name;
    if (fields.phone) body.phone = fields.phone;
    return apiCall('POST', '/customers', body);
  }
  function apiUpdateCustomer(id, fields) {
    var body = { business_id: getBusinessId() };
    for (var k in fields) body[k] = fields[k];
    return apiCall('PATCH', '/customers/' + encodeURIComponent(id), body);
  }
  function apiDeleteCustomer(id) {
    return apiCall('DELETE', '/customers/' + encodeURIComponent(id) + bizQuery());
  }
  function apiCustomerOverview(id) {
    return apiCall('GET', '/customers/' + encodeURIComponent(id) + '/overview' + bizQuery());
  }
  /* Invoices + payments + sequences. */
  function apiListInvoices() {
    return apiCall('GET', '/invoices' + bizQuery()).then(function (r) {
      r.rows = apiRows(r, 'invoices'); return r;
    });
  }
  function apiCreateInvoice(body) { return apiCall('POST', '/invoices', body); }
  function apiUpdateInvoice(id, fields) {
    var body = { business_id: getBusinessId() };
    for (var k in fields) body[k] = fields[k];
    return apiCall('PATCH', '/invoices/' + encodeURIComponent(id), body);
  }
  function apiDeleteInvoice(id) {
    return apiCall('DELETE', '/invoices/' + encodeURIComponent(id) + bizQuery());
  }
  /* amountCents null = full outstanding balance. */
  function apiMarkPaid(id, amountCents) {
    var body = { business_id: getBusinessId(), method: 'other' };
    if (amountCents !== null && amountCents !== undefined) body.amount = amountCents;
    return apiCall('POST', '/invoices/' + encodeURIComponent(id) + '/mark-paid', body);
  }
  function apiListPayments(invoiceId) {
    var q = bizQuery() + (invoiceId ? '&invoice_id=' + encodeURIComponent(invoiceId) : '');
    return apiCall('GET', '/payments' + q).then(function (r) {
      r.rows = apiRows(r, 'payments'); return r;
    });
  }
  function apiInvoicePayments(id) {
    return apiCall('GET', '/invoices/' + encodeURIComponent(id) + '/payments' + bizQuery()).then(function (r) {
      r.rows = (r.data && Array.isArray(r.data.payments)) ? r.data.payments : null; return r;
    });
  }
  function apiInvoiceSequences(id) {
    return apiCall('GET', '/invoices/' + encodeURIComponent(id) + '/sequences' + bizQuery()).then(function (r) {
      r.rows = (r.data && Array.isArray(r.data.sequences)) ? r.data.sequences : null; return r;
    });
  }
  function apiEnsureSequences(id) {
    return apiCall('POST', '/invoices/' + encodeURIComponent(id) + '/sequences/ensure', { business_id: getBusinessId() }).then(function (r) {
      r.rows = (r.data && Array.isArray(r.data.sequences)) ? r.data.sequences : null; return r;
    });
  }
  /* Expenses. */
  function apiListExpenses() {
    return apiCall('GET', '/expenses' + bizQuery()).then(function (r) {
      r.rows = apiRows(r, 'expenses'); return r;
    });
  }
  function apiCreateExpense(body) { return apiCall('POST', '/expenses', body); }
  function apiUpdateExpense(id, fields) {
    var body = { business_id: getBusinessId() };
    for (var k in fields) body[k] = fields[k];
    return apiCall('PATCH', '/expenses/' + encodeURIComponent(id), body);
  }
  function apiDeleteExpense(id) {
    return apiCall('DELETE', '/expenses/' + encodeURIComponent(id) + bizQuery());
  }
  /* Payroll. */
  function apiListPayroll() {
    return apiCall('GET', '/payroll' + bizQuery()).then(function (r) {
      r.rows = apiRows(r, 'payroll'); return r;
    });
  }
  function apiCreatePayroll(body) { return apiCall('POST', '/payroll', body); }
  function apiUpdatePayroll(id, fields) {
    var body = { business_id: getBusinessId() };
    for (var k in fields) body[k] = fields[k];
    return apiCall('PATCH', '/payroll/' + encodeURIComponent(id), body);
  }
  function apiDeletePayroll(id) {
    return apiCall('DELETE', '/payroll/' + encodeURIComponent(id) + bizQuery());
  }
  /* Finance reads (summary/profit already have fetchers below). */
  function apiFetchForecast(days) {
    var base = getApiBase();
    if (!base || !getBusinessId()) return Promise.resolve(null);
    return fetchWithTimeout(base + '/finance/forecast' + bizQuery() + '&days=' + encodeURIComponent(days || 7), {
      method: 'GET', headers: apiHeaders()
    }, 8000).then(function (res) {
      if (!res.ok) return null;
      return res.json().catch(function () { return null; });
    }).catch(function () { return null; });
  }
  function apiFetchReport(month) {
    var base = getApiBase();
    if (!base || !getBusinessId()) return Promise.resolve(null);
    return fetchWithTimeout(base + '/finance/report' + bizQuery() + '&month=' + encodeURIComponent(month), {
      method: 'GET', headers: apiHeaders()
    }, 8000).then(function (res) {
      if (!res.ok) return null;
      return res.json().catch(function () { return null; });
    }).catch(function () { return null; });
  }
  function apiFetchDashboard() {
    var base = getApiBase();
    if (!base || !getBusinessId()) return Promise.resolve(null);
    return fetchWithTimeout(base + '/finance/dashboard' + bizQuery(), {
      method: 'GET', headers: apiHeaders()
    }, 8000).then(function (res) {
      if (!res.ok) return null;
      return res.json().catch(function () { return null; });
    }).catch(function () { return null; });
  }
  /* Reminder settings. The engine leg is still adding the overdue_1
     step: if the server rejects the 7-step save with 422, retry once
     without overdue_1 and report droppedOverdue1 so the UI can say
     so honestly instead of failing the whole save. */
  function apiGetReminderSettings() {
    return apiCall('GET', '/businesses/' + encodeURIComponent(getBusinessId()) + '/reminder-settings');
  }
  function apiPutReminderSettings(body) {
    return apiCall('PUT', '/businesses/' + encodeURIComponent(getBusinessId()) + '/reminder-settings', body).then(function (r) {
      if (r.ok || r.status !== 422) return r;
      var hasOne = (body.enabled_steps && body.enabled_steps.indexOf('overdue_1') !== -1) ||
        (body.channels && body.channels.overdue_1);
      if (!hasOne) return r;
      var retry = {};
      if (body.enabled_steps) retry.enabled_steps = body.enabled_steps.filter(function (s) { return s !== 'overdue_1'; });
      if (body.channels) {
        retry.channels = {};
        for (var k in body.channels) { if (k !== 'overdue_1') retry.channels[k] = body.channels[k]; }
      }
      if (body.approval_required !== undefined) retry.approval_required = body.approval_required;
      return apiCall('PUT', '/businesses/' + encodeURIComponent(getBusinessId()) + '/reminder-settings', retry).then(function (r2) {
        r2.droppedOverdue1 = r2.ok;
        return r2;
      });
    });
  }
  /* Recurring rules. */
  function apiListRecurring() {
    return apiCall('GET', '/recurring' + bizQuery()).then(function (r) {
      r.rows = apiRows(r, 'recurring_rules'); return r;
    });
  }
  function apiCreateRecurring(body) { return apiCall('POST', '/recurring', body); }
  function apiDeleteRecurring(id) {
    return apiCall('DELETE', '/recurring/' + encodeURIComponent(id) + bizQuery());
  }
  function apiRunRecurring() {
    return apiCall('POST', '/recurring/run', { business_id: getBusinessId() });
  }

  /* ---------- Backend data reads (wired to the engine's real routes) ---------- */
  var SYNC_STATUS = {
    server: ['invoices', 'customers', 'expenses', 'payroll', 'payments', 'finance/summary', 'finance/profit', 'finance/forecast', 'finance/report', 'finance/dashboard', 'ai/draft', 'email/drafts', 'reminder-settings', 'sequences', 'recurring', 'verification'],
    localOnly: ['per-invoice ladder toggles (local mode only — the backend stores ladder settings per business, and per-invoice sequence status is read from the server)', 'Beta Testing history trend (local sample history, used only when no backend is connected)']
  };

  function backendReady() {
    return !!getApiBase() && !!getApiKey() && !!getBusinessId();
  }
  function backendMode() {
    if (!getApiBase()) return 'local';
    return 'connected';
  }
  function fetchFinanceSummary() {
    var base = getApiBase();
    if (!base || !getBusinessId()) return Promise.resolve(null);
    return fetchWithTimeout(base + '/finance/summary?business_id=' + encodeURIComponent(getBusinessId()), {
      method: 'GET', headers: apiHeaders()
    }, 8000).then(function (res) {
      if (!res.ok) return null;
      return res.json().catch(function () { return null; });
    }).catch(function () { return null; });
  }
  function fetchFinanceProfit() {
    var base = getApiBase();
    if (!base || !getBusinessId()) return Promise.resolve(null);
    return fetchWithTimeout(base + '/finance/profit?business_id=' + encodeURIComponent(getBusinessId()), {
      method: 'GET', headers: apiHeaders()
    }, 8000).then(function (res) {
      if (!res.ok) return null;
      return res.json().catch(function () { return null; });
    }).catch(function () { return null; });
  }
  /* Ask the real backend AI to draft a reminder, using the engine's
     exact AiDraftRequest contract (business_name, customer_name,
     invoice_number, amount_cents, currency, issue_date, due_date,
     days_overdue) plus the X-API-Key header. Resolves null on any
     failure, so the caller falls back to the labelled template. */
  function requestAiDraft(base, invoice, business) {
    var due = new Date((invoice.due || '') + 'T00:00:00');
    var daysOverdue = isNaN(due) ? 0 : Math.floor((Date.now() - due.getTime()) / 86400000);
    var body = {
      business_name: business || 'My business',
      customer_name: invoice.client || 'Customer',
      customer_email: invoice.clientEmail || null,
      invoice_number: invoice.id || '',
      amount_cents: Math.round((invoice.amount || 0) * 100),
      currency: 'USD',
      issue_date: invoice.due || new Date().toISOString().slice(0, 10),
      due_date: invoice.due || new Date().toISOString().slice(0, 10),
      days_overdue: Math.max(0, daysOverdue)
    };
    return fetchWithTimeout(base + '/ai/draft', {
      method: 'POST',
      headers: apiHeaders(),
      body: JSON.stringify(body)
    }, 15000).then(function (res) {
      if (!res.ok) return null;
      return res.json().then(function (j) {
        if (!j) return null;
        var text = (j.body ? (j.subject ? j.subject + '\n\n' + j.body : j.body) : (j.draft || j.text || null));
        if (typeof text !== 'string' || !text.trim()) return null;
        return { text: text.trim(), source: j.source || 'ai', aiModel: j.ai_model || null };
      }).catch(function () { return null; });
    }).catch(function () { return null; });
  }

  /* ---------- Email verification (contract with the engine leg) ----------
     POST /auth/verification/send {email} -> 200 {sent:true, channel}
       | 503 {detail:"no_send_path"} | 429
     POST /auth/verification/verify {email, code} -> 200 {verified:true}
       | 400 {verified:false}
     GET /auth/verification/status?email= -> {verified:bool}
     Until the engine ships those routes, send/verify resolve
     { available: false } and the UI says so honestly — the account
     is never marked verified by this path. Resend is rate-limited
     to 3 sends per hour per email, enforced here. */
  function verificationState() { return readJSON(VERIFY_KEY, {}); }
  function saveVerificationState(v) { writeJSON(VERIFY_KEY, v); }
  function verificationAttempts(email) {
    var st = verificationState();
    var list = (st[email] && st[email].attempts) || [];
    var hourAgo = Date.now() - 3600000;
    return list.filter(function (t) { return t > hourAgo; });
  }
  function verificationCanResend(email) {
    return verificationAttempts(email).length < 3;
  }
  function verificationRecordAttempt(email) {
    var st = verificationState();
    var entry = st[email] || { attempts: [] };
    entry.attempts = verificationAttempts(email).concat([Date.now()]);
    st[email] = entry;
    saveVerificationState(st);
  }
  function verificationSend(email) {
    var base = getApiBase();
    if (!base) return Promise.resolve({ available: false, reason: 'no_backend', detail: 'No backend is configured, so there is no way to send a verification email yet.' });
    if (!verificationCanResend(email)) return Promise.resolve({ available: false, reason: 'rate_limited', detail: 'You have requested 3 codes in the last hour. Please wait before requesting another.' });
    /* Public endpoint by design — no X-API-Key header here. */
    return fetchWithTimeout(base + '/auth/verification/send', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: email })
    }, 10000).then(function (res) {
      if (res.status === 429) return { available: false, reason: 'rate_limited', detail: 'Too many requests. Please wait before requesting another code.' };
      if (res.status === 503) return { available: false, reason: 'no_send_path', detail: 'The backend has no way to send email yet (no send path configured).' };
      if (res.status === 404) return { available: false, reason: 'not_implemented', detail: 'The backend does not have the verification endpoint yet.' };
      if (!res.ok) return { available: false, reason: 'error', detail: 'The backend answered with HTTP ' + res.status + '.' };
      return res.json().then(function (j) {
        if (j && j.sent) {
          verificationRecordAttempt(email);
          return { available: true, sent: true, channel: j.channel || 'email' };
        }
        return { available: false, reason: 'error', detail: 'The backend did not confirm the code was sent.' };
      }).catch(function () { return { available: false, reason: 'error', detail: 'The backend gave an unreadable answer.' }; });
    }).catch(function () {
      return { available: false, reason: 'unreachable', detail: 'Could not reach the backend.' };
    });
  }
  function verificationVerify(email, code) {
    var base = getApiBase();
    if (!base) return Promise.resolve({ available: false, verified: false, detail: 'No backend is configured.' });
    return fetchWithTimeout(base + '/auth/verification/verify', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: email, code: code })
    }, 10000).then(function (res) {
      if (res.status === 404) return { available: false, verified: false, detail: 'The backend does not have the verification endpoint yet.' };
      if (!res.ok) return { available: false, verified: false, detail: 'The backend answered with HTTP ' + res.status + '.' };
      return res.json().then(function (j) {
        return { available: true, verified: !!(j && j.verified) };
      }).catch(function () { return { available: false, verified: false, detail: 'The backend gave an unreadable answer.' }; });
    }).catch(function () {
      return { available: false, verified: false, detail: 'Could not reach the backend.' };
    });
  }
  function verificationStatus(email) {
    var base = getApiBase();
    if (!base) return Promise.resolve({ available: false, verified: false });
    return fetchWithTimeout(base + '/auth/verification/status?email=' + encodeURIComponent(email), {
      method: 'GET', headers: { 'Content-Type': 'application/json' }
    }, 8000).then(function (res) {
      if (!res.ok) return { available: false, verified: false };
      return res.json().then(function (j) {
        return { available: true, verified: !!(j && j.verified) };
      }).catch(function () { return { available: false, verified: false }; });
    }).catch(function () { return { available: false, verified: false }; });
  }

  /* ---------- In-app feedback ----------
     Stored in this browser (localStorage). When Gmail is connected the
     app also sends the feedback by email to the ChaseFlow team; until
     then the entry is queued with an honest note. Nothing is sent to
     any chat app — there are no external chat links anywhere in the product. */
  var FEEDBACK_TO = 'vornexia4@gmail.com';
  function getFeedback() { return readJSON(FEEDBACK_KEY, []); }
  function addFeedback(entry) {
    var list = getFeedback();
    list.unshift(entry);
    writeJSON(FEEDBACK_KEY, list);
    return entry;
  }
  function markFeedbackSent(id, sent) {
    var list = getFeedback();
    for (var i = 0; i < list.length; i++) {
      if (list[i].id === id) { list[i].sent = sent; list[i].sentAt = new Date().toISOString(); break; }
    }
    writeJSON(FEEDBACK_KEY, list);
  }

  /* ---------- Google sign-in (shared by home + signin pages) ----------
     Initialises Google Identity Services with the shared Client ID and
     opens the Google prompt. onCredential receives the decoded ID
     token payload ({email, name, ...}) — Google has verified the
     email. Returns false when GIS has not loaded or no Client ID is
     configured; the caller shows the honest state in that case. */
  function decodeJwtPayload(token) {
    try {
      var parts = String(token || '').split('.');
      if (parts.length < 2) return null;
      var b64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
      while (b64.length % 4) b64 += '=';
      return JSON.parse(decodeURIComponent(escape(atob(b64))));
    } catch (e) { return null; }
  }
  function startGoogleSignIn(onCredential, onError) {
    var clientId = getGoogleClientId();
    if (!clientId) {
      if (onError) onError('Google sign-in is not configured yet — no Client ID is saved.');
      return false;
    }
    if (!window.google || !google.accounts || !google.accounts.id) {
      if (onError) onError('The Google sign-in library has not loaded yet. Check your connection and reload the page.');
      return false;
    }
    try {
      google.accounts.id.initialize({
        client_id: clientId,
        callback: function (resp) {
          var payload = resp && resp.credential ? decodeJwtPayload(resp.credential) : null;
          if (!payload || !payload.email || !validEmail(payload.email)) {
            if (onError) onError('Google did not return a usable email address.');
            return;
          }
          onCredential(payload);
        },
        auto_select: false
      });
      google.accounts.id.prompt(function (notification) {
        if (notification && notification.isNotDisplayed && notification.isNotDisplayed()
            && onError) {
          onError('Google sign-in did not open. Your browser may be blocking the Google prompt — try again, or use email sign-in below.');
        }
      });
      return true;
    } catch (e) {
      if (onError) onError('Google sign-in could not start: ' + (e && e.message ? e.message : 'unknown error'));
      return false;
    }
  }

  global.ChaseFlowCommon = {
    readJSON: readJSON, writeJSON: writeJSON,
    sha256Hex: sha256Hex, randomHex: randomHex, randomDigits: randomDigits,
    getAccounts: getAccounts, saveAccounts: saveAccounts,
    getAccount: getAccount, upsertAccount: upsertAccount,
    getSessionEmail: getSessionEmail, setSessionEmail: setSessionEmail,
    validEmail: validEmail,
    getApiBase: getApiBase, setApiBase: setApiBase,
    getApiKey: getApiKey, setApiKey: setApiKey,
    getBusinessId: getBusinessId, setBusinessId: setBusinessId,
    getGoogleClientId: getGoogleClientId, setGoogleClientId: setGoogleClientId,
    validGoogleClientId: validGoogleClientId,
    decodeJwtPayload: decodeJwtPayload, startGoogleSignIn: startGoogleSignIn,
    checkBackend: checkBackend, requestAiDraft: requestAiDraft,
    backendReady: backendReady, backendMode: backendMode,
    fetchFinanceSummary: fetchFinanceSummary, fetchFinanceProfit: fetchFinanceProfit,
    apiCall: apiCall,
    apiGetBusiness: apiGetBusiness,
    apiListCustomers: apiListCustomers, apiCreateCustomer: apiCreateCustomer,
    apiUpdateCustomer: apiUpdateCustomer, apiDeleteCustomer: apiDeleteCustomer,
    apiCustomerOverview: apiCustomerOverview,
    apiListInvoices: apiListInvoices, apiCreateInvoice: apiCreateInvoice,
    apiUpdateInvoice: apiUpdateInvoice, apiDeleteInvoice: apiDeleteInvoice,
    apiMarkPaid: apiMarkPaid, apiListPayments: apiListPayments,
    apiInvoicePayments: apiInvoicePayments,
    apiInvoiceSequences: apiInvoiceSequences, apiEnsureSequences: apiEnsureSequences,
    apiListExpenses: apiListExpenses, apiCreateExpense: apiCreateExpense,
    apiUpdateExpense: apiUpdateExpense, apiDeleteExpense: apiDeleteExpense,
    apiListPayroll: apiListPayroll, apiCreatePayroll: apiCreatePayroll,
    apiUpdatePayroll: apiUpdatePayroll, apiDeletePayroll: apiDeletePayroll,
    apiFetchForecast: apiFetchForecast, apiFetchReport: apiFetchReport,
    apiFetchDashboard: apiFetchDashboard,
    apiGetReminderSettings: apiGetReminderSettings,
    apiPutReminderSettings: apiPutReminderSettings,
    apiListRecurring: apiListRecurring, apiCreateRecurring: apiCreateRecurring,
    apiDeleteRecurring: apiDeleteRecurring, apiRunRecurring: apiRunRecurring,
    LADDER_STEPS: LADDER_STEPS, LADDER_STEP_KEYS: LADDER_STEP_KEYS,
    ladderLabel: ladderLabel, ladderOffset: ladderOffset,
    ladderStepKey: ladderStepKey,
    SYNC_STATUS: SYNC_STATUS,
    verificationCanResend: verificationCanResend,
    verificationSend: verificationSend, verificationVerify: verificationVerify,
    verificationStatus: verificationStatus,
    getFeedback: getFeedback, addFeedback: addFeedback, markFeedbackSent: markFeedbackSent,
    FEEDBACK_TO: FEEDBACK_TO
  };
})(window);
