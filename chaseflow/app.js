/* ChaseFlow beta app — client-side.
   Auth: beta-local accounts (SHA-256 hashed passwords, localStorage).
   Data: per-account, localStorage only, unless a backend is configured
   in Settings (finance + AI reads go to the engine's real routes).
   Email: real Gmail API via Google Identity Services + gapi (user's own
   OAuth Client ID). Backend: optional hosted API base URL from Settings.
   No API keys anywhere in this file. No fake sends, no fake states. */
(function () {
  'use strict';
  var C = window.ChaseFlowCommon;

  /* ---------- Auth guard ---------- */
  var sessionEmail = C.getSessionEmail();
  var account = sessionEmail ? C.getAccount(sessionEmail) : null;
  if (!account) { window.location.href = 'signin.html'; return; }

  var DATA_KEY = 'chaseflow_data_v1_' + encodeURIComponent(account.email);
  var VERIFY_CODE_KEY = 'chaseflow_verify_code_v1';
  var DAY = 86400000;
  /* Canonical 7-step ladder (common.js): before_due (3 days before
     due), due_today, overdue_1/3/7/14/30. Step keys are what the
     engine accepts; offsets are days relative to the due date. */
  var LADDER_STEPS = C.LADDER_STEPS;

  function $(id) { return document.getElementById(id); }
  function field(f, n) { return f.elements.namedItem(n); }
  function round2(n) { return Math.round((+n || 0) * 100) / 100; }
  /* Currency symbol follows the business currency: the beta seed
     business is GBP, and the backend's home_currency overrides the
     default below when a backend is connected. Unknown codes fall
     back to $. */
  var CURRENCY_SYMBOLS = { GBP: '\u00A3', USD: '$', EUR: '\u20AC', PKR: 'Rs ', AED: 'AED ', INR: '\u20B9' };
  function currencySymbol() {
    var c = String(serverCurrency || 'GBP').toUpperCase();
    return CURRENCY_SYMBOLS[c] || '$';
  }
  function money(n) {
    var v = Math.round(n || 0);
    var sym = currencySymbol();
    var sign = v < 0 ? '\u2212' + sym : sym;
    return sign + Math.abs(v).toLocaleString('en-US');
  }
  function moneyExact(n) {
    var v = round2(n || 0);
    var sym = currencySymbol();
    var sign = v < 0 ? '\u2212' + sym : sym;
    return sign + Math.abs(v).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  }
  function startOfDay(d) { var x = new Date(d); x.setHours(0, 0, 0, 0); return x; }
  function addDays(d, n) { return new Date(startOfDay(d).getTime() + n * DAY); }
  function addFreq(d, freq) {
    var x = new Date(d);
    if (freq === 'weekly') return addDays(x, 7);
    x.setMonth(x.getMonth() + 1);
    return startOfDay(x);
  }
  function iso(d) { return d.toISOString().slice(0, 10); }
  function fmtDate(s) {
    if (!s) return '—';
    var d = new Date(s + 'T00:00:00');
    return isNaN(d) ? s : d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
  }
  function monthLabel(d) { return d.toLocaleDateString('en-US', { month: 'long', year: 'numeric' }); }
  function monthKey(d) { return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0'); }
  function sameMonth(a, b) { return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth(); }
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function show(el, on) { el.hidden = !on; }
  function showError(el, msg) {
    if (!msg) { el.hidden = true; el.textContent = ''; return; }
    el.textContent = msg; el.hidden = false;
  }
  function showFormOk(el, msg) {
    if (!msg) { el.hidden = true; el.textContent = ''; return; }
    el.textContent = msg; el.hidden = false;
  }
  function uid(prefix) { return prefix + '-' + Date.now().toString(36) + Math.floor(Math.random() * 1000); }

  /* ---------- Invoice model ----------
     amount = invoice total. paidAmount = sum of recorded payments.
     balance = amount - paidAmount. status is derived: paid when the
     balance is 0, otherwise unpaid (partially paid when something was
     paid). payments[] is the audit trail: {amount, date, note}.
     recurring: null | 'weekly' | 'monthly' with recurringNext (the
     next issue date). ladder: per-invoice reminder sequence settings.
     reminderLog[]: {step, channel, at, status} for sent reminders. */
  function balance(inv) { return round2((inv.amount || 0) - (inv.paidAmount || 0)); }
  function isPaid(inv) { return balance(inv) <= 0; }
  function isPartial(inv) { return (inv.paidAmount || 0) > 0 && !isPaid(inv); }
  function defaultLadder() {
    var email = {}, whatsapp = {};
    LADDER_STEPS.forEach(function (s) { email[s.key] = true; whatsapp[s.key] = false; });
    return { enabled: true, email: email, whatsapp: whatsapp };
  }
  /* Migrate a stored per-invoice ladder to step keys. Legacy rows
     used day numbers (1, 3, 7, 14, 30) as keys; those map to
     overdue_N. before_due / due_today default to on. */
  function normalizeLadder(lad) {
    if (!lad || typeof lad !== 'object') return null;
    var out = { enabled: lad.enabled !== false, email: {}, whatsapp: {} };
    LADDER_STEPS.forEach(function (s) {
      var e = lad.email ? lad.email[s.key] : undefined;
      var w = lad.whatsapp ? lad.whatsapp[s.key] : undefined;
      if (e === undefined && lad.email) {
        var legacy = s.key === 'overdue_1' ? lad.email[1] : s.key === 'overdue_3' ? lad.email[3]
          : s.key === 'overdue_7' ? lad.email[7] : s.key === 'overdue_14' ? lad.email[14]
          : s.key === 'overdue_30' ? lad.email[30] : undefined;
        e = legacy;
      }
      out.email[s.key] = e === undefined ? true : !!e;
      out.whatsapp[s.key] = w === undefined ? false : !!w;
    });
    return out;
  }
  function normalizeInvoice(inv) {
    inv.clientEmail = inv.clientEmail || '';
    inv.customerAddress = inv.customerAddress || '';
    inv.issueDate = inv.issueDate || inv.due;
    inv.paidAmount = round2(inv.paidAmount || 0);
    inv.payments = inv.payments || [];
    inv.reminderLog = inv.reminderLog || [];
    inv.reminder = inv.reminder || 'not sent';
    inv.recurring = inv.recurring || null;
    inv.recurringNext = inv.recurringNext || null;
    inv.ladder = inv.ladder || null;
    if (inv.ladder) {
      inv.ladder = normalizeLadder(inv.ladder);
      if (!inv.ladder) inv.ladder = null;
    }
    inv.items = inv.items || null;
    inv.discountType = inv.discountType || 'amount';
    inv.discountValue = inv.discountValue || 0;
    inv.taxRate = inv.taxRate || 0;
    inv.notes = inv.notes || '';
    inv.paymentLink = inv.paymentLink || '';
    if (inv.status === 'paid' && !inv.paidDate) inv.paidDate = inv.due;
    if (isPaid(inv) && inv.status !== 'paid') { inv.status = 'paid'; inv.paidDate = inv.paidDate || iso(today); inv.reminder = 'stopped'; }
    return inv;
  }

  /* ---------- Seed (Beta Testing sample data) ---------- */
  function seed() {
    var today = startOfDay(new Date());
    var y = today.getFullYear(), m = today.getMonth();
    function dom(day) { return iso(new Date(y, m, day)); }
    function mk(id, client, amount, due, extra) {
      var inv = {
        id: id, client: client, clientEmail: '', customerAddress: '',
        amount: amount, due: due, issueDate: iso(addDays(new Date(due + 'T00:00:00'), -21)),
        status: 'unpaid', reminder: 'not sent', reminderLog: [],
        paidDate: null, paidAmount: 0, payments: [],
        recurring: null, recurringNext: null, ladder: null,
        items: null, discountType: 'amount', discountValue: 0,
        taxRate: 0, notes: '', paymentLink: ''
      };
      if (extra) for (var k in extra) inv[k] = extra[k];
      return inv;
    }
    return {
      business: account.business,
      settings: { approvalRequired: true },
      invoices: [
        mk('INV-1006', 'Northwind Retail', 1250, iso(addDays(today, 4))),
        mk('INV-1005', 'Bright Mart', 482, iso(addDays(today, -3))),
        mk('INV-1004', 'City Traders', 2105, iso(addDays(today, -11))),
        mk('INV-1003', 'Prime Supplies', 3400, iso(addDays(today, -23))),
        mk('INV-1002', 'Apex Distributors', 5120, iso(addDays(today, -49))),
        mk('INV-1001', 'Sunrise Stores', 1500, iso(addDays(today, -10)),
          { status: 'paid', reminder: 'stopped', paidDate: iso(today), paidAmount: 1500,
            payments: [{ amount: 1500, date: iso(today), note: 'Paid in full' }] })
      ],
      expenses: [
        { id: uid('EXP'), label: 'Office rent', date: dom(1), amount: 600 },
        { id: uid('EXP'), label: 'Software subscriptions', date: dom(3), amount: 85 },
        { id: uid('EXP'), label: 'Fuel', date: dom(5), amount: 90 },
        { id: uid('EXP'), label: 'Marketing', date: dom(7), amount: 120 }
      ],
      payroll: [
        { id: uid('PAY'), name: 'Ayesha Khan', role: 'Sales Assistant', pay: 450 },
        { id: uid('PAY'), name: 'Bilal Ahmed', role: 'Delivery Rider', pay: 400 },
        { id: uid('PAY'), name: 'Sara Malik', role: 'Accounts Assistant', pay: 350 }
      ],
      /* Beta Testing history, Jul-Nov. Current month is always calculated live. */
      history: [
        { month: 'Jul 2026', income: 4200, expenses: 2300 },
        { month: 'Aug 2026', income: 3800, expenses: 2150 },
        { month: 'Sep 2026', income: 4600, expenses: 2400 },
        { month: 'Oct 2026', income: 3400, expenses: 2050 },
        { month: 'Nov 2026', income: 2900, expenses: 2100 }
      ],
      nextInvoice: 1007,
      draft: null
    };
  }

  function load() {
    try {
      var raw = localStorage.getItem(DATA_KEY);
      if (raw) {
        var d = JSON.parse(raw);
        if (d && d.invoices) {
          d.settings = d.settings || { approvalRequired: true };
          d.invoices.forEach(normalizeInvoice);
          return d;
        }
      }
    } catch (e) { /* fall through to seed */ }
    var s = seed();
    saveState(s);
    return s;
  }
  function saveState(s) {
    try { localStorage.setItem(DATA_KEY, JSON.stringify(s || state)); } catch (e) { /* ignore */ }
  }
  function save() { saveState(state); }

  var today = startOfDay(new Date());
  var state = load();
  var backendStatus = { connected: false, aiStatus: 'off', aiConfigured: false, error: 'No backend address set. Add one in Settings.' };
  /* Server finance figures (from GET /finance/summary + /finance/profit),
     or null when no backend is configured or the server did not answer.
     Amounts from the server are integer minor units (cents); local
     amounts are whole dollars. Never shown unless actually returned. */
  var serverFinance = null;
  /* ---------- Server mode (backend wiring) ----------
     When a backend base URL + API key + business ID are all set in
     Settings AND the backend answers, data comes from the engine:
     invoices, customers, expenses, payroll, payments, finance
     (summary/profit/forecast/report/dashboard), reminder settings,
     sequences, recurring rules, verification. localStorage stays as
     the offline cache only: it is shown only when no backend is
     configured, or — with an explicit warning banner — when a
     configured backend cannot be reached. Server amounts are integer
     minor units (cents); local amounts are whole dollars. */
  var serverMode = false;
  var serverError = null; /* string when a configured backend failed */
  var serverCustomers = []; /* [{id, name, email}] from GET /customers */
  var serverCurrency = 'GBP'; /* beta seed business home currency; the backend's home_currency overrides this on load */
  var serverBusinessName = '';
  var serverForecast7 = null, serverForecast30 = null;
  var serverDashboard = null;
  var serverReportData = null; /* GET /finance/report for the shown month */
  var serverReminderSettings = null;
  var serverRecurring = [];
  var serverDataLoadedAt = null;

  function centsToDollars(c) { return round2((c || 0) / 100); }
  function dollarsToCents(d) { return Math.round((+d || 0) * 100); }
  function customerById(id) {
    for (var i = 0; i < serverCustomers.length; i++) {
      if (serverCustomers[i].id === id) return serverCustomers[i];
    }
    return null;
  }
  function customerIdByName(name) {
    var lower = String(name || '').trim().toLowerCase();
    for (var i = 0; i < serverCustomers.length; i++) {
      if (String(serverCustomers[i].name || '').trim().toLowerCase() === lower) return serverCustomers[i].id;
    }
    return null;
  }
  function serverInvoiceToLocal(row, paymentsByInvoice) {
    var cust = customerById(row.customer_id);
    var pays = (paymentsByInvoice[row.id] || []).map(function (p) {
      return { amount: centsToDollars(p.amount), date: String(p.paid_at || '').slice(0, 10), note: p.notes || p.method || '' };
    });
    var paid = centsToDollars(row.amount_paid);
    var status = row.status === 'paid' ? 'paid' : 'unpaid';
    return normalizeInvoice({
      id: row.invoice_number, serverId: row.id, customerId: row.customer_id,
      client: cust ? cust.name : 'Unknown customer',
      clientEmail: cust ? (cust.email || '') : '', customerAddress: '',
      amount: centsToDollars(row.amount), due: row.due_date, issueDate: row.issue_date,
      status: status, reminder: status === 'paid' ? 'stopped' : 'not sent', reminderLog: [],
      paidDate: row.paid_at ? String(row.paid_at).slice(0, 10) : null,
      paidAmount: paid, payments: pays,
      recurring: null, recurringNext: null, ladder: defaultLadder(),
      items: null, discountType: 'amount', discountValue: 0,
      taxRate: 0, notes: '', paymentLink: row.payment_link || ''
    });
  }
  function serverExpenseToLocal(row) {
    return { id: row.id, serverId: row.id, label: row.payee || row.category || 'Expense',
      category: row.category || 'other', date: row.expense_date, amount: centsToDollars(row.amount),
      notes: row.notes || '' };
  }
  function serverPayrollToLocal(row) {
    return { id: row.id, serverId: row.id, name: row.employee_name, role: row.role || '',
      pay: centsToDollars(row.amount), payMonth: row.pay_month || monthKey(today),
      payDate: row.pay_date || null, status: row.status || 'pending' };
  }
  function showBackendError(msg) {
    serverError = msg || null;
    var banner = $('backendErrorBanner');
    if (!banner) return;
    if (serverError) {
      banner.hidden = false;
      banner.textContent = 'Backend configured but unreachable — ' + serverError +
        ' Showing data stored in this browser, which may be out of date. Nothing was synced.';
    } else {
      banner.hidden = true;
      banner.textContent = '';
    }
  }
  /* Load every server collection and replace the local view with it.
     Resolves true on success. On ANY failure resolves false, sets
     serverError, and leaves the local (possibly stale) data on screen
     behind the warning banner — never silently. */
  function loadServerData() {
    if (!C.backendReady()) { serverMode = false; return Promise.resolve(false); }
    return Promise.all([
      C.apiGetBusiness(), C.apiListCustomers(), C.apiListInvoices(),
      C.apiListExpenses(), C.apiListPayroll(), C.apiListPayments(),
      C.fetchFinanceSummary(), C.fetchFinanceProfit(),
      C.apiFetchForecast(7), C.apiFetchForecast(30), C.apiFetchDashboard(),
      C.apiGetReminderSettings(), C.apiListRecurring()
    ]).then(function (results) {
      var biz = results[0], custRes = results[1], invRes = results[2],
        expRes = results[3], payRes = results[4], paymRes = results[5],
        summary = results[6], profit = results[7],
        fc7 = results[8], fc30 = results[9], dash = results[10],
        remRes = results[11], recRes = results[12];
      var failed = [];
      if (!biz.ok) failed.push('business (' + (biz.status === 401 ? 'API key rejected' : 'HTTP ' + biz.status) + ')');
      if (!custRes.ok) failed.push('customers (HTTP ' + custRes.status + ')');
      if (!invRes.ok) failed.push('invoices (HTTP ' + invRes.status + ')');
      if (!expRes.ok) failed.push('expenses (HTTP ' + expRes.status + ')');
      if (!payRes.ok) failed.push('payroll (HTTP ' + payRes.status + ')');
      if (!paymRes.ok) failed.push('payments (HTTP ' + paymRes.status + ')');
      if (failed.length) {
        serverMode = false;
        showBackendError('The backend did not return ' + failed.join(', ') + (biz.status === 401 ? ' — check the API key in Settings.' : '.'));
        return false;
      }
      serverCustomers = custRes.rows || [];
      var paymentsByInvoice = {};
      (paymRes.rows || []).forEach(function (p) {
        (paymentsByInvoice[p.invoice_id] = paymentsByInvoice[p.invoice_id] || []).push(p);
      });
      var invoices = (invRes.rows || [])
        .filter(function (r) { return r.status !== 'void'; })
        .map(function (r) { return serverInvoiceToLocal(r, paymentsByInvoice); });
      state.invoices = invoices;
      /* Next invoice number: one past the highest trailing number on
         the server's invoice numbers (INV-1006 -> 1007). */
      var maxNum = 1006;
      invoices.forEach(function (inv) {
        var m = /(\d+)\s*$/.exec(inv.id || '');
        if (m) maxNum = Math.max(maxNum, parseInt(m[1], 10));
      });
      state.nextInvoice = maxNum + 1;
      state.expenses = (expRes.rows || []).map(serverExpenseToLocal);
      state.payroll = (payRes.rows || []).map(serverPayrollToLocal);
      state.settings = state.settings || { approvalRequired: true };
      if (biz.data) {
        serverCurrency = biz.data.home_currency || 'USD';
        serverBusinessName = biz.data.name || '';
      }
      if (summary && typeof summary === 'object') {
        serverFinance = serverFinance || {};
        serverFinance.summary = summary;
      }
      if (profit && profit.this_month && profit.last_month && profit.trend) {
        serverFinance = serverFinance || {};
        serverFinance.profit = profit;
      }
      serverForecast7 = fc7; serverForecast30 = fc30; serverDashboard = dash;
      if (remRes.ok && remRes.data) {
        serverReminderSettings = remRes.data;
        state.settings.approvalRequired = remRes.data.approval_required !== false;
        $('approvalToggle').checked = approvalRequired();
      }
      serverRecurring = recRes.ok ? (recRes.rows || []) : [];
      /* Server-side recurring generation for due rules, best effort —
         then re-read the invoice list so generated invoices appear. */
      function finishLoad() {
        serverMode = true;
        serverDataLoadedAt = new Date().toISOString();
        showBackendError(null);
        save();
        return true;
      }
      return C.apiRunRecurring().then(function (run) {
        var generated = run && run.data && run.data.count;
        if (!generated) return finishLoad();
        return Promise.all([C.apiListInvoices(), C.apiListPayments()]).then(function (pair) {
          if (pair[0].ok && pair[0].rows) {
            var pb = {};
            (pair[1].rows || []).forEach(function (p) {
              (pb[p.invoice_id] = pb[p.invoice_id] || []).push(p);
            });
            state.invoices = pair[0].rows
              .filter(function (r) { return r.status !== 'void'; })
              .map(function (r) { return serverInvoiceToLocal(r, pb); });
          }
          return finishLoad();
        }).catch(function () { return finishLoad(); });
      }).catch(function () { return finishLoad(); });
    }).catch(function () {
      serverMode = false;
      showBackendError('Could not reach the backend.');
      return false;
    });
  }
  function reloadServerData() {
    return loadServerData().then(function (ok) {
      if (ok) {
        renderReminderSettingsPanel();
        renderRecurringPanel();
        refreshServerReport();
        renderAll();
      } else {
        renderAll();
      }
      return ok;
    });
  }
  /* Find a server customer by name (case-insensitive) or create one.
     Resolves { ok, id } or { ok:false, error }. Keeps the email on
     file up to date when a new one is given. */
  function ensureServerCustomer(name, email) {
    var existing = customerIdByName(name);
    if (existing) {
      var cust = customerById(existing);
      if (email && cust && (cust.email || '') !== email) {
        return C.apiUpdateCustomer(existing, { email: email }).then(function (r) {
          if (r.ok && r.data) cust.email = r.data.email || email;
          return { ok: true, id: existing };
        });
      }
      return Promise.resolve({ ok: true, id: existing });
    }
    return C.apiCreateCustomer({ name: name, email: email || undefined }).then(function (r) {
      if (!r.ok || !r.data || !r.data.id) return { ok: false, error: r.error || ('HTTP ' + r.status) };
      serverCustomers.push(r.data);
      return { ok: true, id: r.data.id };
    });
  }
  /* Ledger filter state (advanced search/filter). */
  var ledgerFilter = { search: '', status: 'all', bucket: 'all', from: '', to: '' };

  /* ---------- Recurring invoices ----------
     On every load, any invoice whose recurringNext date has arrived
     generates the next invoice (same customer, same items/amount,
     new number, issued on recurringNext, due the same gap after the
     issue date as the original), then advances its own recurringNext.
     The schedule lives on the original invoice; generated copies do
     not repeat. Capped so a long-untouched account cannot loop. */
  function processRecurring() {
    /* In server mode the backend owns recurring generation
       (POST /recurring/run on load) — never generate locally. */
    if (C.backendReady()) return 0;
    var created = 0;
    state.invoices.slice().forEach(function (src) {
      if (!src.recurring || !src.recurringNext) return;
      var next = new Date(src.recurringNext + 'T00:00:00');
      var guard = 0;
      while (!isNaN(next) && next <= today && guard < 12) {
        guard++;
        var gapDays = Math.max(0, Math.round((new Date(src.due + 'T00:00:00') - new Date(src.issueDate + 'T00:00:00')) / DAY));
        var issue = iso(next);
        var due = iso(addDays(next, gapDays));
        var copy = {
          id: 'INV-' + state.nextInvoice++, client: src.client,
          clientEmail: src.clientEmail || '', customerAddress: src.customerAddress || '',
          amount: src.amount, due: due, issueDate: issue,
          status: 'unpaid', reminder: 'not sent', reminderLog: [],
          paidDate: null, paidAmount: 0, payments: [],
          recurring: null, recurringNext: null, ladder: null,
          items: src.items ? JSON.parse(JSON.stringify(src.items)) : null,
          discountType: src.discountType, discountValue: src.discountValue,
          taxRate: src.taxRate, notes: src.notes || '',
          paymentLink: src.paymentLink || ''
        };
        state.invoices.unshift(copy);
        created++;
        next = addFreq(next, src.recurring);
        src.recurringNext = iso(next);
      }
    });
    if (created) save();
    return created;
  }
  processRecurring();

  function daysOverdue(inv) { return Math.floor((today - new Date(inv.due + 'T00:00:00')) / DAY); }
  function bucketOf(inv) {
    if (isPaid(inv)) return 'paid';
    var d = daysOverdue(inv);
    if (d <= 0) return 'current';
    if (d <= 7) return '1-7';
    if (d <= 14) return '8-14';
    if (d <= 30) return '15-30';
    return '30+';
  }
  function allPayments() {
    var out = [];
    state.invoices.forEach(function (inv) {
      (inv.payments || []).forEach(function (p) {
        out.push({ invoiceId: inv.id, client: inv.client, amount: p.amount, date: p.date, note: p.note || '' });
      });
      /* Legacy paid invoices with no payment rows still count. */
      if (inv.status === 'paid' && !(inv.payments || []).length && inv.paidDate) {
        out.push({ invoiceId: inv.id, client: inv.client, amount: inv.amount, date: inv.paidDate, note: 'Paid in full' });
      }
    });
    return out;
  }
  function collectedThisMonth() {
    return allPayments()
      .filter(function (p) { return p.date && sameMonth(new Date(p.date + 'T00:00:00'), today); })
      .reduce(function (s, p) { return s + p.amount; }, 0);
  }
  function expensesThisMonth() {
    return state.expenses
      .filter(function (e) { return sameMonth(new Date(e.date + 'T00:00:00'), today); })
      .reduce(function (s, e) { return s + e.amount; }, 0);
  }
  function payrollTotal() { return state.payroll.reduce(function (s, p) { return s + p.pay; }, 0); }
  function openInvoices() { return state.invoices.filter(function (i) { return !isPaid(i); }); }

  /* ---------- Backend + AI status (three honest states) ---------- */
  function aiStatusText() {
    if (backendStatus.aiStatus === 'on') return 'AI drafting: on';
    if (backendStatus.aiStatus === 'invalid') return 'AI drafting: off — key invalid';
    return 'AI drafting: off (no key configured)';
  }
  function refreshBackendStatus() {
    var pill = $('backendPill'), aiPill = $('aiPill');
    pill.textContent = 'Backend: checking…';
    aiPill.textContent = 'AI drafting: checking…';
    return C.checkBackend().then(function (s) {
      backendStatus = s;
      pill.textContent = s.connected ? 'Backend: connected' : 'Backend: not connected';
      pill.classList.toggle('ok', s.connected);
      pill.classList.toggle('bad', !s.connected);
      var modePill = $('modePill');
      if (s.connected && C.backendReady()) {
        modePill.textContent = 'Backend: connected — loading server data…';
        modePill.className = 'pill mode-connected';
        $('modeLine').textContent = 'Backend: connected — loading invoices, customers, expenses, payroll, and finance from the server.';
        loadServerData().then(function (ok) {
          if (ok) {
            modePill.textContent = 'Backend connected';
            modePill.className = 'pill mode-connected';
            $('modeLine').textContent = 'Backend connected — invoices, customers, expenses, payroll, payments, finance, and reminders come from the server' + (serverBusinessName ? ' (' + serverBusinessName + ')' : '') + '. Reload shows server data.';
            renderReminderSettingsPanel();
            renderRecurringPanel();
            renderAll();
          } else {
            modePill.textContent = 'Backend: unreachable';
            modePill.className = 'pill mode-error';
            $('modeLine').textContent = 'Backend configured but unreachable — showing data stored in this browser, which may be out of date.';
            renderAll();
          }
        });
      } else if (s.connected) {
        modePill.textContent = 'Backend: connected';
        modePill.className = 'pill mode-connected';
        $('modeLine').textContent = 'Backend: connected — finance and AI drafts use the server. Add an API key and business ID in Settings to sync invoices, expenses, payroll, and customers too.';
      } else if (C.backendReady()) {
        /* Configured (base + key + business ID) but the health check
           failed: honest error state, local data shown with warning. */
        serverMode = false;
        modePill.textContent = 'Backend: unreachable';
        modePill.className = 'pill mode-error';
        $('modeLine').textContent = 'Backend configured but unreachable — showing data stored in this browser, which may be out of date.';
        showBackendError(s.error || 'The backend did not answer.');
      } else {
        modePill.textContent = 'Local mode';
        modePill.className = 'pill mode-local';
        $('modeLine').textContent = 'Local mode — data stays in this browser.';
      }
      aiPill.textContent = aiStatusText();
      aiPill.classList.toggle('ok', s.aiStatus === 'on');
      aiPill.classList.toggle('bad', s.aiStatus === 'invalid');
      aiPill.classList.toggle('warn', s.aiStatus === 'off');
      var sb = $('settingsBackendStatus');
      sb.textContent = s.connected ? 'Backend: connected to ' + C.getApiBase() + '.'
        : 'Backend: not connected' + (s.error ? ' — ' + s.error : '');
      $('settingsAiStatus').textContent = s.connected
        ? aiStatusText() + (s.aiStatus === 'invalid' ? ' — the key on the backend was rejected by the provider. Reminders use the labelled template until a valid key is set on the server.'
          : s.aiStatus === 'off' ? ' — no key is configured on the backend. Reminders use the labelled template.'
          : ' — drafts are written by the backend AI engine.')
        : aiStatusText() + ' — connect a backend in Settings to enable AI drafting.';
      if (s.connected && !C.backendReady()) loadServerFinance();
      else if (!s.connected) { serverFinance = null; renderFinance(); renderProfit(); renderReport(); }
      return s;
    });
  }

  /* ---------- Server finance (real backend reads) ----------
     GET /finance/summary + /finance/profit, API-key authed and
     business-scoped. Only used when a base URL, API key, and business
     ID are all set; any failure leaves the local figures in place and
     says so on the cards. Invoices/expenses/payroll/customers have no
     backend endpoints, so they are always local. */
  function loadServerFinance() {
    if (!C.backendReady()) { serverFinance = null; return; }
    Promise.all([C.fetchFinanceSummary(), C.fetchFinanceProfit()]).then(function (results) {
      var summary = results[0], profit = results[1];
      /* Only accept shapes the renderers can use; anything else is
         treated as "server did not return finance figures". */
      if (summary && typeof summary !== 'object') summary = null;
      if (profit && (!profit.this_month || !profit.last_month || !profit.trend)) profit = null;
      if (!summary && !profit) {
        serverFinance = null;
        $('finInSrc').textContent = 'Backend did not return finance figures — showing local figures.';
        $('finOutSrc').textContent = 'Backend did not return finance figures — showing local figures.';
        renderFinance(); renderProfit(); renderReport();
        return;
      }
      serverFinance = { summary: summary, profit: profit };
      renderFinance(); renderProfit(); renderReport();
    });
  }

  /* ---------- Dashboard ---------- */
  var RAMP_COLORS = { 'current': '#7C3AED', '1-7': '#A78BFA', '8-14': '#B57F1D', '15-30': '#D97B3F', '30+': '#C93A30' };
  var BUCKET_LABELS = { 'current': 'Current', '1-7': '1–7 days', '8-14': '8–14 days', '15-30': '15–30 days', '30+': '30+ days' };
  function renderDashboard() {
    var open = openInvoices();
    var overdue = open.filter(function (i) { return daysOverdue(i) > 0; });
    var overdueTotal = overdue.reduce(function (s, i) { return s + balance(i); }, 0);
    var openTotal = open.reduce(function (s, i) { return s + balance(i); }, 0);
    var expected = open.filter(function (i) {
      var d = daysOverdue(i);
      return d <= 0 && d >= -7;
    }).reduce(function (s, i) { return s + balance(i); }, 0);
    var expectedCount = open.filter(function (i) {
      var d = daysOverdue(i);
      return d <= 0 && d >= -7;
    }).length;
    /* Server dashboard figures (GET /finance/dashboard) replace the
       local computation when a backend is connected — same meaning,
       server's numbers. */
    var dashSrc = '';
    if (serverMode && serverDashboard) {
      overdueTotal = centsToDollars(serverDashboard.overdue_total_minor);
      expected = centsToDollars(serverDashboard.expected_this_week_minor);
      openTotal = open.reduce(function (s, i) { return s + balance(i); }, 0);
      dashSrc = 'From backend server';
    }

    $('kpiOverdue').textContent = money(overdueTotal);
    $('overdueSub').textContent = 'across ' + overdue.length + (overdue.length === 1 ? ' invoice' : ' invoices') + ' · ' + money(openTotal) + ' open in total' + (dashSrc ? ' · ' + dashSrc : '');

    var buckets = { 'current': { total: 0, count: 0 }, '1-7': { total: 0, count: 0 }, '8-14': { total: 0, count: 0 }, '15-30': { total: 0, count: 0 }, '30+': { total: 0, count: 0 } };
    open.forEach(function (i) { var b = buckets[bucketOf(i)]; b.total += balance(i); b.count += 1; });
    var maxBucket = Math.max.apply(null, Object.keys(buckets).map(function (k) { return buckets[k].total; }).concat([1]));
    $('agingBar').innerHTML = Object.keys(buckets).map(function (k) {
      var w = buckets[k].total > 0 ? Math.max(2, Math.round(buckets[k].total / maxBucket * 100)) : 0;
      return '<div style="width:' + w + '%;background:' + RAMP_COLORS[k] + '" title="' + BUCKET_LABELS[k] + ': ' + money(buckets[k].total) + '"></div>';
    }).join('');
    $('bucketPills').innerHTML = Object.keys(buckets).map(function (k) {
      return '<span class="bucket-pill"><span class="dot" style="background:' + RAMP_COLORS[k] + '"></span>' + BUCKET_LABELS[k] + ': <b class="money">' + money(buckets[k].total) + '</b> <span class="dim">(' + buckets[k].count + ')</span></span>';
    }).join('');

    $('kpiExpected').textContent = money(expected);
    $('kpiExpectedSub').textContent = expectedCount + (expectedCount === 1 ? ' invoice' : ' invoices') + ' due in the next 7 days' + (dashSrc ? ' · ' + dashSrc : '');
    var collected = collectedThisMonth();
    if (serverMode && serverDashboard) collected = centsToDollars(serverDashboard.collected_this_month_minor);
    $('kpiCollected').textContent = money(collected);
    $('kpiCollectedSub').textContent = 'Payments received in ' + monthLabel(today) + (dashSrc ? ' · ' + dashSrc : '');
    $('kpiInvoiced').textContent = String(serverMode && serverDashboard ? serverDashboard.open_invoice_count : open.length);
    $('kpiInvoicedSub').textContent = money(openTotal) + ' still to collect';

    renderForecast(open, overdueTotal);
    renderLedger();
    renderCustomers();
    renderDraft();
  }

  /* ---------- Cash forecast (7 / 30 days, from open balances) ----------
     Server mode: GET /finance/forecast for 7 and 30 days — the
     server's expected collections (overdue included in the overdue
     card). Local mode: computed from open balances here. */
  function renderForecast(open, overdueTotal) {
    if (serverMode && serverForecast7 && serverForecast30) {
      $('forecast7').textContent = money(centsToDollars(serverForecast7.due_within_minor));
      $('forecast7Sub').textContent = serverForecast7.invoice_count + (serverForecast7.invoice_count === 1 ? ' invoice' : ' invoices') + ' due in the next 7 days, not counting what is already overdue · From backend server';
      $('forecast30').textContent = money(centsToDollars(serverForecast30.due_within_minor));
      $('forecast30Sub').textContent = serverForecast30.invoice_count + (serverForecast30.invoice_count === 1 ? ' invoice' : ' invoices') + ' due in the next 30 days, not counting what is already overdue · From backend server';
      $('forecastOverdue').textContent = money(centsToDollars(serverForecast7.overdue_minor));
      return;
    }
    function dueWithin(days) {
      return open.filter(function (i) {
        var d = daysOverdue(i);
        return d <= 0 && d >= -days;
      }).reduce(function (s, i) { return s + balance(i); }, 0);
    }
    function countWithin(days) {
      return open.filter(function (i) {
        var d = daysOverdue(i);
        return d <= 0 && d >= -days;
      }).length;
    }
    var f7 = dueWithin(7), f30 = dueWithin(30);
    $('forecast7').textContent = money(f7);
    $('forecast7Sub').textContent = countWithin(7) + (countWithin(7) === 1 ? ' invoice' : ' invoices') + ' due, not counting what is already overdue';
    $('forecast30').textContent = money(f30);
    $('forecast30Sub').textContent = countWithin(30) + (countWithin(30) === 1 ? ' invoice' : ' invoices') + ' due, not counting what is already overdue';
    $('forecastOverdue').textContent = money(overdueTotal);
  }

  /* ---------- Invoice ledger (card rows + advanced filters) ---------- */
  function ledgerMatches(inv) {
    var f = ledgerFilter;
    if (f.search) {
      var q = f.search.toLowerCase();
      if (inv.client.toLowerCase().indexOf(q) === -1 && inv.id.toLowerCase().indexOf(q) === -1) return false;
    }
    if (f.status === 'unpaid' && (isPaid(inv) || isPartial(inv))) return false;
    if (f.status === 'partial' && !isPartial(inv)) return false;
    if (f.status === 'paid' && !isPaid(inv)) return false;
    if (f.bucket !== 'all' && bucketOf(inv) !== f.bucket) return false;
    if (f.from && inv.due < f.from) return false;
    if (f.to && inv.due > f.to) return false;
    return true;
  }
  function statusTag(inv) {
    if (isPaid(inv)) return '<span class="tag paid">Paid ' + fmtDate(inv.paidDate) + '</span>';
    if (isPartial(inv)) return '<span class="tag partial">Partially paid — ' + moneyExact(inv.paidAmount) + ' paid</span>';
    var d = daysOverdue(inv);
    if (d <= 0) return '<span class="tag current">Current' + (d === 0 ? ' — due today' : ' — due in ' + (-d) + (d === -1 ? ' day' : ' days')) + '</span>';
    var cls = d <= 7 ? 'overdue-1' : d <= 14 ? 'overdue-8' : d <= 30 ? 'overdue-15' : 'overdue-30';
    return '<span class="tag ' + cls + '">' + d + (d === 1 ? ' day overdue' : ' days overdue') + '</span>';
  }
  /* A step is due when days-overdue has reached its offset
     (before_due: 3 days before the due date, i.e. daysOverdue >= -3). */
  function stepIsDue(stepKey, d) { return d >= C.ladderOffset(stepKey); }
  function sentSteps(inv, channel) {
    return LADDER_STEPS.filter(function (s) {
      return (inv.reminderLog || []).some(function (r) {
        return C.ladderStepKey(r.step) === s.key && r.channel === channel && r.status === 'sent';
      });
    }).map(function (s) { return s.key; });
  }
  function ladderStatusShort(inv) {
    /* Server mode: per-invoice sequence status comes from the backend
       (shown in the invoice view) — the local default ladder must not
       paint sequence tags on server invoices. */
    if (serverMode) return '';
    if (!inv.ladder || !inv.ladder.enabled || isPaid(inv)) return '';
    var d = daysOverdue(inv);
    var dueSteps = LADDER_STEPS.filter(function (s) { return stepIsDue(s.key, d) && inv.ladder.email[s.key]; });
    if (!dueSteps.length) {
      var next = LADDER_STEPS.filter(function (s) { return !stepIsDue(s.key, d) && inv.ladder.email[s.key]; })[0];
      return '<span class="tag ladder">Sequence on — next step ' + (next ? C.ladderLabel(next.key) : '—') + '</span>';
    }
    var sent = sentSteps(inv, 'email');
    var done = dueSteps.filter(function (s) { return sent.indexOf(s.key) !== -1; });
    if (done.length === dueSteps.length) return '<span class="tag ladder">Sequence: ' + C.ladderLabel(dueSteps[dueSteps.length - 1].key) + ' sent</span>';
    var nextDue = dueSteps.filter(function (s) { return sent.indexOf(s.key) === -1; })[0];
    return '<span class="tag ladder">Sequence: ' + C.ladderLabel(nextDue.key) + ' due</span>';
  }
  function renderLedger() {
    var list = state.invoices.filter(ledgerMatches);
    show($('invoiceEmpty'), list.length === 0);
    $('ledgerCount').textContent = list.length + ' of ' + state.invoices.length + (state.invoices.length === 1 ? ' invoice' : ' invoices');
    $('ledgerList').innerHTML = list.map(function (inv) {
      var bal = balance(inv);
      var paid = isPaid(inv);
      var tags = statusTag(inv);
      if (!paid) {
        tags += ' <span class="dim">' + BUCKET_LABELS[bucketOf(inv)] + ' bucket</span>';
        if (inv.recurring) tags += ' <span class="tag repeats">Repeats ' + inv.recurring + '</span>';
        tags += ladderStatusShort(inv);
      }
      var meta = 'Invoice ' + esc(inv.id) + ' · issued ' + fmtDate(inv.issueDate) + ' · due ' + fmtDate(inv.due);
      if (isPartial(inv)) meta += ' · balance ' + moneyExact(bal) + ' of ' + moneyExact(inv.amount);
      var actions;
      if (paid) {
        actions = '<button class="btn btn-primary btn-sm" data-view="' + esc(inv.id) + '" type="button">View invoice</button> ' +
          '<button class="btn btn-ghost btn-sm" data-reopen="' + esc(inv.id) + '" type="button">Reopen</button> ' +
          '<button class="btn btn-ghost btn-sm" data-edit-invoice="' + esc(inv.id) + '" type="button">Edit</button> ' +
          '<button class="btn btn-danger btn-sm" data-del-invoice="' + esc(inv.id) + '" type="button">Delete</button>';
      } else {
        actions = '<button class="btn btn-primary btn-sm" data-view="' + esc(inv.id) + '" type="button">View invoice</button> ' +
          '<button class="btn btn-primary btn-sm" data-draft="' + esc(inv.id) + '" type="button">Draft reminder</button> ' +
          '<button class="btn btn-ghost btn-sm" data-record-payment="' + esc(inv.id) + '" type="button">Record payment</button> ' +
          '<button class="btn btn-ghost btn-sm" data-pay="' + esc(inv.id) + '" type="button">Mark paid</button> ' +
          '<button class="btn btn-ghost btn-sm" data-send-email="' + esc(inv.id) + '" type="button">Send via email</button> ' +
          '<button class="btn btn-ghost btn-sm" data-edit-invoice="' + esc(inv.id) + '" type="button">Edit</button> ' +
          '<button class="btn btn-danger btn-sm" data-del-invoice="' + esc(inv.id) + '" type="button">Delete</button>';
      }
      return '<div class="ledger-row"><div class="ledger-row-top"><span class="ledger-customer">' + esc(inv.client) + '</span>' +
        '<span class="ledger-amount money">' + money(paid ? inv.amount : bal) + '</span></div>' +
        '<div class="ledger-meta">' + meta + '</div>' +
        '<div class="ledger-tags">' + tags + '</div>' +
        '<div class="ledger-actions">' + actions + '</div></div>';
    }).join('');
  }

  /* ---------- Customers (card rows + customer view) ---------- */
  function customerStats(name) {
    var invs = state.invoices.filter(function (i) { return i.client === name; });
    var owed = invs.reduce(function (s, i) { return s + balance(i); }, 0);
    var total = invs.reduce(function (s, i) { return s + i.amount; }, 0);
    var paidInvs = invs.filter(function (i) { return isPaid(i); });
    var partialInvs = invs.filter(function (i) { return isPartial(i); });
    var onTime = paidInvs.filter(function (i) { return i.paidDate && i.paidDate <= i.due; }).length;
    var late = paidInvs.length - onTime;
    var lastReminder = null;
    var payments = [];
    invs.forEach(function (i) {
      (i.payments || []).forEach(function (p) {
        payments.push({ invoiceId: i.id, amount: p.amount, date: p.date, note: p.note || '' });
      });
      (i.reminderLog || []).forEach(function (r) {
        if (r.status === 'sent' && (!lastReminder || r.at > lastReminder)) lastReminder = r.at;
      });
    });
    payments.sort(function (a, b) { return (b.date || '').localeCompare(a.date || ''); });
    var totalPaid = payments.reduce(function (s, p) { return s + p.amount; }, 0);
    return { invs: invs, owed: owed, total: total, paidCount: paidInvs.length,
      partialCount: partialInvs.length, payments: payments, totalPaid: totalPaid,
      onTime: onTime, late: late, lastReminder: lastReminder };
  }
  /* Reliability line: fully-paid invoices decide on-time vs late,
     but ANY recorded payment — including a partial — counts as
     payment activity. A customer with only partial payments must
     never read "No payments yet". */
  function reliabilityText(st) {
    if (st.payments.length === 0) return 'No payments yet';
    if (st.paidCount === 0) {
      return 'Partial payment received — ' + moneyExact(st.totalPaid) + ' paid so far across ' + st.partialCount + (st.partialCount === 1 ? ' invoice' : ' invoices') + ', none paid in full yet';
    }
    if (st.late === 0) return 'Pays on time (' + st.onTime + '/' + st.paidCount + ')';
    return st.onTime + ' on time · ' + st.late + ' late';
  }
  function renderCustomers() {
    var map = {};
    state.invoices.forEach(function (inv) {
      if (!map[inv.client]) map[inv.client] = true;
    });
    var names = Object.keys(map).sort();
    show($('customerEmpty'), names.length === 0);
    $('customerList').innerHTML = names.map(function (n) {
      var st = customerStats(n);
      var reliability = reliabilityText(st);
      var meta = st.invs.length + (st.invs.length === 1 ? ' invoice' : ' invoices') + ' · ' + moneyExact(st.total) + ' invoiced · ' + reliability;
      if (st.lastReminder) meta += ' · last reminder ' + new Date(st.lastReminder).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
      return '<div class="ledger-row"><div class="ledger-row-top"><span class="ledger-customer">' + esc(n) + '</span>' +
        '<span class="ledger-amount money">' + money(st.owed) + ' owed</span></div>' +
        '<div class="ledger-meta">' + meta + '</div>' +
        '<div class="ledger-actions">' +
        '<button class="btn btn-primary btn-sm" data-view-customer="' + esc(n) + '" type="button">View customer</button> ' +
        '<button class="btn btn-ghost btn-sm" data-edit-customer="' + esc(n) + '" type="button">Rename</button> ' +
        '<button class="btn btn-danger btn-sm" data-del-customer="' + esc(n) + '" type="button">Delete</button></div></div>';
    }).join('');
  }

  /* ---------- Reminder draft + approval gate ---------- */
  function templateDraft(inv) {
    return 'Hello ' + inv.client + ' team,\n\n' +
      'Just a friendly note that invoice ' + inv.id + ' for ' + moneyExact(balance(inv)) +
      ' was due on ' + fmtDate(inv.due) + '.\n\n' +
      'If payment has already been sent, please ignore this note. Otherwise, could you let us know when it will be paid?\n\n' +
      'Thank you,\n' + state.business;
  }
  function draftLabelFor(source) {
    if (source === 'ai') return { badge: 'AI draft', note: 'Draft written by the backend AI engine. Review it, edit it if you like — nothing is sent until you approve it.' };
    if (source === 'template-invalid') return { badge: 'Template draft', note: 'Template draft — AI off (key invalid). The backend key was rejected by the provider, so this draft is a local template, not AI-written. Nothing is sent until you approve it.' };
    if (source === 'template-failed') return { badge: 'Template draft', note: 'Template draft — AI request failed. The backend could not produce an AI draft, so this is a local template, not AI-written. Nothing is sent until you approve it.' };
    return { badge: 'Template draft', note: 'Template draft — AI off (no key configured). This draft is a local template, not AI-written. Nothing is sent until you approve it.' };
  }
  function approvalRequired() { return !(state.settings && state.settings.approvalRequired === false); }
  function renderDraft() {
    var panel = $('draftPanel');
    if (!state.draft) { panel.hidden = true; return; }
    var inv = state.invoices.find(function (i) { return i.id === state.draft.invoiceId; });
    if (!inv) { state.draft = null; panel.hidden = true; return; }
    panel.hidden = false;
    var lab = draftLabelFor(state.draft.source);
    $('draftKindBadge').textContent = lab.badge;
    $('draftKindNote').textContent = lab.note;
    if ($('draftText').value !== state.draft.text) $('draftText').value = state.draft.text;
    $('draftFor').textContent = 'For: ' + inv.id + ' — ' + inv.client + ' — ' + moneyExact(balance(inv)) + ' owed, due ' + fmtDate(inv.due) + '.';
    var canGmail = gmailConnected && !!inv.clientEmail;
    show($('sendGmailBtn'), canGmail || (!approvalRequired() && gmailConnected));
    show($('gmailSendNote'), gmailConnected);
    show($('approvalNote'), !approvalRequired());
    if (gmailConnected && !inv.clientEmail) {
      $('gmailSendNote').textContent = 'Gmail is connected, but this customer has no email on file. Add it in the invoice Edit form to send this reminder via Gmail.';
    } else if (gmailConnected) {
      $('gmailSendNote').textContent = 'Gmail is connected — “Send via Gmail” sends this reminder for real to ' + inv.clientEmail + '.';
    }
  }
  function openDraft(invoiceId) {
    var inv = state.invoices.find(function (i) { return i.id === invoiceId; });
    if (!inv || isPaid(inv)) return;
    state.draft = { invoiceId: invoiceId, text: 'Writing draft…', source: 'template' };
    save(); renderDraft();
    $('draftPanel').scrollIntoView({ behavior: 'smooth', block: 'center' });
    if (backendStatus.connected && backendStatus.aiStatus === 'on') {
      C.requestAiDraft(C.getApiBase(), inv, state.business).then(function (res) {
        if (!state.draft || state.draft.invoiceId !== invoiceId) return;
        if (res && res.text) { state.draft = { invoiceId: invoiceId, text: res.text, source: res.source === 'ai' ? 'ai' : 'template-failed' }; }
        else { state.draft = { invoiceId: invoiceId, text: templateDraft(inv), source: 'template-failed' }; }
        save(); renderDraft();
      });
    } else {
      var source = backendStatus.aiStatus === 'invalid' ? 'template-invalid' : 'template';
      state.draft = { invoiceId: invoiceId, text: templateDraft(inv), source: source };
      save(); renderDraft();
    }
  }
  function logReminder(inv, step, channel) {
    inv.reminderLog = inv.reminderLog || [];
    inv.reminderLog.push({ step: step, channel: channel, at: new Date().toISOString(), status: 'sent' });
    inv.reminder = 'sent';
  }
  $('approveDraftBtn').addEventListener('click', function () {
    if (!state.draft) return;
    var inv = state.invoices.find(function (i) { return i.id === state.draft.invoiceId; });
    if (!inv) return;
    logReminder(inv, 'manual', 'approved');
    state.draft = null; save(); renderAll();
  });
  $('discardDraftBtn').addEventListener('click', function () {
    state.draft = null; save(); renderDraft();
  });
  $('draftText').addEventListener('input', function () {
    if (state.draft) { state.draft.text = $('draftText').value; save(); }
  });
  $('sendGmailBtn').addEventListener('click', function () {
    if (!state.draft) return;
    var inv = state.invoices.find(function (i) { return i.id === state.draft.invoiceId; });
    if (!inv || !inv.clientEmail) return;
    showError($('draftError'), null);
    var btn = $('sendGmailBtn');
    btn.disabled = true; btn.textContent = 'Sending…';
    sendGmailMessage({
      to: inv.clientEmail,
      subject: 'Reminder: invoice ' + inv.id + ' — ' + state.business,
      body: $('draftText').value
    }).then(function () {
      logReminder(inv, 'manual', 'email');
      state.draft = null; save(); renderAll();
      btn.disabled = false; btn.textContent = 'Send via Gmail';
    }).catch(function (err) {
      btn.disabled = false; btn.textContent = 'Send via Gmail';
      showError($('draftError'), 'Could not send via Gmail: ' + (err && err.message ? err.message : 'unknown error') + ' Please check the connection and try again.');
    });
  });

  /* ---------- Invoice generator ----------
     Line items with quantity/rate, discount (amount or %), tax %,
     totals live, invoice number auto-generated, payment link field.
     Saves straight into the ledger. */
  function genItemRow(item) {
    var row = document.createElement('div');
    row.className = 'line-item-row';
    row.innerHTML =
      '<input type="text" placeholder="Description" value="' + esc(item ? item.desc : '') + '" aria-label="Item description"/>' +
      '<input type="number" min="0" step="1" value="' + (item ? item.qty : 1) + '" aria-label="Quantity"/>' +
      '<input type="number" min="0" step="0.01" value="' + (item ? item.rate : '') + '" placeholder="Rate" aria-label="Rate"/>' +
      '<span class="amt money">' + moneyExact(0) + '</span>' +
      '<button class="btn btn-danger btn-sm" type="button" aria-label="Remove item">×</button>';
    row.querySelector('button').addEventListener('click', function () {
      row.remove();
      if (!$('genItems').children.length) addGenItemRow(null);
      recalcGen();
    });
    row.querySelectorAll('input').forEach(function (inp) {
      inp.addEventListener('input', recalcGen);
    });
    return row;
  }
  function addGenItemRow(item) { $('genItems').appendChild(genItemRow(item)); }
  function genItemsData() {
    var items = [];
    Array.prototype.forEach.call($('genItems').children, function (row) {
      var inputs = row.querySelectorAll('input');
      var desc = inputs[0].value.trim();
      var qty = parseFloat(inputs[1].value) || 0;
      var rate = parseFloat(inputs[2].value) || 0;
      if (desc || qty > 0 || rate > 0) items.push({ desc: desc || 'Item', qty: qty, rate: round2(rate) });
    });
    return items;
  }
  function recalcGen() {
    var items = genItemsData();
    var subtotal = round2(items.reduce(function (s, it) { return s + it.qty * it.rate; }, 0));
    var discType = $('genDiscountType').value;
    var discVal = parseFloat($('genDiscountValue').value) || 0;
    var discount = discType === 'percent' ? round2(subtotal * Math.min(100, Math.max(0, discVal)) / 100) : round2(Math.min(subtotal, Math.max(0, discVal)));
    var taxRate = Math.max(0, parseFloat($('genTaxRate').value) || 0);
    var tax = round2((subtotal - discount) * taxRate / 100);
    var total = round2(subtotal - discount + tax);
    Array.prototype.forEach.call($('genItems').children, function (row, i) {
      var it = items[i];
      var amtEl = row.querySelector('.amt');
      if (amtEl) amtEl.textContent = moneyExact(it ? it.qty * it.rate : 0);
    });
    $('genSubtotal').textContent = moneyExact(subtotal);
    $('genDiscountAmt').textContent = '−' + moneyExact(discount);
    $('genTaxAmt').textContent = moneyExact(tax);
    $('genTotal').textContent = moneyExact(total);
    return { items: items, subtotal: subtotal, discount: discount, tax: tax, total: total, taxRate: taxRate };
  }
  function resetGenForm() {
    $('genInvoiceNumber').value = 'INV-' + state.nextInvoice;
    $('genIssueDate').value = iso(today);
    $('genItems').innerHTML = '';
    addGenItemRow(null);
    $('genDiscountType').value = 'amount';
    $('genDiscountValue').value = '0';
    $('genTaxRate').value = '0';
    recalcGen();
  }
  $('genAddItem').addEventListener('click', function () { addGenItemRow(null); recalcGen(); });
  ['genDiscountType', 'genDiscountValue', 'genTaxRate'].forEach(function (id) {
    $(id).addEventListener('input', recalcGen);
    $(id).addEventListener('change', recalcGen);
  });
  $('genForm').addEventListener('submit', function (e) {
    e.preventDefault();
    var f = e.target;
    var client = field(f, 'client').value.trim();
    var email = field(f, 'clientEmail').value.trim();
    var address = field(f, 'customerAddress').value.trim();
    var due = field(f, 'due').value;
    var issue = field(f, 'issueDate').value;
    var paymentLink = field(f, 'paymentLink').value.trim();
    var notes = field(f, 'notes').value.trim();
    var recurring = field(f, 'recurring').value || null;
    if (!client) return showError($('genError'), 'Customer name is required.');
    if (email && !C.validEmail(email)) return showError($('genError'), 'Please enter a valid customer email, or leave it empty.');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(issue)) return showError($('genError'), 'Please pick a valid issue date.');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(due)) return showError($('genError'), 'Please pick a valid due date.');
    if (paymentLink && !/^https?:\/\//i.test(paymentLink)) return showError($('genError'), 'Payment link should start with https://.');
    var calc = recalcGen();
    if (!calc.items.length) return showError($('genError'), 'Add at least one line item.');
    if (!(calc.total > 0)) return showError($('genError'), 'The invoice total must be more than 0.');
    showError($('genError'), null);
    if (serverMode) {
      /* Server create: find or create the customer, then POST the
         invoice (and a recurring rule when Repeat is set). The
         backend owns the invoice id; reload shows the server row. */
      var btn = f.querySelector('button[type="submit"]');
      btn.disabled = true; btn.textContent = 'Creating…';
      ensureServerCustomer(client, email).then(function (custRes) {
        if (!custRes.ok) throw new Error(custRes.error || 'Could not find or create the customer on the backend.');
        var number = 'INV-' + state.nextInvoice;
        return C.apiCreateInvoice({
          business_id: C.getBusinessId(), customer_id: custRes.id,
          invoice_number: number, amount: dollarsToCents(calc.total),
          currency: serverCurrency, issue_date: issue, due_date: due,
          status: 'open', payment_link: paymentLink || null
        }).then(function (created) {
          if (!created.ok) {
            if (created.status === 409) throw new Error('An invoice with number ' + number + ' already exists on the backend. Reload and try again.');
            throw new Error(created.error || 'The backend refused the invoice.');
          }
          if (!recurring) return created.data;
          var gapDays = Math.max(0, Math.round((new Date(due + 'T00:00:00') - new Date(issue + 'T00:00:00')) / DAY));
          return C.apiCreateRecurring({
            business_id: C.getBusinessId(), customer_id: custRes.id,
            amount: dollarsToCents(calc.total), currency: serverCurrency,
            frequency: recurring, next_run_date: iso(addFreq(new Date(issue + 'T00:00:00'), recurring)),
            due_days: gapDays, description: 'Invoice ' + number
          }).then(function () { return created.data; });
        });
      }).then(function (row) {
        btn.disabled = false; btn.textContent = 'Create invoice';
        f.reset();
        resetGenForm();
        return reloadServerData().then(function () { openInvoiceModal(row.invoice_number); });
      }).catch(function (err) {
        btn.disabled = false; btn.textContent = 'Create invoice';
        showError($('genError'), 'Could not create the invoice on the backend: ' + (err && err.message ? err.message : 'unknown error'));
      });
      return;
    }
    var id = 'INV-' + state.nextInvoice++;
    var inv = {
      id: id, client: client, clientEmail: email, customerAddress: address,
      amount: calc.total, due: due, issueDate: issue,
      status: 'unpaid', reminder: 'not sent', reminderLog: [],
      paidDate: null, paidAmount: 0, payments: [],
      recurring: recurring,
      recurringNext: recurring ? iso(addFreq(new Date(issue + 'T00:00:00'), recurring)) : null,
      ladder: defaultLadder(),
      items: calc.items, discountType: $('genDiscountType').value,
      discountValue: parseFloat($('genDiscountValue').value) || 0,
      taxRate: calc.taxRate, notes: notes, paymentLink: paymentLink
    };
    state.invoices.unshift(inv);
    save(); renderAll();
    f.reset();
    resetGenForm();
    openInvoiceModal(id);
  });
  $('scrollToGeneratorBtn').addEventListener('click', function () {
    $('generatorPanel').scrollIntoView({ behavior: 'smooth', block: 'center' });
    var first = $('genForm').querySelector('input[name="client"]');
    if (first) first.focus();
  });
  $('scrollToCsvBtn').addEventListener('click', function () {
    $('csvPanel').scrollIntoView({ behavior: 'smooth', block: 'center' });
  });

  /* ---------- Invoice view: professional document, print, send ---------- */
  var currentInvoiceId = null;
  function invoiceItems(inv) {
    if (inv.items && inv.items.length) return inv.items;
    return [{ desc: 'Invoice ' + inv.id, qty: 1, rate: inv.amount }];
  }
  function invoiceTotals(inv) {
    var items = invoiceItems(inv);
    var subtotal = round2(items.reduce(function (s, it) { return s + it.qty * it.rate; }, 0));
    var discount = inv.discountType === 'percent'
      ? round2(subtotal * Math.min(100, Math.max(0, inv.discountValue || 0)) / 100)
      : round2(Math.min(subtotal, Math.max(0, inv.discountValue || 0)));
    var tax = round2((subtotal - discount) * (inv.taxRate || 0) / 100);
    return { items: items, subtotal: subtotal, discount: discount, tax: tax, total: round2(subtotal - discount + tax) };
  }
  function invoiceText(inv) {
    var t = invoiceTotals(inv);
    var lines = [];
    lines.push(state.business);
    lines.push('Invoice ' + inv.id);
    lines.push('Issued: ' + fmtDate(inv.issueDate) + '  ·  Due: ' + fmtDate(inv.due));
    lines.push('');
    lines.push('Bill to: ' + inv.client);
    if (inv.customerAddress) lines.push(inv.customerAddress);
    if (inv.clientEmail) lines.push(inv.clientEmail);
    lines.push('');
    t.items.forEach(function (it) {
      lines.push(it.desc + ' — ' + it.qty + ' × ' + moneyExact(it.rate) + ' = ' + moneyExact(it.qty * it.rate));
    });
    lines.push('');
    lines.push('Subtotal: ' + moneyExact(t.subtotal));
    if (t.discount > 0) lines.push('Discount: −' + moneyExact(t.discount));
    if (t.tax > 0) lines.push('Tax (' + (inv.taxRate || 0) + '%): ' + moneyExact(t.tax));
    lines.push('Total due: ' + moneyExact(t.total));
    if (!isPaid(inv) && inv.paidAmount > 0) lines.push('Already paid: ' + moneyExact(inv.paidAmount) + '  ·  Balance owed: ' + moneyExact(balance(inv)));
    if (isPaid(inv)) lines.push('Status: PAID' + (inv.paidDate ? ' on ' + fmtDate(inv.paidDate) : ''));
    if (inv.paymentLink) lines.push('Pay here: ' + inv.paymentLink);
    if (inv.notes) lines.push('', inv.notes);
    lines.push('', 'Thank you,', state.business);
    return lines.join('\n');
  }
  function renderInvoiceDoc(inv) {
    var t = invoiceTotals(inv);
    var rows = t.items.map(function (it) {
      return '<tr><td>' + esc(it.desc) + '</td><td>' + it.qty + '</td><td>' + moneyExact(it.rate) + '</td><td style="text-align:right">' + moneyExact(it.qty * it.rate) + '</td></tr>';
    }).join('');
    var paidNote = '';
    if (isPaid(inv)) paidNote = '<p><span class="tag paid">Paid' + (inv.paidDate ? ' ' + fmtDate(inv.paidDate) : '') + '</span></p>';
    else if (inv.paidAmount > 0) paidNote = '<p class="muted">Already paid: ' + moneyExact(inv.paidAmount) + ' · Balance owed: <strong>' + moneyExact(balance(inv)) + '</strong></p>';
    $('invoicePrintArea').innerHTML =
      '<div class="invoice-doc">' +
      '<div class="inv-top"><div><h2>' + esc(state.business) + '</h2>' +
      '<p class="inv-meta">Invoice ' + esc(inv.id) + '</p>' + paidNote + '</div>' +
      '<div style="text-align:right"><p class="inv-meta">Issued: ' + fmtDate(inv.issueDate) + '<br/>Due: ' + fmtDate(inv.due) + '</p></div></div>' +
      '<p style="margin-top:14px"><strong>Bill to</strong><br/>' + esc(inv.client) + '<br/>' +
      (inv.customerAddress ? esc(inv.customerAddress) + '<br/>' : '') +
      (inv.clientEmail ? esc(inv.clientEmail) : '') + '</p>' +
      '<div class="table-wrap" style="box-shadow:none"><table><thead><tr><th>Description</th><th>Qty</th><th>Rate</th><th style="text-align:right">Amount</th></tr></thead><tbody>' + rows + '</tbody></table></div>' +
      '<table class="totals"><tbody>' +
      '<tr><td>Subtotal</td><td style="text-align:right">' + moneyExact(t.subtotal) + '</td></tr>' +
      (t.discount > 0 ? '<tr><td>Discount</td><td style="text-align:right">−' + moneyExact(t.discount) + '</td></tr>' : '') +
      (t.tax > 0 ? '<tr><td>Tax (' + (inv.taxRate || 0) + '%)</td><td style="text-align:right">' + moneyExact(t.tax) + '</td></tr>' : '') +
      '<tr><td>Total due</td><td style="text-align:right">' + moneyExact(t.total) + '</td></tr>' +
      '</tbody></table>' +
      (inv.paymentLink ? '<p style="margin-top:14px">Pay here: <a href="' + esc(inv.paymentLink) + '" target="_blank" rel="noopener">' + esc(inv.paymentLink) + '</a></p>' : '') +
      (inv.notes ? '<p class="muted">' + esc(inv.notes) + '</p>' : '') +
      '<p class="muted" style="margin-top:18px">Thank you — ' + esc(state.business) + '</p>' +
      '</div>';
  }
  function ladderStatusText(inv) {
    if (isPaid(inv)) return 'Sequence stopped — invoice paid in full.';
    var lad = inv.ladder || defaultLadder();
    if (!lad.enabled) return 'Reminder sequence is off for this invoice. Turn it on below to chase it 3 days before the due date, on the due date, and 1, 3, 7, 14, and 30 days after.';
    var d = daysOverdue(inv);
    var dueSteps = LADDER_STEPS.filter(function (s) { return stepIsDue(s.key, d) && lad.email[s.key]; });
    if (d < -3) return 'Sequence is on. The first step is 3 days before the due date (' + fmtDate(inv.due) + ').';
    var sent = sentSteps(inv, 'email');
    var next = LADDER_STEPS.filter(function (s) { return !stepIsDue(s.key, d) && lad.email[s.key]; })[0];
    if (!dueSteps.length) return 'Sequence is on. No email step is due yet (' + (d < 0 ? Math.abs(d) + (d === -1 ? ' day before the due date' : ' days before the due date') : d + (d === 1 ? ' day' : ' days') + ' overdue') + ').';
    var done = dueSteps.filter(function (s) { return sent.indexOf(s.key) !== -1; });
    if (done.length === dueSteps.length) return 'All due email steps have been sent (latest: ' + C.ladderLabel(dueSteps[dueSteps.length - 1].key) + '). Next step: ' + (next ? C.ladderLabel(next.key) : '—') + '.';
    var nextDue = dueSteps.filter(function (s) { return sent.indexOf(s.key) === -1; })[0];
    return 'Step ' + C.ladderLabel(nextDue.key) + ' is due and has not been sent yet. Draft it from the ledger to send it.';
  }
  function renderServerLadderBox(inv) {
    $('ladderStatusText').textContent = 'Loading sequence status from the backend…';
    $('ladderSteps').innerHTML = '';
    C.apiInvoiceSequences(inv.serverId).then(function (r) {
      if (!r.ok || !r.rows) {
        $('ladderStatusText').textContent = 'Could not load the sequence status from the backend: ' + (r.error || ('HTTP ' + r.status)) + '.';
        return;
      }
      var rows = r.rows;
      var byStep = {};
      rows.forEach(function (row) {
        (byStep[row.step] = byStep[row.step] || []).push(row);
      });
      if (isPaid(inv)) {
        $('ladderStatusText').textContent = 'Sequence stopped — invoice paid in full.';
      } else if (!rows.length) {
        $('ladderStatusText').textContent = 'No sequence rows exist for this invoice yet on the backend. Press “Create sequence rows” and the backend will create them for the enabled steps.';
      } else {
        var sent = rows.filter(function (x) { return x.status === 'sent'; }).length;
        $('ladderStatusText').textContent = rows.length + ' sequence rows on the backend (' + sent + ' sent). Steps follow the business reminder settings in Settings.';
      }
      var html = LADDER_STEPS.map(function (s) {
        var stepRows = byStep[s.key] || [];
        var desc;
        if (!stepRows.length) {
          desc = '<span class="toggle-note">No row yet — step not enabled, or rows not created.</span>';
        } else {
          desc = stepRows.map(function (row) {
            var when = row.sent_at ? 'sent ' + new Date(row.sent_at).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })
              : 'scheduled ' + new Date(row.scheduled_at).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
            return '<span class="toggle-note">' + esc(row.channel) + ': ' + esc(row.status) + ' (' + when + ')</span>';
          }).join(' ');
        }
        return '<div class="check-row"><label><strong>' + C.ladderLabel(s.key) + '</strong></label>' + desc + '</div>';
      }).join('');
      html += '<div class="row" style="margin-top:10px"><button class="btn btn-ghost btn-sm" id="ensureSeqBtn" type="button">Create sequence rows</button> <span class="muted small" id="ensureSeqStatus" role="status"></span></div>';
      $('ladderSteps').innerHTML = html;
      $('ensureSeqBtn').addEventListener('click', function () {
        $('ensureSeqStatus').textContent = 'Creating…';
        C.apiEnsureSequences(inv.serverId).then(function (r2) {
          if (!r2.ok) { $('ensureSeqStatus').textContent = 'Could not create rows: ' + (r2.error || ('HTTP ' + r2.status)) + '.'; return; }
          if (r2.rows && r2.rows.length) { renderServerLadderBox(inv); return; }
          /* The call succeeded but no step is due yet for this
             invoice, so the backend correctly created no rows —
             say so instead of silently showing the same empty state. */
          $('ensureSeqStatus').textContent = 'Checked just now — no step is due yet for this invoice, so no rows were created. The first step is 3 days before the due date (' + fmtDate(inv.due) + ').';
        });
      });
    });
  }
  function renderLadderBox(inv) {
    /* Server mode: sequence status comes from the backend
       (GET /invoices/{id}/sequences) — the local per-invoice toggles
       do not apply to server invoices. */
    if (serverMode && inv.serverId) { renderServerLadderBox(inv); return; }
    $('ladderStatusText').textContent = ladderStatusText(inv);
    var lad = inv.ladder || defaultLadder();
    if (!inv.ladder) { inv.ladder = lad; }
    var html = '<div class="check-row"><input type="checkbox" id="ladderEnabled" ' + (lad.enabled ? 'checked' : '') + '/>' +
      '<label for="ladderEnabled"><strong>Reminder sequence on for this invoice</strong></label></div>';
    html += '<div style="margin-top:10px">' + LADDER_STEPS.map(function (s) {
      var emailOn = !!lad.email[s.key];
      return '<div class="check-row"><input type="checkbox" data-ladder-email="' + s.key + '" ' + (emailOn ? 'checked' : '') + ' ' + (lad.enabled ? '' : 'disabled') + '/>' +
        '<label><strong>' + C.ladderLabel(s.key) + ' — email</strong> <span class="toggle-note">' + (emailOn ? 'On: a reminder is drafted ' + C.ladderLabel(s.key).toLowerCase() + '.' : 'Off: no reminder ' + C.ladderLabel(s.key).toLowerCase() + '.') + '</span></label>' +
        '<span class="toggle-note" style="margin-left:auto">WhatsApp: not set up yet</span></div>';
    }).join('') + '</div>';
    $('ladderSteps').innerHTML = html;
    $('ladderEnabled').addEventListener('change', function (e) {
      inv.ladder.enabled = e.target.checked;
      save(); renderLadderBox(inv); renderLedger();
    });
    Array.prototype.forEach.call($('ladderSteps').querySelectorAll('[data-ladder-email]'), function (cb) {
      cb.addEventListener('change', function () {
        inv.ladder.email[cb.getAttribute('data-ladder-email')] = cb.checked;
        save(); renderLadderBox(inv); renderLedger();
      });
    });
  }
  function openInvoiceModal(invoiceId) {
    var inv = state.invoices.find(function (i) { return i.id === invoiceId; });
    if (!inv) return;
    currentInvoiceId = invoiceId;
    $('invoiceModalTitle').textContent = 'Invoice ' + inv.id + ' — ' + inv.client;
    renderInvoiceDoc(inv);
    showError($('invoiceSendError'), null);
    showFormOk($('invoiceSendOk'), null);
    renderLadderBox(inv);
    show($('invoiceModal'), true);
  }
  function closeInvoiceModal() { show($('invoiceModal'), false); currentInvoiceId = null; }
  $('invoiceCloseBtn').addEventListener('click', closeInvoiceModal);
  $('invoiceModal').addEventListener('click', function (e) { if (e.target === $('invoiceModal')) closeInvoiceModal(); });
  $('invoicePrintBtn').addEventListener('click', function () { window.print(); });
  $('invoiceEditBtn').addEventListener('click', function () {
    if (!currentInvoiceId) return;
    var id = currentInvoiceId;
    closeInvoiceModal();
    openEdit('invoice', id);
  });
  $('invoiceRecordPaymentBtn').addEventListener('click', function () {
    if (!currentInvoiceId) return;
    var id = currentInvoiceId;
    closeInvoiceModal();
    openPaymentModal(id);
  });
  $('invoiceSendEmailBtn').addEventListener('click', function () {
    var inv = state.invoices.find(function (i) { return i.id === currentInvoiceId; });
    if (!inv) return;
    showError($('invoiceSendError'), null);
    showFormOk($('invoiceSendOk'), null);
    if (isPaid(inv)) return showError($('invoiceSendError'), 'This invoice is already paid in full — there is nothing to send.');
    if (!inv.clientEmail) return showError($('invoiceSendError'), 'This customer has no email on file. Add it with “Edit invoice” first.');
    if (!gmailConnected) return showError($('invoiceSendError'), 'Email is not connected yet. Connect Gmail in the Email screen first — nothing was sent.');
    var btn = $('invoiceSendEmailBtn');
    btn.disabled = true; btn.textContent = 'Sending…';
    sendGmailMessage({
      to: inv.clientEmail,
      subject: 'Invoice ' + inv.id + ' from ' + state.business + ' — ' + moneyExact(balance(inv)) + ' due ' + fmtDate(inv.due),
      body: invoiceText(inv)
    }).then(function () {
      logReminder(inv, 'invoice', 'email');
      save(); renderAll();
      showFormOk($('invoiceSendOk'), 'Invoice sent to ' + inv.clientEmail + ' via Gmail.');
      btn.disabled = false; btn.textContent = 'Send via email';
      renderLadderBox(inv);
    }).catch(function (err) {
      btn.disabled = false; btn.textContent = 'Send via email';
      showError($('invoiceSendError'), 'Could not send via Gmail: ' + (err && err.message ? err.message : 'unknown error'));
    });
  });

  /* ---------- Partial payments ---------- */
  var currentPaymentInvoiceId = null;
  function openPaymentModal(invoiceId) {
    var inv = state.invoices.find(function (i) { return i.id === invoiceId; });
    if (!inv || isPaid(inv)) return;
    currentPaymentInvoiceId = invoiceId;
    $('paymentInvoiceText').textContent = 'Invoice ' + inv.id + ' — ' + inv.client + ' · balance owed ' + moneyExact(balance(inv)) + ' of ' + moneyExact(inv.amount) + '.';
    show($('paymentNoteHint'), serverMode);
    var f = $('paymentForm');
    field(f, 'amount').value = balance(inv);
    field(f, 'date').value = iso(today);
    field(f, 'note').value = '';
    showError($('paymentError'), null);
    show($('paymentModal'), true);
    field(f, 'amount').focus();
  }
  function closePaymentModal() { show($('paymentModal'), false); currentPaymentInvoiceId = null; }
  $('paymentCancelBtn').addEventListener('click', closePaymentModal);
  $('paymentModal').addEventListener('click', function (e) { if (e.target === $('paymentModal')) closePaymentModal(); });
  $('paymentForm').addEventListener('submit', function (e) {
    e.preventDefault();
    var inv = state.invoices.find(function (i) { return i.id === currentPaymentInvoiceId; });
    if (!inv) return;
    var f = e.target;
    var amount = round2(parseFloat(field(f, 'amount').value) || 0);
    var date = field(f, 'date').value;
    var note = field(f, 'note').value.trim();
    if (!(amount > 0)) return showError($('paymentError'), 'Amount must be more than 0.');
    if (amount > balance(inv) + 0.009) return showError($('paymentError'), 'Amount is more than the balance owed (' + moneyExact(balance(inv)) + ').');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return showError($('paymentError'), 'Please pick a valid date.');
    showError($('paymentError'), null);
    if (serverMode && inv.serverId) {
      /* POST /invoices/{id}/mark-paid. The backend stores the payment
         row; the note is not stored by the backend yet (see the note
         under the field), and the payment date follows the server. */
      var pbtn = e.target.querySelector('button[type="submit"]');
      pbtn.disabled = true; pbtn.textContent = 'Recording…';
      C.apiMarkPaid(inv.serverId, dollarsToCents(amount)).then(function (r) {
        pbtn.disabled = false; pbtn.textContent = 'Record payment';
        if (!r.ok) {
          if (r.status === 409) return showError($('paymentError'), 'This invoice is already paid in full on the backend.');
          if (r.status === 422) return showError($('paymentError'), 'The backend refused the amount: ' + (r.error || 'more than the balance owed') + '.');
          return showError($('paymentError'), 'Could not record the payment on the backend: ' + (r.error || ('HTTP ' + r.status)) + '.');
        }
        closePaymentModal();
        reloadServerData();
      });
      return;
    }
    inv.payments = inv.payments || [];
    inv.payments.push({ amount: amount, date: date, note: note });
    inv.paidAmount = round2((inv.paidAmount || 0) + amount);
    if (isPaid(inv)) {
      inv.status = 'paid';
      inv.paidDate = date;
      inv.reminder = 'stopped';
    }
    save(); closePaymentModal(); renderAll();
  });

  /* ---------- Customer view ---------- */
  function openCustomerModal(name) {
    if (serverMode) {
      /* Server overview: GET /customers/{id}/overview — totals,
         reliability, and payment history (partials included) from the
         backend. Invoice rows still come from the loaded ledger. */
      var cid = customerIdByName(name);
      $('customerModalTitle').textContent = name;
      $('customerModalBody').innerHTML = '<p class="muted">Loading customer overview from the backend…</p>';
      show($('customerModal'), true);
      if (!cid) { $('customerModalBody').innerHTML = '<p class="muted">Could not find that customer on the backend.</p>'; return; }
      C.apiCustomerOverview(cid).then(function (r) {
        if (!r.ok || !r.data) {
          $('customerModalBody').innerHTML = '<p class="muted">Could not load the customer overview from the backend: ' + esc(r.error || ('HTTP ' + r.status)) + '.</p>';
          return;
        }
        renderCustomerModalBody(name, overviewToStats(name, r.data));
      });
      return;
    }
    renderCustomerModalBody(name, customerStats(name));
  }
  /* Convert GET /customers/{id}/overview into the local stats shape
     the modal renders (amounts are minor units on the wire). */
  function overviewToStats(name, ov) {
    var invs = state.invoices.filter(function (i) { return i.client === name; });
    var payments = (ov.payments || []).map(function (p) {
      var inv = null;
      state.invoices.forEach(function (i) { if (i.serverId === p.invoice_id) inv = i; });
      return { invoiceId: inv ? inv.id : '—', amount: centsToDollars(p.amount), date: String(p.paid_at || '').slice(0, 10), note: p.notes || p.method || '' };
    });
    var rel = ov.reliability || { paid_on_time: 0, paid_late: 0 };
    return { invs: invs, owed: centsToDollars(ov.total_owed_minor), total: centsToDollars(ov.total_invoiced_minor),
      paidCount: (rel.paid_on_time || 0) + (rel.paid_late || 0),
      partialCount: invs.filter(function (i) { return isPartial(i); }).length,
      payments: payments, totalPaid: payments.reduce(function (s, p) { return s + p.amount; }, 0),
      onTime: rel.paid_on_time || 0, late: rel.paid_late || 0,
      lastReminder: ov.last_reminder ? ov.last_reminder.sent_at : null };
  }
  function renderCustomerModalBody(name, st) {
    $('customerModalTitle').textContent = name;
    var rows = st.invs.map(function (inv) {
      var status = isPaid(inv) ? 'Paid ' + fmtDate(inv.paidDate) : isPartial(inv) ? 'Partially paid — ' + moneyExact(balance(inv)) + ' owed' : 'Unpaid — ' + moneyExact(balance(inv)) + ' owed';
      return '<tr><td>' + esc(inv.id) + '</td><td>' + fmtDate(inv.issueDate) + '</td><td>' + fmtDate(inv.due) + '</td><td>' + status + '</td><td>' + moneyExact(inv.amount) + '</td></tr>';
    }).join('');
    var payments = st.payments;
    var payRows = payments.length ? payments.map(function (p) {
      return '<tr><td>' + esc(p.invoiceId) + '</td><td>' + fmtDate(p.date) + '</td><td>' + esc(p.note) + '</td><td>' + moneyExact(p.amount) + '</td></tr>';
    }).join('') : '<tr><td colspan="4" class="muted">No payments recorded yet.</td></tr>';
    var reliability = payments.length === 0 ? 'No payments yet — reliability will show once this customer pays an invoice.'
      : st.paidCount === 0 ? 'Partial payment received: ' + moneyExact(st.totalPaid) + ' paid so far across ' + st.partialCount + (st.partialCount === 1 ? ' invoice' : ' invoices') + '. No invoice paid in full yet, so on-time reliability is not measured yet.'
      : st.late === 0 ? 'Pays on time: ' + st.onTime + ' of ' + st.paidCount + ' paid invoices were paid by the due date.'
      : st.onTime + ' of ' + st.paidCount + ' paid invoices were on time, ' + st.late + ' were late.';
    var lastReminder = st.lastReminder
      ? new Date(st.lastReminder).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })
      : 'No reminder sent yet.';
    $('customerModalBody').innerHTML =
      '<div class="cards">' +
      '<div class="card kpi"><span class="kpi-label">Total owed</span><span class="kpi-value money">' + money(st.owed) + '</span><span class="kpi-sub">Across ' + st.invs.length + (st.invs.length === 1 ? ' invoice' : ' invoices') + '</span></div>' +
      '<div class="card kpi"><span class="kpi-label">Total invoiced</span><span class="kpi-value money">' + money(st.total) + '</span><span class="kpi-sub">' + st.paidCount + ' paid in full' + (st.partialCount ? ' · ' + st.partialCount + ' partially paid' : '') + ' · ' + moneyExact(st.totalPaid) + ' received</span></div>' +
      '<div class="card kpi"><span class="kpi-label">Reliability</span><span class="kpi-value" style="font-size:1.1rem">' + esc(reliability) + '</span><span class="kpi-sub">Last reminder sent: ' + esc(lastReminder) + '</span></div>' +
      '</div>' +
      '<h3>Payment history</h3>' +
      '<div class="table-wrap"><table><thead><tr><th>Invoice</th><th>Date</th><th>Note</th><th>Amount</th></tr></thead><tbody>' + payRows + '</tbody></table></div>' +
      '<h3>Invoices</h3>' +
      '<div class="table-wrap"><table><thead><tr><th>Invoice</th><th>Issued</th><th>Due</th><th>Status</th><th>Amount</th></tr></thead><tbody>' + rows + '</tbody></table></div>';
    show($('customerModal'), true);
  }
  function closeCustomerModal() { show($('customerModal'), false); }
  $('customerCloseBtn').addEventListener('click', closeCustomerModal);
  $('customerModal').addEventListener('click', function (e) { if (e.target === $('customerModal')) closeCustomerModal(); });

  /* ---------- Finance ---------- */
  function renderFinance() {
    var income, exp, pay, out, invoiced, received, srcNote;
    if (serverFinance && serverFinance.summary) {
      /* Server figures are minor units; local figures are dollars. */
      var s = serverFinance.summary;
      income = (s.income_minor || 0) / 100;
      exp = (s.expenses_minor || 0) / 100;
      pay = (s.payroll_minor || 0) / 100;
      out = (s.money_out_minor || 0) / 100;
      invoiced = (s.invoices_sent_minor || 0) / 100;
      received = income;
      srcNote = 'From backend server' + (s.currency ? ' · ' + s.currency : '');
    } else {
      income = collectedThisMonth();
      exp = expensesThisMonth();
      pay = payrollTotal();
      out = exp + pay;
      invoiced = state.invoices.reduce(function (s, i) { return s + i.amount; }, 0);
      received = allPayments().reduce(function (s, p) { return s + p.amount; }, 0);
      srcNote = C.getApiBase() ? 'Calculated in this browser (server figures unavailable)' : 'Calculated in this browser';
    }

    $('finIn').textContent = money(income);
    $('finIn').nextElementSibling.textContent = 'Payments received in ' + monthLabel(today);
    $('finOut').textContent = money(out);
    $('finOut').nextElementSibling.textContent = 'Expenses ' + money(exp) + ' + payroll ' + money(pay);
    $('finSentVs').textContent = money(invoiced) + ' sent · ' + money(received) + ' received';
    $('finInSrc').textContent = srcNote;
    $('finOutSrc').textContent = srcNote;

    show($('expenseEmpty'), state.expenses.length === 0);
    $('expenseRows').innerHTML = state.expenses.map(function (e) {
      return '<tr><td>' + esc(e.label) + '</td><td>' + fmtDate(e.date) + '</td><td>' + money(e.amount) +
        '</td><td><button class="btn btn-ghost btn-sm" data-edit-expense="' + esc(e.id) + '" type="button">Edit</button> ' +
        '<button class="btn btn-danger btn-sm" data-del-expense="' + esc(e.id) + '" type="button">Delete</button></td></tr>';
    }).join('');
    $('expenseTotal').textContent = money(state.expenses.reduce(function (s, e) { return s + e.amount; }, 0));

    show($('payrollEmpty'), state.payroll.length === 0);
    $('payrollRows').innerHTML = state.payroll.map(function (p) {
      return '<tr><td>' + esc(p.name) + '</td><td>' + esc(p.role) + '</td><td>' + money(p.pay) +
        '</td><td><button class="btn btn-ghost btn-sm" data-edit-payroll="' + esc(p.id) + '" type="button">Edit</button> ' +
        '<button class="btn btn-danger btn-sm" data-del-payroll="' + esc(p.id) + '" type="button">Delete</button></td></tr>';
    }).join('');
    $('payrollTotal').textContent = money(pay);
  }

  /* ---------- Profit ---------- */
  function renderProfit() {
    var income, expenses, profitThis, last, ml, rows, srcNote;
    ml = monthLabel(today);
    if (serverFinance && serverFinance.profit) {
      /* Server trend is minor units, months as YYYY-MM. */
      var p = serverFinance.profit;
      var toDollars = function (v) { return (v || 0) / 100; };
      var monthName = function (ym) {
        var parts = String(ym || '').split('-');
        if (parts.length !== 2) return ym;
        var d = new Date(parseInt(parts[0], 10), parseInt(parts[1], 10) - 1, 1);
        return d.toLocaleDateString('en-US', { month: 'short', year: 'numeric' });
      };
      income = toDollars(p.this_month.income_minor);
      expenses = toDollars(p.this_month.expenses_minor);
      profitThis = toDollars(p.this_month.profit_minor);
      last = { month: monthName(p.last_month.month), income: toDollars(p.last_month.income_minor), expenses: toDollars(p.last_month.expenses_minor) };
      rows = (p.trend || []).map(function (r) {
        return { month: monthName(r.month), income: toDollars(r.income_minor), expenses: toDollars(r.expenses_minor), profit: toDollars(r.profit_minor) };
      });
      srcNote = 'From backend server';
    } else {
      income = collectedThisMonth();
      expenses = expensesThisMonth() + payrollTotal();
      profitThis = income - expenses;
      last = state.history[state.history.length - 1];
      rows = state.history.map(function (h) {
        return { month: h.month, income: h.income, expenses: h.expenses, profit: h.income - h.expenses };
      });
      rows.push({ month: ml.replace(/(\w+) (\d+)/, function (_, mo, yr) { return mo.slice(0, 3) + ' ' + yr; }),
        income: income, expenses: expenses, profit: profitThis });
      srcNote = null;
    }
    var profitLast = last.income - last.expenses;

    $('profitThis').textContent = money(profitThis);
    $('profitThis').nextElementSibling.textContent =
      'Income ' + money(income) + ' − expenses ' + money(expenses) + ' (payroll included)' + (srcNote ? ' · ' + srcNote : '');
    $('profitThis').previousElementSibling.textContent = 'Profit this month (' + ml + ')';
    $('profitLast').textContent = money(profitLast);
    $('profitLast').nextElementSibling.textContent =
      'Income ' + money(last.income) + ' − expenses ' + money(last.expenses);
    $('profitLast').previousElementSibling.textContent = 'Profit last month (' + last.month + ')';
    $('profitChange').textContent = money(profitThis - profitLast);
    $('profitChange').nextElementSibling.textContent =
      profitThis >= profitLast ? 'Up on last month' : ml + ' income was lower; costs stayed similar';

    var max = Math.max.apply(null, rows.map(function (r) { return Math.max(r.income, r.expenses, Math.abs(r.profit)); }).concat([1]));

    $('trendChart').innerHTML = rows.map(function (r) {
      function bar(cls, v) {
        var w = Math.max(8, Math.round(Math.abs(v) / max * 100));
        return '<span class="bar ' + cls + '" style="width:' + w + '%">' + money(v) + '</span>';
      }
      return '<div class="chart-row"><span class="chart-month">' + r.month + '</span>' +
        bar('bar-income', r.income) + bar('bar-expense', r.expenses) +
        bar(r.profit < 0 ? 'bar-profit neg' : 'bar-profit', r.profit) + '</div>';
    }).join('');
    $('trendRows').innerHTML = rows.map(function (r) {
      return '<tr><td>' + r.month + '</td><td>' + money(r.income) + '</td><td>' +
        money(r.expenses) + '</td><td>' + money(r.profit) + '</td></tr>';
    }).join('');
  }

  /* Amount labels that name the currency (Amount (GBP), Monthly pay
     (GBP)) follow the business currency too. */
  function renderCurrencyLabels() {
    Array.prototype.forEach.call(document.querySelectorAll('[data-cur-code]'), function (el) {
      el.textContent = String(serverCurrency || 'GBP').toUpperCase();
    });
  }

  function renderAll() { renderCurrencyLabels(); renderDashboard(); renderFinance(); renderProfit(); renderReport(); }

  /* ---------- Reports + export ----------
     Monthly summary (local figures, or the backend's when the selected
     month is the current month and a backend is connected) and CSV
     exports that download to the device. Nothing is uploaded. */
  function reportMonthKey() {
    var v = $('reportMonth').value;
    return v || monthKey(today);
  }
  function renderReport() {
    var key = reportMonthKey();
    var year = parseInt(key.slice(0, 4), 10), mon = parseInt(key.slice(5, 7), 10) - 1;
    var monthDate = new Date(year, mon, 1);
    var income, expenses, pay, profit, srcNote;
    if (serverMode && serverReportData && serverReportData.month === key) {
      income = centsToDollars(serverReportData.income_minor);
      expenses = centsToDollars(serverReportData.expenses_minor);
      pay = centsToDollars(serverReportData.payroll_minor);
      srcNote = 'From backend server';
    } else if (key === monthKey(today) && serverFinance && serverFinance.summary) {
      var s = serverFinance.summary;
      income = (s.income_minor || 0) / 100;
      expenses = (s.expenses_minor || 0) / 100;
      pay = (s.payroll_minor || 0) / 100;
      srcNote = 'From backend server';
    } else {
      income = allPayments().filter(function (p) { return p.date && p.date.slice(0, 7) === key; })
        .reduce(function (s, p) { return s + p.amount; }, 0);
      expenses = state.expenses.filter(function (e) { return e.date && e.date.slice(0, 7) === key; })
        .reduce(function (s, e) { return s + e.amount; }, 0);
      pay = payrollTotal();
      srcNote = 'Calculated in this browser';
    }
    profit = round2(income - expenses - pay);
    var issued = state.invoices.filter(function (i) { return (i.issueDate || '').slice(0, 7) === key; });
    /* "Paid" means paid IN FULL: balance 0 with a paid date in this
       month. A partially-paid invoice is never counted as paid — it
       is counted separately below, from its payment rows dated in
       this month. */
    var paidInMonth = state.invoices.filter(function (i) {
      return isPaid(i) && (i.paidAmount || 0) > 0 && (i.paidDate || '').slice(0, 7) === key;
    });
    var partialInMonth = state.invoices.filter(function (i) {
      return isPartial(i) && (i.payments || []).some(function (p) { return (p.date || '').slice(0, 7) === key; });
    });
    var overdueNow = state.invoices.filter(function (i) { return !isPaid(i) && daysOverdue(i) > 0; }).length;
    $('reportCards').innerHTML =
      '<div class="card kpi"><span class="kpi-label">Money in (' + monthLabel(monthDate) + ')</span><span class="kpi-value money">' + money(income) + '</span><span class="kpi-sub">' + srcNote + '</span></div>' +
      '<div class="card kpi"><span class="kpi-label">Money out</span><span class="kpi-value money">' + money(expenses + pay) + '</span><span class="kpi-sub">Expenses ' + money(expenses) + ' + payroll ' + money(pay) + '</span></div>' +
      '<div class="card kpi"><span class="kpi-label">Profit</span><span class="kpi-value money">' + money(profit) + '</span><span class="kpi-sub">Income − expenses (payroll included)</span></div>' +
      '<div class="card kpi"><span class="kpi-label">Invoices issued</span><span class="kpi-value money">' + issued.length + '</span><span class="kpi-sub">' + paidInMonth.length + ' paid in full in this month · ' + partialInMonth.length + ' partially paid · ' + overdueNow + ' overdue now</span></div>';
    show($('reportEmpty'), issued.length === 0);
    $('reportRows').innerHTML = issued.map(function (inv) {
      var status = isPaid(inv) ? 'Paid' : isPartial(inv) ? 'Partially paid' : 'Unpaid';
      return '<tr><td>' + esc(inv.id) + '</td><td>' + esc(inv.client) + '</td><td>' + fmtDate(inv.issueDate) + '</td><td>' + fmtDate(inv.due) + '</td><td>' + status + '</td><td>' + moneyExact(inv.amount) + '</td><td>' + moneyExact(balance(inv)) + '</td></tr>';
    }).join('');
  }
  $('reportMonth').value = monthKey(today);
  $('refreshReportBtn').addEventListener('click', function () {
    if (serverMode) {
      var key = reportMonthKey();
      C.apiFetchReport(key).then(function (rep) {
        if (rep && rep.month === key) serverReportData = rep;
        renderReport();
      });
    } else {
      renderReport();
    }
  });
  /* Fetch the server report for the shown month whenever server data
     loads, so Reports shows server figures for any month, not just
     the current one. */
  function refreshServerReport() {
    if (!serverMode) return;
    var key = reportMonthKey();
    C.apiFetchReport(key).then(function (rep) {
      if (rep && rep.month === key) { serverReportData = rep; renderReport(); }
    });
  }
  function csvCell(v) {
    var s = String(v == null ? '' : v);
    return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  }
  function buildCsv(header, rows) {
    return [header].concat(rows.map(function (r) { return r.map(csvCell).join(','); })).join('\n');
  }
  function downloadCsv(filename, csv) {
    try {
      var blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
      var url = URL.createObjectURL(blob);
      var a = document.createElement('a');
      a.href = url; a.download = filename;
      document.body.appendChild(a); a.click();
      setTimeout(function () { document.body.removeChild(a); URL.revokeObjectURL(url); }, 100);
      $('exportStatus').textContent = filename + ' downloaded.';
      return true;
    } catch (e) {
      $('exportStatus').textContent = 'This browser could not start the download. Try a recent browser version.';
      return false;
    }
  }
  $('exportInvoicesBtn').addEventListener('click', function () {
    var csv = buildCsv(['Invoice', 'Customer', 'Customer email', 'Issue date', 'Due date', 'Amount', 'Paid', 'Balance owed', 'Status'],
      state.invoices.map(function (i) {
        return [i.id, i.client, i.clientEmail || '', i.issueDate, i.due, i.amount.toFixed(2), (i.paidAmount || 0).toFixed(2), balance(i).toFixed(2), isPaid(i) ? 'Paid' : isPartial(i) ? 'Partially paid' : 'Unpaid'];
      }));
    downloadCsv('chaseflow-invoices.csv', csv);
  });
  $('exportPaymentsBtn').addEventListener('click', function () {
    var csv = buildCsv(['Invoice', 'Customer', 'Date', 'Note', 'Amount'],
      allPayments().map(function (p) { return [p.invoiceId, p.client, p.date, p.note, p.amount.toFixed(2)]; }));
    downloadCsv('chaseflow-payments.csv', csv);
  });
  $('exportExpensesBtn').addEventListener('click', function () {
    var csv = buildCsv(['Description', 'Date', 'Amount'],
      state.expenses.map(function (e) { return [e.label, e.date, e.amount.toFixed(2)]; }));
    downloadCsv('chaseflow-expenses.csv', csv);
  });

  /* ---------- Tabs ---------- */
  document.querySelectorAll('.tab').forEach(function (tab) {
    tab.addEventListener('click', function () {
      document.querySelectorAll('.tab').forEach(function (t) {
        t.classList.remove('active'); t.setAttribute('aria-selected', 'false');
      });
      tab.classList.add('active'); tab.setAttribute('aria-selected', 'true');
      document.querySelectorAll('.screen').forEach(function (s) { s.classList.remove('active'); });
      $('screen-' + tab.getAttribute('data-screen')).classList.add('active');
    });
  });

  /* ---------- Ledger filters ---------- */
  $('ledgerSearch').addEventListener('input', function (e) { ledgerFilter.search = e.target.value.trim(); renderLedger(); });
  $('ledgerStatusFilter').addEventListener('change', function (e) { ledgerFilter.status = e.target.value; renderLedger(); });
  $('ledgerDateFrom').addEventListener('change', function (e) { ledgerFilter.from = e.target.value; renderLedger(); });
  $('ledgerDateTo').addEventListener('change', function (e) { ledgerFilter.to = e.target.value; renderLedger(); });
  $('ledgerClearFilters').addEventListener('click', function () {
    ledgerFilter = { search: '', status: 'all', bucket: 'all', from: '', to: '' };
    $('ledgerSearch').value = '';
    $('ledgerStatusFilter').value = 'all';
    $('ledgerDateFrom').value = '';
    $('ledgerDateTo').value = '';
    document.querySelectorAll('#ledgerBucketPills .filter-pill').forEach(function (p) {
      p.classList.toggle('active', p.getAttribute('data-bucket') === 'all');
    });
    renderLedger();
  });
  document.querySelectorAll('#ledgerBucketPills .filter-pill').forEach(function (pill) {
    pill.addEventListener('click', function () {
      document.querySelectorAll('#ledgerBucketPills .filter-pill').forEach(function (p) { p.classList.remove('active'); });
      pill.classList.add('active');
      ledgerFilter.bucket = pill.getAttribute('data-bucket');
      renderLedger();
    });
  });

  /* ---------- Edit modal ---------- */
  var editContext = null;
  function fieldHtml(name, label, value, type, extra) {
    type = type || 'text';
    var attrs = extra || '';
    return '<label>' + label + ' <input name="' + name + '" type="' + type + '" value="' + esc(value) + '" ' + attrs + '/></label>';
  }
  function openEdit(type, key) {
    editContext = { type: type, key: key };
    var title = '', fields = '';
    if (type === 'invoice') {
      var inv = state.invoices.find(function (i) { return i.id === key; });
      if (!inv) return;
      title = 'Edit invoice ' + inv.id;
      if (serverMode) {
        /* The engine's PATCH /invoices only accepts status,
           amount_paid, and payment_link — totals and dates cannot be
           changed on the backend, so they are shown read-only here. */
        fields = fieldHtml('client', 'Customer', inv.client, 'text', 'required') +
          fieldHtml('clientEmail', 'Customer email (optional)', inv.clientEmail || '', 'email') +
          '<p class="muted small">Amount ' + moneyExact(inv.amount) + ' · due ' + fmtDate(inv.due) + ' — totals and dates cannot be changed on the backend. To change them, delete this invoice and create a new one.</p>' +
          fieldHtml('paymentLink', 'Payment link (optional)', inv.paymentLink || '', 'url') +
          '<label>Status <select name="status"><option value="unpaid"' + (inv.status !== 'paid' ? ' selected' : '') + '>Unpaid</option>' +
          '<option value="paid"' + (inv.status === 'paid' ? ' selected' : '') + '>Paid</option></select></label>' +
          '<p class="muted small">Repeat rules are managed in Settings → Recurring rules when a backend is connected.</p>';
      } else {
        fields = fieldHtml('client', 'Customer', inv.client, 'text', 'required') +
          fieldHtml('clientEmail', 'Customer email (optional)', inv.clientEmail || '', 'email') +
          fieldHtml('amount', 'Amount (USD)', inv.amount, 'number', 'min="0.01" step="0.01" required') +
          fieldHtml('due', 'Due date', inv.due, 'date', 'required') +
          fieldHtml('paymentLink', 'Payment link (optional)', inv.paymentLink || '', 'url') +
          '<label>Status <select name="status"><option value="unpaid"' + (inv.status !== 'paid' ? ' selected' : '') + '>Unpaid</option>' +
          '<option value="paid"' + (inv.status === 'paid' ? ' selected' : '') + '>Paid</option></select></label>' +
          '<label>Repeat <select name="recurring"><option value=""' + (!inv.recurring ? ' selected' : '') + '>Does not repeat</option>' +
          '<option value="weekly"' + (inv.recurring === 'weekly' ? ' selected' : '') + '>Repeats weekly</option>' +
          '<option value="monthly"' + (inv.recurring === 'monthly' ? ' selected' : '') + '>Repeats monthly</option></select></label>';
      }
    } else if (type === 'expense') {
      var ex = state.expenses.find(function (e) { return e.id === key; });
      if (!ex) return;
      title = 'Edit expense';
      fields = fieldHtml('label', 'Description', ex.label, 'text', 'required') +
        '<label>Category <select name="category">' +
        ['rent', 'software', 'fuel', 'marketing', 'other'].map(function (c) {
          return '<option value="' + c + '"' + ((ex.category || 'other') === c ? ' selected' : '') + '>' + c.charAt(0).toUpperCase() + c.slice(1) + '</option>';
        }).join('') + '</select></label>' +
        fieldHtml('amount', 'Amount (USD)', ex.amount, 'number', 'min="1" step="0.01" required') +
        fieldHtml('date', 'Date', ex.date, 'date', 'required');
    } else if (type === 'payroll') {
      var pr = state.payroll.find(function (p) { return p.id === key; });
      if (!pr) return;
      title = 'Edit payroll entry';
      fields = fieldHtml('name', 'Staff name', pr.name, 'text', 'required') +
        fieldHtml('role', 'Role', pr.role, 'text', 'required') +
        fieldHtml('pay', 'Monthly pay (USD)', pr.pay, 'number', 'min="1" step="0.01" required') +
        fieldHtml('payMonth', 'Pay month (YYYY-MM)', pr.payMonth || monthKey(today), 'text', 'pattern="\\d{4}-\\d{2}" required') +
        '<label>Status <select name="payStatus"><option value="pending"' + ((pr.status || 'pending') === 'pending' ? ' selected' : '') + '>Pending</option>' +
        '<option value="paid"' + (pr.status === 'paid' ? ' selected' : '') + '>Paid</option></select></label>';
    } else if (type === 'customer') {
      title = 'Rename customer';
      fields = fieldHtml('name', 'Customer name', key, 'text', 'required') +
        '<p class="muted small">Renaming updates every invoice for this customer.</p>';
    }
    $('editModalTitle').textContent = title;
    $('editFields').innerHTML = fields;
    showError($('editError'), null);
    show($('editModal'), true);
    var first = $('editFields').querySelector('input, select');
    if (first) first.focus();
  }
  function closeEdit() { show($('editModal'), false); editContext = null; }
  $('editCancelBtn').addEventListener('click', closeEdit);
  $('editModal').addEventListener('click', function (e) { if (e.target === $('editModal')) closeEdit(); });
  $('editForm').addEventListener('submit', function (e) {
    e.preventDefault();
    if (!editContext) return;
    var f = e.target, ctx = editContext;
    function bad(msg) { showError($('editError'), msg); }
    if (ctx.type === 'invoice') {
      var inv = state.invoices.find(function (i) { return i.id === ctx.key; });
      if (serverMode && inv.serverId) {
        /* Server edit: customer name/email via PATCH /customers,
           status via mark-paid (to paid) or PATCH status open (to
           unpaid), payment link via PATCH /invoices. Amount and due
           date are not editable on the backend (not offered in the
           form). Steps run in order; the first failure stops it. */
        var sClient = field(f, 'client').value.trim();
        var sEmail = field(f, 'clientEmail').value.trim();
        var sLink = field(f, 'paymentLink') ? field(f, 'paymentLink').value.trim() : '';
        var sStatus = field(f, 'status').value;
        if (!sClient) return bad('Customer name is required.');
        if (sEmail && !C.validEmail(sEmail)) return bad('Please enter a valid customer email, or leave it empty.');
        if (sLink && !/^https?:\/\//i.test(sLink)) return bad('Payment link should start with https://.');
        var custId = inv.customerId || customerIdByName(inv.client);
        var chain = Promise.resolve();
        if (custId && (sClient !== inv.client || sEmail !== (inv.clientEmail || ''))) {
          chain = chain.then(function () {
            var upd = {};
            if (sClient !== inv.client) upd.name = sClient;
            if (sEmail !== (inv.clientEmail || '')) upd.email = sEmail || null;
            if (sEmail === '') delete upd.email; /* backend cannot clear an email; keep the old one */
            if (!Object.keys(upd).length) return null;
            return C.apiUpdateCustomer(custId, upd).then(function (r) {
              if (!r.ok) throw new Error(r.error || ('HTTP ' + r.status));
            });
          });
        }
        chain = chain.then(function () {
          if (sStatus === 'paid' && !isPaid(inv)) {
            return C.apiMarkPaid(inv.serverId, null).then(function (r) {
              if (!r.ok) throw new Error(r.status === 409 ? 'Invoice is already paid in full on the backend.' : (r.error || ('HTTP ' + r.status)));
            });
          }
          if (sStatus === 'unpaid' && isPaid(inv)) {
            return C.apiUpdateInvoice(inv.serverId, { status: 'open' }).then(function (r) {
              if (!r.ok) throw new Error(r.error || ('HTTP ' + r.status));
            });
          }
          return null;
        }).then(function () {
          if ((sLink || '') !== (inv.paymentLink || '')) {
            return C.apiUpdateInvoice(inv.serverId, { payment_link: sLink || null }).then(function (r) {
              if (!r.ok) throw new Error(r.error || ('HTTP ' + r.status));
            });
          }
          return null;
        }).then(function () {
          closeEdit(); reloadServerData();
        }).catch(function (err) {
          bad('Could not save on the backend: ' + (err && err.message ? err.message : 'unknown error'));
        });
        return;
      }
      var client = field(f, 'client').value.trim();
      var amount = round2(parseFloat(field(f, 'amount').value));
      var due = field(f, 'due').value;
      var email = field(f, 'clientEmail').value.trim();
      var paymentLink = field(f, 'paymentLink') ? field(f, 'paymentLink').value.trim() : '';
      var recurring = field(f, 'recurring').value || null;
      if (!client) return bad('Customer name is required.');
      if (!(amount > 0)) return bad('Amount must be more than 0.');
      if (amount < (inv.paidAmount || 0)) return bad('Amount cannot be less than what is already paid (' + moneyExact(inv.paidAmount || 0) + ').');
      if (!/^\d{4}-\d{2}-\d{2}$/.test(due)) return bad('Please pick a valid due date.');
      if (email && !C.validEmail(email)) return bad('Please enter a valid customer email, or leave it empty.');
      if (paymentLink && !/^https?:\/\//i.test(paymentLink)) return bad('Payment link should start with https://.');
      inv.client = client; inv.clientEmail = email; inv.amount = amount; inv.due = due;
      inv.paymentLink = paymentLink;
      if (recurring !== inv.recurring) {
        inv.recurring = recurring;
        inv.recurringNext = recurring ? iso(addFreq(new Date(due + 'T00:00:00'), recurring)) : null;
      }
      if (field(f, 'status').value === 'paid' && inv.status !== 'paid') {
        if (!isPaid(inv)) {
          inv.payments = inv.payments || [];
          inv.payments.push({ amount: balance(inv), date: iso(today), note: 'Marked paid' });
          inv.paidAmount = inv.amount;
        }
        inv.status = 'paid'; inv.paidDate = iso(today); inv.reminder = 'stopped';
      }
      if (field(f, 'status').value === 'unpaid' && inv.status === 'paid') { inv.status = 'unpaid'; inv.paidDate = null; inv.reminder = 'not sent'; }
    } else if (ctx.type === 'expense') {
      var ex = state.expenses.find(function (x) { return x.id === ctx.key; });
      var label = field(f, 'label').value.trim();
      var amt = parseFloat(field(f, 'amount').value);
      var cat = field(f, 'category') ? field(f, 'category').value : (ex.category || 'other');
      if (!label) return bad('Description is required.');
      if (!(amt > 0)) return bad('Amount must be more than 0.');
      if (!/^\d{4}-\d{2}-\d{2}$/.test(field(f, 'date').value)) return bad('Please pick a valid date.');
      if (serverMode && ex.serverId) {
        C.apiUpdateExpense(ex.serverId, { payee: label, category: cat, amount: dollarsToCents(amt), expense_date: field(f, 'date').value }).then(function (r) {
          if (!r.ok) return bad('Could not save on the backend: ' + (r.error || ('HTTP ' + r.status)) + '.');
          closeEdit(); reloadServerData();
        });
        return;
      }
      ex.label = label; ex.amount = amt; ex.date = field(f, 'date').value; ex.category = cat;
    } else if (ctx.type === 'payroll') {
      var pr = state.payroll.find(function (p) { return p.id === ctx.key; });
      var name = field(f, 'name').value.trim(), role = field(f, 'role').value.trim();
      var pay = parseFloat(field(f, 'pay').value);
      var payMonth = field(f, 'payMonth') ? field(f, 'payMonth').value.trim() : (pr.payMonth || monthKey(today));
      var payStatus = field(f, 'payStatus') ? field(f, 'payStatus').value : (pr.status || 'pending');
      if (!name) return bad('Staff name is required.');
      if (!role) return bad('Role is required.');
      if (!(pay > 0)) return bad('Monthly pay must be more than 0.');
      if (!/^\d{4}-\d{2}$/.test(payMonth)) return bad('Pay month must look like YYYY-MM.');
      if (serverMode && pr.serverId) {
        C.apiUpdatePayroll(pr.serverId, { employee_name: name, role: role, amount: dollarsToCents(pay), pay_month: payMonth, status: payStatus }).then(function (r) {
          if (!r.ok) return bad('Could not save on the backend: ' + (r.error || ('HTTP ' + r.status)) + '.');
          closeEdit(); reloadServerData();
        });
        return;
      }
      pr.name = name; pr.role = role; pr.pay = pay; pr.payMonth = payMonth; pr.status = payStatus;
    } else if (ctx.type === 'customer') {
      var newName = field(f, 'name').value.trim();
      if (!newName) return bad('Customer name is required.');
      if (serverMode) {
        var cId = customerIdByName(ctx.key);
        if (!cId) return bad('Could not find that customer on the backend.');
        C.apiUpdateCustomer(cId, { name: newName }).then(function (r) {
          if (!r.ok) return bad('Could not save on the backend: ' + (r.error || ('HTTP ' + r.status)) + '.');
          closeEdit(); reloadServerData();
        });
        return;
      }
      state.invoices.forEach(function (i) { if (i.client === ctx.key) i.client = newName; });
    }
    save(); closeEdit(); renderAll();
  });

  /* ---------- Row actions (delegated) ---------- */
  document.addEventListener('click', function (e) {
    var t = e.target;
    if (!t.getAttribute) return;
    var viewId = t.getAttribute('data-view');
    var draftId = t.getAttribute('data-draft');
    var payId = t.getAttribute('data-pay');
    var reopenId = t.getAttribute('data-reopen');
    var recordId = t.getAttribute('data-record-payment');
    var sendId = t.getAttribute('data-send-email');
    var editInv = t.getAttribute('data-edit-invoice');
    var delInv = t.getAttribute('data-del-invoice');
    var editExp = t.getAttribute('data-edit-expense');
    var delExp = t.getAttribute('data-del-expense');
    var editPay = t.getAttribute('data-edit-payroll');
    var delPay = t.getAttribute('data-del-payroll');
    var editCust = t.getAttribute('data-edit-customer');
    var delCust = t.getAttribute('data-del-customer');
    var viewCust = t.getAttribute('data-view-customer');
    if (viewId) { openInvoiceModal(viewId); return; }
    if (draftId) { openDraft(draftId); return; }
    if (recordId) { openPaymentModal(recordId); return; }
    if (sendId) {
      openInvoiceModal(sendId);
      setTimeout(function () { $('invoiceSendEmailBtn').click(); }, 50);
      return;
    }
    if (payId) {
      var inv = state.invoices.find(function (i) { return i.id === payId; });
      if (inv && !isPaid(inv)) {
        if (serverMode && inv.serverId) {
          C.apiMarkPaid(inv.serverId, null).then(function (r) {
            if (!r.ok) { alert('Could not mark the invoice paid on the backend: ' + (r.error || ('HTTP ' + r.status)) + '.'); return; }
            if (state.draft && state.draft.invoiceId === payId) state.draft = null;
            reloadServerData();
          });
          return;
        }
        inv.payments = inv.payments || [];
        inv.payments.push({ amount: balance(inv), date: iso(today), note: 'Marked paid' });
        inv.paidAmount = inv.amount;
        inv.status = 'paid'; inv.paidDate = iso(today); inv.reminder = 'stopped';
        if (state.draft && state.draft.invoiceId === payId) state.draft = null;
        save(); renderAll();
      }
      return;
    }
    if (reopenId) {
      var ri = state.invoices.find(function (i) { return i.id === reopenId; });
      if (ri) {
        if (serverMode && ri.serverId) {
          C.apiUpdateInvoice(ri.serverId, { status: 'open' }).then(function (r) {
            if (!r.ok) { alert('Could not reopen the invoice on the backend: ' + (r.error || ('HTTP ' + r.status)) + '.'); return; }
            reloadServerData();
          });
          return;
        }
        ri.status = 'unpaid'; ri.paidDate = null; ri.reminder = 'not sent';
        save(); renderAll();
      }
      return;
    }
    if (editInv) { openEdit('invoice', editInv); return; }
    if (delInv) {
      var di = state.invoices.find(function (i) { return i.id === delInv; });
      if (di && confirm('Delete invoice ' + di.id + ' (' + di.client + ', ' + moneyExact(di.amount) + ')? This cannot be undone.')) {
        if (serverMode && di.serverId) {
          C.apiDeleteInvoice(di.serverId).then(function (r) {
            if (!r.ok) { alert('Could not delete the invoice on the backend: ' + (r.error || ('HTTP ' + r.status)) + '.'); return; }
            if (state.draft && state.draft.invoiceId === delInv) state.draft = null;
            reloadServerData();
          });
          return;
        }
        state.invoices = state.invoices.filter(function (i) { return i.id !== delInv; });
        if (state.draft && state.draft.invoiceId === delInv) state.draft = null;
        save(); renderAll();
      }
      return;
    }
    if (editExp) { openEdit('expense', editExp); return; }
    if (delExp) {
      var de = state.expenses.find(function (x) { return x.id === delExp; });
      if (de && confirm('Delete expense "' + de.label + '" (' + money(de.amount) + ')? This cannot be undone.')) {
        if (serverMode && de.serverId) {
          C.apiDeleteExpense(de.serverId).then(function (r) {
            if (!r.ok) { alert('Could not delete the expense on the backend: ' + (r.error || ('HTTP ' + r.status)) + '.'); return; }
            reloadServerData();
          });
          return;
        }
        state.expenses = state.expenses.filter(function (x) { return x.id !== delExp; });
        save(); renderAll();
      }
      return;
    }
    if (editPay) { openEdit('payroll', editPay); return; }
    if (delPay) {
      var dp = state.payroll.find(function (p) { return p.id === delPay; });
      if (dp && confirm('Delete payroll entry for ' + dp.name + ' (' + money(dp.pay) + '/month)? This cannot be undone.')) {
        if (serverMode && dp.serverId) {
          C.apiDeletePayroll(dp.serverId).then(function (r) {
            if (!r.ok) { alert('Could not delete the payroll entry on the backend: ' + (r.error || ('HTTP ' + r.status)) + '.'); return; }
            reloadServerData();
          });
          return;
        }
        state.payroll = state.payroll.filter(function (p) { return p.id !== delPay; });
        save(); renderAll();
      }
      return;
    }
    if (viewCust) { openCustomerModal(viewCust); return; }
    if (editCust) { openEdit('customer', editCust); return; }
    if (delCust) {
      var count = state.invoices.filter(function (i) { return i.client === delCust; }).length;
      if (confirm('Delete customer "' + delCust + '" and their ' + count + (count === 1 ? ' invoice' : ' invoices') + '? This cannot be undone.')) {
        if (serverMode) {
          var custId = customerIdByName(delCust);
          if (!custId) { alert('Could not find that customer on the backend.'); return; }
          if (count > 0) { alert('The backend will not delete a customer that still has invoices (HTTP 409). Delete their invoices first, then the customer.'); return; }
          C.apiDeleteCustomer(custId).then(function (r) {
            if (!r.ok) { alert('Could not delete the customer on the backend: ' + (r.error || ('HTTP ' + r.status)) + '.'); return; }
            reloadServerData();
          });
          return;
        }
        state.invoices = state.invoices.filter(function (i) { return i.client !== delCust; });
        save(); renderAll();
      }
      return;
    }
  });

  /* ---------- Add expense / payroll ---------- */
  $('addExpenseForm').addEventListener('submit', function (e) {
    e.preventDefault();
    var f = e.target;
    var label = field(f, 'label').value.trim();
    var amount = parseFloat(field(f, 'amount').value);
    var date = field(f, 'date').value;
    if (!label) return showError($('addExpenseError'), 'Description is required.');
    if (!(amount > 0)) return showError($('addExpenseError'), 'Amount must be more than 0.');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return showError($('addExpenseError'), 'Please pick a valid date.');
    showError($('addExpenseError'), null);
    var category = field(f, 'category') ? field(f, 'category').value : 'other';
    if (serverMode) {
      C.apiCreateExpense({ business_id: C.getBusinessId(), payee: label, category: category, amount: dollarsToCents(amount), currency: serverCurrency, expense_date: date }).then(function (r) {
        if (!r.ok) return showError($('addExpenseError'), 'Could not add the expense on the backend: ' + (r.error || ('HTTP ' + r.status)) + '.');
        f.reset(); reloadServerData();
      });
      return;
    }
    state.expenses.push({ id: uid('EXP'), label: label, category: category, date: date, amount: amount });
    save(); renderAll(); f.reset();
  });
  $('addPayrollForm').addEventListener('submit', function (e) {
    e.preventDefault();
    var f = e.target;
    var name = field(f, 'name').value.trim(), role = field(f, 'role').value.trim();
    var pay = parseFloat(field(f, 'pay').value);
    if (!name) return showError($('addPayrollError'), 'Staff name is required.');
    if (!role) return showError($('addPayrollError'), 'Role is required.');
    if (!(pay > 0)) return showError($('addPayrollError'), 'Monthly pay must be more than 0.');
    showError($('addPayrollError'), null);
    if (serverMode) {
      C.apiCreatePayroll({ business_id: C.getBusinessId(), employee_name: name, role: role, amount: dollarsToCents(pay), currency: serverCurrency, pay_month: monthKey(today), status: 'pending' }).then(function (r) {
        if (!r.ok) return showError($('addPayrollError'), 'Could not add the payroll entry on the backend: ' + (r.error || ('HTTP ' + r.status)) + '.');
        f.reset(); reloadServerData();
      });
      return;
    }
    state.payroll.push({ id: uid('PAY'), name: name, role: role, pay: pay, payMonth: monthKey(today), status: 'pending' });
    save(); renderAll(); f.reset();
  });

  /* ---------- CSV import ---------- */
  $('csvInput').addEventListener('change', function (e) {
    var file = e.target.files && e.target.files[0];
    if (!file) return;
    var reader = new FileReader();
    reader.onload = function () {
      var lines = String(reader.result).split(/\r?\n/).filter(function (l) { return l.trim(); });
      var added = 0, skipped = 0;
      var rows = [];
      lines.forEach(function (line) {
        var cols = line.split(',').map(function (c) { return c.trim().replace(/^"|"$/g, ''); });
        if (cols.length < 3) { skipped++; return; }
        var id, client, amount, due;
        if (cols.length >= 4 && /^\d{4}-\d{2}-\d{2}$/.test(cols[3])) {
          id = cols[0]; client = cols[1]; amount = parseFloat(cols[2]); due = cols[3];
        } else {
          client = cols[0]; amount = parseFloat(cols[1]); due = cols[2]; id = null;
        }
        if (!client || !(amount > 0) || !/^\d{4}-\d{2}-\d{2}$/.test(due || '')) { skipped++; return; }
        if (/invoice/i.test(id || '') && /customer/i.test(client)) { skipped++; return; } /* header row */
        rows.push({ id: id, client: client, amount: round2(amount), due: due });
      });
      if (serverMode) {
        /* Server import: one customer lookup + one POST per row, in
           order. A row the backend refuses (e.g. duplicate number)
           is counted as skipped, with the reason kept. */
        var failed = [];
        var chain = Promise.resolve();
        rows.forEach(function (row) {
          chain = chain.then(function () {
            return ensureServerCustomer(row.client, '').then(function (custRes) {
              if (!custRes.ok) { skipped++; failed.push(row.client + ': ' + (custRes.error || 'customer lookup failed')); return; }
              var number = row.id || ('INV-' + state.nextInvoice);
              return C.apiCreateInvoice({
                business_id: C.getBusinessId(), customer_id: custRes.id,
                invoice_number: number, amount: dollarsToCents(row.amount),
                currency: serverCurrency, issue_date: iso(today), due_date: row.due, status: 'open'
              }).then(function (r) {
                if (!r.ok) { skipped++; failed.push(number + ': ' + (r.error || ('HTTP ' + r.status))); return; }
                added++;
              });
            });
          });
        });
        chain.then(function () {
          $('csvStatus').textContent = added + ' invoice' + (added === 1 ? '' : 's') + ' imported to the backend' + (skipped ? ' (' + skipped + ' row' + (skipped === 1 ? '' : 's') + ' skipped)' : '') + (failed.length ? ' — ' + failed.slice(0, 3).join('; ') : '') + '.';
          reloadServerData();
        });
        return;
      }
      rows.forEach(function (row) {
        state.invoices.unshift(normalizeInvoice({
          id: row.id || ('INV-' + state.nextInvoice++), client: row.client, clientEmail: '', customerAddress: '',
          amount: row.amount, due: row.due, issueDate: iso(today),
          status: 'unpaid', reminder: 'not sent', reminderLog: [],
          paidDate: null, paidAmount: 0, payments: [],
          recurring: null, recurringNext: null, ladder: defaultLadder(),
          items: null, discountType: 'amount', discountValue: 0,
          taxRate: 0, notes: '', paymentLink: ''
        }));
        added++;
      });
      save(); renderAll();
      $('csvStatus').textContent = added + ' invoice' + (added === 1 ? '' : 's') + ' imported' + (skipped ? ' (' + skipped + ' row' + (skipped === 1 ? '' : 's') + ' skipped)' : '') + '.';
    };
    reader.readAsText(file);
    e.target.value = '';
  });

  /* ---------- Settings ---------- */
  $('apiBaseInput').value = C.getApiBase();
  $('apiBaseForm').addEventListener('submit', function (e) {
    e.preventDefault();
    var url = $('apiBaseInput').value.trim().replace(/\/+$/, '');
    if (url && !/^https?:\/\//i.test(url)) return showError($('apiBaseError'), 'Please enter a full URL starting with https:// (or http:// for a local test).');
    showError($('apiBaseError'), null);
    C.setApiBase(url);
    refreshBackendStatus();
  });
  $('clearApiBaseBtn').addEventListener('click', function () {
    $('apiBaseInput').value = '';
    C.setApiBase('');
    showError($('apiBaseError'), null);
    refreshBackendStatus();
  });
  $('apiKeyInput').value = C.getApiKey();
  $('businessIdInput').value = C.getBusinessId();
  $('apiCredsForm').addEventListener('submit', function (e) {
    e.preventDefault();
    showError($('apiCredsError'), null); showFormOk($('apiCredsOk'), null);
    var key = $('apiKeyInput').value.trim();
    var biz = $('businessIdInput').value.trim();
    if (biz && !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(biz)) {
      return showError($('apiCredsError'), 'Business ID should be a UUID, e.g. 123e4567-e89b-12d3-a456-426614174000.');
    }
    C.setApiKey(key);
    C.setBusinessId(biz);
    showFormOk($('apiCredsOk'), 'Saved in this browser. Checking the backend…');
    serverFinance = null;
    refreshBackendStatus();
  });
  $('clearApiCredsBtn').addEventListener('click', function () {
    $('apiKeyInput').value = '';
    $('businessIdInput').value = '';
    C.setApiKey('');
    C.setBusinessId('');
    showError($('apiCredsError'), null); showFormOk($('apiCredsOk'), null);
    serverFinance = null;
    refreshBackendStatus();
  });
  /* Approval toggle + reminder-sequence run (real backend call). */
  $('approvalToggle').checked = approvalRequired();
  $('approvalToggle').addEventListener('change', function (e) {
    state.settings = state.settings || {};
    state.settings.approvalRequired = e.target.checked;
    save(); renderDraft();
    if (serverMode) {
      /* The approval flag lives on the backend too (reminder
         settings) — keep it in sync so the worker agrees. */
      C.apiPutReminderSettings({ approval_required: e.target.checked }).then(function (r) {
        if (r.ok && r.data) serverReminderSettings = r.data;
        else $('runLadderStatus').textContent = 'Approval was saved in this browser, but the backend did not accept it: ' + (r.error || ('HTTP ' + r.status)) + '.';
      });
    }
  });
  $('runLadderBtn').addEventListener('click', function () {
    var status = $('runLadderStatus');
    if (!C.getApiBase()) { status.textContent = 'No backend is configured — nothing was run.'; return; }
    if (!C.backendReady()) { status.textContent = 'The backend needs an API key and a business ID in Settings before a reminder pass can run.'; return; }
    status.textContent = 'Running one reminder pass…';
    fetch(C.getApiBase() + '/ladder/run', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-API-Key': C.getApiKey() },
      body: JSON.stringify({ business_id: C.getBusinessId() })
    }).then(function (res) {
      if (res.status === 503) { status.textContent = 'The backend worker is not available yet (HTTP 503). Nothing was run.'; return null; }
      if (res.status === 401) { status.textContent = 'The backend rejected the API key (HTTP 401). Check the key in Settings.'; return null; }
      if (!res.ok) { status.textContent = 'The backend answered with HTTP ' + res.status + '. Nothing was run.'; return null; }
      return res.json();
    }).then(function (j) {
      if (!j) return;
      status.textContent = 'Reminder pass finished.';
    }).catch(function () {
      status.textContent = 'Could not reach the backend.';
    });
  });
  /* ---------- Reminder settings panel (7 steps, backend) ----------
     Server mode: the 7 ladder steps with email/WhatsApp channels are
     read from GET /businesses/{id}/reminder-settings and saved with
     PUT. Local mode: the steps are per-invoice (invoice view), so
     this panel only explains that. */
  function renderReminderSettingsPanel() {
    var box = $('reminderStepsBox');
    if (!box) return;
    if (!serverMode) {
      box.innerHTML = '<p class="muted small">Reminder steps live on the backend. Connect a backend (base URL + API key + business ID) to manage all 7 steps here: 3 days before due, due today, and 1, 3, 7, 14, and 30 days overdue. Until then, each invoice has its own per-invoice sequence in the invoice view.</p>';
      show($('saveReminderSettingsBtn'), false);
      $('reminderSettingsStatus').textContent = '';
      return;
    }
    var settings = serverReminderSettings || { enabled_steps: C.LADDER_STEP_KEYS.slice(), channels: {}, approval_required: true };
    var enabled = settings.enabled_steps || [];
    var channels = settings.channels || {};
    /* WhatsApp is NOT set up on the backend (the engine ships with
       WhatsApp disabled and no setup path in this beta), so a stored
       'whatsapp' channel entry is not real, working state — the
       engine's own default lists whatsapp for every step even though
       nothing can ever send on it. Render every WhatsApp toggle off
       and disabled, and never save whatsapp back, so the panel shows
       what will actually happen instead of 7 checked toggles that
       can never send. */
    box.innerHTML = LADDER_STEPS.map(function (s) {
      var on = enabled.indexOf(s.key) !== -1;
      var chans = channels[s.key] || [];
      return '<div class="check-row"><input type="checkbox" data-rem-step="' + s.key + '" ' + (on ? 'checked' : '') + '/>' +
        '<label><strong>' + C.ladderLabel(s.key) + '</strong></label>' +
        '<label class="toggle-note" style="margin-left:12px"><input type="checkbox" data-rem-email="' + s.key + '" ' + (chans.indexOf('email') !== -1 ? 'checked' : '') + ' ' + (on ? '' : 'disabled') + '/> Email</label>' +
        '<label class="toggle-note" style="margin-left:8px"><input type="checkbox" data-rem-wa="' + s.key + '" disabled/> WhatsApp: not set up yet</label></div>';
    }).join('') +
    '<p class="muted small">WhatsApp is not set up yet, so all WhatsApp steps stay off. They cannot be turned on from here until WhatsApp is set up on the backend.</p>';
    show($('saveReminderSettingsBtn'), true);
    $('reminderSettingsStatus').textContent = '';
  }
  $('saveReminderSettingsBtn').addEventListener('click', function () {
    if (!serverMode) return;
    var enabled = [], channels = {};
    LADDER_STEPS.forEach(function (s) {
      var stepCb = document.querySelector('[data-rem-step="' + s.key + '"]');
      if (stepCb && stepCb.checked) {
        enabled.push(s.key);
        var chans = [];
        var eCb = document.querySelector('[data-rem-email="' + s.key + '"]');
        if (eCb && eCb.checked) chans.push('email');
        /* WhatsApp is never saved: the toggle is off and disabled
           (WhatsApp is not set up), so a save drops any stored
           'whatsapp' entry and the next load renders it off too. */
        channels[s.key] = chans;
      } else {
        channels[s.key] = [];
      }
    });
    $('reminderSettingsStatus').textContent = 'Saving…';
    C.apiPutReminderSettings({ enabled_steps: enabled, channels: channels, approval_required: approvalRequired() }).then(function (r) {
      if (!r.ok) { $('reminderSettingsStatus').textContent = 'Could not save: ' + (r.error || ('HTTP ' + r.status)) + '.'; return; }
      serverReminderSettings = r.data;
      renderReminderSettingsPanel();
      $('reminderSettingsStatus').textContent = 'Reminder settings saved on the backend.' + (r.droppedOverdue1 ? ' Note: the backend does not support the 1-day-overdue step yet, so it was left off this save — the engine leg is adding it.' : '');
    });
  });

  /* ---------- Recurring rules panel (backend) ---------- */
  function renderRecurringPanel() {
    var list = $('recurringList');
    if (!list) return;
    if (!serverMode) {
      list.innerHTML = '<p class="muted small">Recurring rules live on the backend. Connect a backend to see and manage them. In local mode, repeats are stored on each invoice instead.</p>';
      return;
    }
    if (!serverRecurring.length) {
      list.innerHTML = '<p class="muted small">No recurring rules on the backend yet. Create an invoice with Repeat set and a rule is created here automatically.</p>';
      return;
    }
    list.innerHTML = serverRecurring.map(function (rule) {
      var cust = customerById(rule.customer_id);
      return '<div class="ledger-row"><div class="ledger-row-top"><span class="ledger-customer">' + esc(cust ? cust.name : 'Unknown customer') + '</span>' +
        '<span class="ledger-amount money">' + moneyExact(centsToDollars(rule.amount)) + ' · ' + esc(rule.frequency) + '</span></div>' +
        '<div class="ledger-meta">Next run ' + fmtDate(rule.next_run_date) + ' · due ' + rule.due_days + ' days after issue · ' + (rule.active ? 'active' : 'paused') + '</div>' +
        '<div class="ledger-actions"><button class="btn btn-danger btn-sm" data-del-rule="' + esc(rule.id) + '" type="button">Delete rule</button></div></div>';
    }).join('');
  }
  document.addEventListener('click', function (e) {
    var t = e.target;
    if (!t.getAttribute) return;
    var ruleId = t.getAttribute('data-del-rule');
    if (ruleId) {
      if (!confirm('Delete this recurring rule? Invoices it already generated are kept.')) return;
      C.apiDeleteRecurring(ruleId).then(function (r) {
        if (!r.ok) { alert('Could not delete the rule on the backend: ' + (r.error || ('HTTP ' + r.status)) + '.'); return; }
        reloadServerData();
      });
    }
  });

  function renderGoogleClientStatus() {
    var id = C.getGoogleClientId();
    $('googleClientInput').value = id;
    $('googleClientStatus').textContent = id
      ? 'Google sign-in is configured (Client ID starts with ' + id.slice(0, 12) + '…). Gmail and “Continue with Google” both use it.'
      : 'Google sign-in is not configured yet — no Client ID saved.';
  }
  $('googleClientForm').addEventListener('submit', function (e) {
    e.preventDefault();
    var id = $('googleClientInput').value.trim();
    showError($('googleClientError'), null); showFormOk($('googleClientOk'), null);
    if (id && !C.validGoogleClientId(id)) {
      return showError($('googleClientError'), 'That does not look like a Google OAuth Client ID. It should end with .apps.googleusercontent.com.');
    }
    C.setGoogleClientId(id);
    renderGoogleClientStatus();
    renderGmailSetup();
    showFormOk($('googleClientOk'), id ? 'Client ID saved. Google sign-in is now enabled on the home page.' : 'Client ID cleared. Google sign-in is now off.');
  });
  renderGoogleClientStatus();
  $('resetBtn').addEventListener('click', function () {
    if (serverMode) {
      if (!confirm('A backend is connected, so the data on screen comes from the server. Resetting here only reloads the server data into this browser — it does not delete anything on the backend. Reload server data now?')) return;
      reloadServerData();
      return;
    }
    if (!confirm('Reset Beta Testing data for this account? Your own invoices, expenses, and payroll will be replaced with the sample data. This cannot be undone.')) return;
    state = seed();
    save(); today = startOfDay(new Date());
    resetGenForm();
    renderAll();
  });
  $('logoutBtn').addEventListener('click', function () {
    C.setSessionEmail(null);
    try { sessionStorage.setItem('chaseflow_signed_out_v1', '1'); } catch (e) { /* ignore */ }
    window.location.href = 'signout.html';
  });
  $('bizName').textContent = state.business;
  $('bizNameLine').textContent = state.business;
  $('settingsBiz').textContent = state.business;
  $('settingsEmail').textContent = account.email;

  /* ================================================================
     GMAIL — real Gmail API via Google Identity Services + gapi.
     The user pastes their own OAuth Client ID (stored in this browser
     only). Nothing is faked: no inbox, send, or draft appears unless
     the Gmail API actually returned it.
     ================================================================ */
  var GMAIL_SCOPE = 'https://www.googleapis.com/auth/gmail.modify';
  var gmailConnected = false;
  var gmailClient = null; /* gapi client */
  var tokenClient = null;
  var inboxCache = {}; /* message id -> full message */

  function getGmailClientId() {
    /* Shared with Google sign-in — one Client ID for both (common.js). */
    return C.getGoogleClientId();
  }
  function setGmailClientId(id) {
    C.setGoogleClientId(id);
  }
  function b64url(str) {
    return btoa(unescape(encodeURIComponent(str))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }
  function b64urlDecode(s) {
    try {
      var t = s.replace(/-/g, '+').replace(/_/g, '/');
      while (t.length % 4) t += '=';
      return decodeURIComponent(escape(atob(t)));
    } catch (e) { return ''; }
  }
  function buildRaw(to, subject, body, extraHeaders) {
    var lines = ['To: ' + to, 'Subject: ' + subject, 'Content-Type: text/plain; charset="UTF-8"'];
    if (extraHeaders) lines = lines.concat(extraHeaders);
    return b64url(lines.join('\r\n') + '\r\n\r\n' + body);
  }
  function header(msg, name) {
    var hs = (msg.payload && msg.payload.headers) || [];
    for (var i = 0; i < hs.length; i++) {
      if (hs[i].name.toLowerCase() === name.toLowerCase()) return hs[i].value;
    }
    return '';
  }
  function messageBody(msg) {
    function findText(part) {
      if (!part) return '';
      if (part.mimeType === 'text/plain' && part.body && part.body.data) return b64urlDecode(part.body.data);
      if (part.parts) {
        for (var i = 0; i < part.parts.length; i++) {
          var t = findText(part.parts[i]);
          if (t) return t;
        }
      }
      return '';
    }
    var text = findText(msg.payload);
    if (text) return text;
    if (msg.snippet) return msg.snippet;
    return '(No readable text in this message.)';
  }
  function gmailApiReady() {
    return !!(gmailConnected && gmailClient && gmailClient.gmail);
  }
  function ensureGapi() {
    return new Promise(function (resolve, reject) {
      var tries = 0;
      (function wait() {
        if (window.gapi && gapi.load) {
          gapi.load('client', function () {
            gapi.client.init({ discoveryDocs: ['https://www.googleapis.com/discovery/v1/apis/gmail/v1/rest'] })
              .then(function () { gmailClient = gapi.client; resolve(); })
              .catch(reject);
          });
        } else if (++tries < 50) { setTimeout(wait, 200); }
        else { reject(new Error('Google API library did not load. Check your connection and reload the page.')); }
      })();
    });
  }
  function sendGmailMessage(opts) {
    if (!gmailApiReady()) return Promise.reject(new Error('Gmail is not connected.'));
    var raw = buildRaw(opts.to, opts.subject, opts.body, opts.extraHeaders);
    var req = { userId: 'me', resource: { raw: raw } };
    if (opts.threadId) req.resource.threadId = opts.threadId;
    return gmailClient.gmail.users.messages.send(req).then(function (res) { return res.result; });
  }

  /* ---------- Gmail setup UI ---------- */
  function renderGmailSetup() {
    var id = getGmailClientId();
    show($('gmailNotConfigured'), !id);
    show($('gmailConfigured'), !!id);
    if (id) {
      $('clientIdPreview').textContent = '(starts with ' + id.slice(0, 12) + '…)';
      $('clientIdInput').value = id;
    }
    show($('gmailApp'), gmailConnected);
  }
  $('clientIdForm').addEventListener('submit', function (e) {
    e.preventDefault();
    var id = $('clientIdInput').value.trim();
    if (!id) return showError($('clientIdError'), 'Paste your Google OAuth Client ID first — see the steps above.');
    if (!/\.apps\.googleusercontent\.com$/.test(id)) return showError($('clientIdError'), 'That does not look like a Google OAuth Client ID. It should end with .apps.googleusercontent.com.');
    showError($('clientIdError'), null);
    setGmailClientId(id);
    renderGmailSetup();
    renderGoogleClientStatus();
    $('gmailStatus').textContent = 'Client ID saved. Press “Connect Gmail” and sign in with Google.';
  });
  $('changeClientIdBtn').addEventListener('click', function () {
    setGmailClientId('');
    gmailConnected = false;
    renderGmailSetup();
    renderGoogleClientStatus();
    renderDraft();
    refreshVerifyPanel();
  });
  $('disconnectGmailBtn').addEventListener('click', function () {
    try {
      if (window.google && google.accounts && google.accounts.oauth2 && tokenClient) {
        var tok = gapi.client.getToken();
        if (tok && tok.access_token) google.accounts.oauth2.revoke(tok.access_token, function () {});
      }
    } catch (e) { /* ignore */ }
    gmailConnected = false;
    try { gapi.client.setToken(null); } catch (e) { /* ignore */ }
    $('gmailStatus').textContent = 'Gmail is not connected yet.';
    renderGmailSetup();
    renderDraft();
    refreshVerifyPanel();
  });
  $('connectGmailBtn').addEventListener('click', function () {
    var id = getGmailClientId();
    if (!id) { showError($('gmailError'), 'Save a Client ID first.'); return; }
    showError($('gmailError'), null);
    $('gmailStatus').textContent = 'Connecting to Google…';
    ensureGapi().then(function () {
      if (!window.google || !google.accounts || !google.accounts.oauth2) {
        throw new Error('Google sign-in library did not load. Check your connection and reload the page.');
      }
      tokenClient = google.accounts.oauth2.initTokenClient({
        client_id: id,
        scope: GMAIL_SCOPE,
        callback: function (resp) {
          if (resp.error) {
            $('gmailStatus').textContent = 'Gmail is not connected yet.';
            return showError($('gmailError'), 'Google sign-in failed: ' + resp.error + '. Please try again.');
          }
          gapi.client.setToken({ access_token: resp.access_token });
          gmailConnected = true;
          $('gmailStatus').textContent = 'Gmail connected.';
          renderGmailSetup();
          renderDraft();
          refreshVerifyPanel();
          flushQueuedFeedback();
          loadInbox();
        }
      });
      tokenClient.requestAccessToken({ prompt: 'consent' });
    }).catch(function (err) {
      $('gmailStatus').textContent = 'Gmail is not connected yet.';
      showError($('gmailError'), err && err.message ? err.message : 'Could not connect to Gmail.');
    });
  });

  /* ---------- Inbox ---------- */
  $('refreshInboxBtn').addEventListener('click', loadInbox);
  function loadInbox() {
    if (!gmailApiReady()) { $('inboxStatus').textContent = 'Connect Gmail first.'; return; }
    $('inboxStatus').textContent = 'Loading inbox…';
    show($('inboxEmpty'), false);
    gmailClient.gmail.users.messages.list({ userId: 'me', maxResults: 20 }).then(function (res) {
      var list = (res.result && res.result.messages) || [];
      if (!list.length) {
        $('inboxList').innerHTML = '';
        show($('inboxEmpty'), true);
        $('inboxEmpty').textContent = 'Your inbox returned no messages.';
        $('inboxStatus').textContent = '';
        return;
      }
      var jobs = list.map(function (m) {
        return gmailClient.gmail.users.messages.get({ userId: 'me', id: m.id, format: 'full' })
          .then(function (r) { inboxCache[m.id] = r.result; return r.result; })
          .catch(function () { return null; });
      });
      return Promise.all(jobs).then(function (msgs) {
        msgs = msgs.filter(Boolean);
        $('inboxStatus').textContent = msgs.length + ' message' + (msgs.length === 1 ? '' : 's') + ' loaded from Gmail.';
        show($('inboxEmpty'), msgs.length === 0);
        $('inboxList').innerHTML = msgs.map(function (m) {
          return '<div class="inbox-item" data-msg="' + esc(m.id) + '">' +
            '<div class="inbox-head"><strong>' + esc(header(m, 'Subject') || '(no subject)') + '</strong>' +
            '<span class="muted small">' + esc(header(m, 'Date') || '') + '</span></div>' +
            '<div class="muted">From: ' + esc(header(m, 'From') || '') + '</div>' +
            '<div class="muted">' + esc(m.snippet || '') + '</div>' +
            '<div class="inbox-body" hidden></div>' +
            '<div class="row"><button class="btn btn-ghost btn-sm" data-open-msg="' + esc(m.id) + '" type="button">Read &amp; reply</button></div>' +
            '<div class="reply-box" hidden>' +
            '<label>Reply<textarea class="reply-text" rows="4" placeholder="Write your reply…"></textarea></label>' +
            '<p class="form-error reply-error" role="alert" hidden></p>' +
            '<div class="row"><button class="btn btn-primary btn-sm" data-send-reply="' + esc(m.id) + '" type="button">Send reply</button></div>' +
            '</div></div>';
        }).join('');
      });
    }).catch(function (err) {
      $('inboxStatus').textContent = '';
      showError($('gmailError'), 'Could not load the inbox: ' + (err && err.result && err.result.error ? err.result.error.message : (err && err.message ? err.message : 'unknown error')));
    });
  }
  document.addEventListener('click', function (e) {
    var t = e.target;
    if (!t.getAttribute) return;
    var openId = t.getAttribute('data-open-msg');
    var replyId = t.getAttribute('data-send-reply');
    if (openId) {
      var item = document.querySelector('.inbox-item[data-msg="' + openId + '"]');
      var msg = inboxCache[openId];
      if (!item || !msg) return;
      var body = item.querySelector('.inbox-body');
      body.textContent = messageBody(msg);
      body.hidden = !body.hidden;
      item.querySelector('.reply-box').hidden = body.hidden;
      t.textContent = body.hidden ? 'Read & reply' : 'Hide';
      return;
    }
    if (replyId) {
      var msg2 = inboxCache[replyId];
      if (!msg2) return;
      var item2 = document.querySelector('.inbox-item[data-msg="' + replyId + '"]');
      var text = item2.querySelector('.reply-text').value.trim();
      var errEl = item2.querySelector('.reply-error');
      if (!text) { errEl.textContent = 'Write your reply first.'; errEl.hidden = false; return; }
      errEl.hidden = true;
      var from = header(msg2, 'From');
      var emailMatch = from.match(/<([^>]+)>/);
      var to = emailMatch ? emailMatch[1] : from;
      var subject = header(msg2, 'Subject') || '';
      if (!/^re:/i.test(subject)) subject = 'Re: ' + subject;
      var mid = header(msg2, 'Message-ID');
      var extra = [];
      if (mid) { extra.push('In-Reply-To: ' + mid); extra.push('References: ' + mid); }
      t.disabled = true; t.textContent = 'Sending…';
      sendGmailMessage({ to: to, subject: subject, body: text, extraHeaders: extra, threadId: msg2.threadId })
        .then(function () {
          item2.querySelector('.reply-text').value = '';
          item2.querySelector('.reply-box').hidden = true;
          item2.querySelector('.inbox-body').hidden = true;
          t.disabled = false; t.textContent = 'Send reply';
          $('inboxStatus').textContent = 'Reply sent.';
        })
        .catch(function (err) {
          t.disabled = false; t.textContent = 'Send reply';
          errEl.textContent = 'Could not send the reply: ' + (err && err.message ? err.message : 'unknown error');
          errEl.hidden = false;
        });
    }
  });

  /* ---------- Compose + drafts ---------- */
  $('composeForm').addEventListener('submit', function (e) {
    e.preventDefault();
    var f = e.target;
    var to = field(f, 'to').value.trim(), subject = field(f, 'subject').value.trim(), body = field(f, 'body').value.trim();
    if (!C.validEmail(to)) return showError($('composeError'), 'Please enter a valid recipient email.');
    if (!subject) return showError($('composeError'), 'Subject is required.');
    if (!body) return showError($('composeError'), 'Write the message first.');
    if (!gmailApiReady()) return showError($('composeError'), 'Connect Gmail first.');
    showError($('composeError'), null);
    $('composeStatus').textContent = 'Sending…';
    sendGmailMessage({ to: to, subject: subject, body: body }).then(function () {
      $('composeStatus').textContent = 'Sent.';
      f.reset();
    }).catch(function (err) {
      $('composeStatus').textContent = '';
      showError($('composeError'), 'Could not send: ' + (err && err.message ? err.message : 'unknown error'));
    });
  });
  $('saveDraftBtn').addEventListener('click', function () {
    var f = $('composeForm');
    var to = field(f, 'to').value.trim(), subject = field(f, 'subject').value.trim(), body = field(f, 'body').value.trim();
    if (!C.validEmail(to)) return showError($('composeError'), 'Please enter a valid recipient email before saving a draft.');
    if (!body) return showError($('composeError'), 'Write the message first.');
    if (!gmailApiReady()) return showError($('composeError'), 'Connect Gmail first.');
    showError($('composeError'), null);
    $('composeStatus').textContent = 'Saving draft…';
    var raw = buildRaw(to, subject, body);
    gmailClient.gmail.users.drafts.create({ userId: 'me', resource: { message: { raw: raw } } }).then(function () {
      $('composeStatus').textContent = 'Draft saved in Gmail.';
      loadGmailDrafts();
    }).catch(function (err) {
      $('composeStatus').textContent = '';
      showError($('composeError'), 'Could not save the draft: ' + (err && err.message ? err.message : 'unknown error'));
    });
  });
  $('refreshDraftsBtn').addEventListener('click', loadGmailDrafts);
  function loadGmailDrafts() {
    if (!gmailApiReady()) { $('draftsStatus').textContent = 'Connect Gmail first.'; return; }
    $('draftsStatus').textContent = 'Loading drafts…';
    show($('draftsEmpty'), false);
    gmailClient.gmail.users.drafts.list({ userId: 'me', maxResults: 20 }).then(function (res) {
      var list = (res.result && res.result.drafts) || [];
      if (!list.length) {
        $('gmailDraftsList').innerHTML = '';
        show($('draftsEmpty'), true);
        $('draftsEmpty').textContent = 'No drafts in Gmail.';
        $('draftsStatus').textContent = '';
        return;
      }
      var jobs = list.map(function (d) {
        return gmailClient.gmail.users.drafts.get({ userId: 'me', id: d.id, format: 'full' })
          .then(function (r) { return r.result; })
          .catch(function () { return null; });
      });
      return Promise.all(jobs).then(function (drafts) {
        drafts = drafts.filter(Boolean);
        $('draftsStatus').textContent = drafts.length + ' draft' + (drafts.length === 1 ? '' : 's') + ' loaded from Gmail.';
        show($('draftsEmpty'), drafts.length === 0);
        $('gmailDraftsList').innerHTML = drafts.map(function (d) {
          var m = d.message || {};
          return '<div class="inbox-item">' +
            '<div class="inbox-head"><strong>' + esc(header(m, 'Subject') || '(no subject)') + '</strong></div>' +
            '<div class="muted">To: ' + esc(header(m, 'To') || '') + '</div>' +
            '<div class="muted">' + esc(m.snippet || '') + '</div>' +
            '<div class="row">' +
            '<button class="btn btn-ghost btn-sm" data-load-draft="' + esc(d.id) + '" type="button">Load into composer</button> ' +
            '<button class="btn btn-primary btn-sm" data-send-draft="' + esc(d.id) + '" type="button">Send</button> ' +
            '<button class="btn btn-danger btn-sm" data-del-draft="' + esc(d.id) + '" type="button">Delete</button>' +
            '</div></div>';
        }).join('');
      });
    }).catch(function (err) {
      $('draftsStatus').textContent = '';
      showError($('gmailError'), 'Could not load drafts: ' + (err && err.result && err.result.error ? err.result.error.message : (err && err.message ? err.message : 'unknown error')));
    });
  }
  document.addEventListener('click', function (e) {
    var t = e.target;
    if (!t.getAttribute) return;
    var loadId = t.getAttribute('data-load-draft');
    var sendId = t.getAttribute('data-send-draft');
    var delId = t.getAttribute('data-del-draft');
    if (loadId) {
      if (!gmailApiReady()) return;
      gmailClient.gmail.users.drafts.get({ userId: 'me', id: loadId, format: 'full' }).then(function (res) {
        var m = (res.result && res.result.message) || {};
        var f = $('composeForm');
        field(f, 'to').value = header(m, 'To') || '';
        field(f, 'subject').value = header(m, 'Subject') || '';
        field(f, 'body').value = messageBody(m);
        $('composeForm').scrollIntoView({ behavior: 'smooth', block: 'center' });
      }).catch(function (err) {
        showError($('composeError'), 'Could not load that draft: ' + (err && err.message ? err.message : 'unknown error'));
      });
      return;
    }
    if (sendId) {
      if (!gmailApiReady()) return;
      if (!confirm('Send this draft now?')) return;
      t.disabled = true; t.textContent = 'Sending…';
      gmailClient.gmail.users.drafts.send({ userId: 'me', resource: { id: sendId } }).then(function () {
        $('draftsStatus').textContent = 'Draft sent.';
        loadGmailDrafts();
      }).catch(function (err) {
        t.disabled = false; t.textContent = 'Send';
        showError($('gmailError'), 'Could not send the draft: ' + (err && err.message ? err.message : 'unknown error'));
      });
      return;
    }
    if (delId) {
      if (!gmailApiReady()) return;
      if (!confirm('Delete this draft? This cannot be undone.')) return;
      gmailClient.gmail.users.drafts.delete({ userId: 'me', id: delId }).then(function () {
        loadGmailDrafts();
      }).catch(function (err) {
        showError($('gmailError'), 'Could not send the draft: ' + (err && err.message ? err.message : 'unknown error'));
      });
      return;
    }
  });

  /* ================================================================
     EMAIL VERIFICATION (Settings panel)
     Send path, in order: (1) Gmail, when connected — a 6-digit code
     is generated here, emailed from the user's own Gmail account to
     the signup address, and only its SHA-256 hash is kept in this
     browser; entering the code proves access to that inbox. (2) The
     engine POST /auth/verification/send when a backend is configured.
     When neither path exists the panel says so honestly and the
     account stays unverified. Never marked verified without a code.
     Resend is limited to 3 per hour, per path.
     ================================================================ */
  function readVerifyCode() {
    try { return JSON.parse(localStorage.getItem(VERIFY_CODE_KEY) || 'null'); } catch (e) { return null; }
  }
  function writeVerifyCode(v) {
    try {
      if (v) localStorage.setItem(VERIFY_CODE_KEY, JSON.stringify(v));
      else localStorage.removeItem(VERIFY_CODE_KEY);
    } catch (e) { /* ignore */ }
  }
  function localAttemptsInHour(rec) {
    var hourAgo = Date.now() - 3600000;
    return ((rec && rec.attempts) || []).filter(function (t) { return t > hourAgo; });
  }
  function refreshVerifyPanel() {
    var acct = C.getAccount(account.email) || account;
    if (acct.verified) {
      $('verifyStateText').textContent = 'Email verified for ' + account.email + '.';
      show($('verifyFormBox'), false);
      return;
    }
    $('verifyStateText').textContent = 'Email not verified yet for ' + account.email + '.';
    $('verifyEmailText').textContent = account.email;
    show($('verifyFormBox'), true);
    /* The panel must never claim a code was sent before one was.
       The first line states the send path (or its absence) and that
       nothing has been sent yet; only a successful send changes it. */
    var intro = $('verifyIntroText');
    if (intro) {
      if (gmailConnected) intro.textContent = 'No code has been sent yet. With Gmail connected, press “Send a code” and a 6-digit code will be sent from your own Gmail account to';
      else if (C.getApiBase()) intro.textContent = 'No code has been sent yet. With a backend configured, press “Send a code” and the backend will send a 6-digit code to';
      else intro.textContent = 'No code can be sent yet — no email send path is configured. Connect Gmail or a backend in Settings first, then press “Send a code”. The code would go to';
    }
    $('verifySendNote').textContent = gmailConnected
      ? 'With Gmail connected, “Send a code” sends a 6-digit code from your own Gmail account to this address.'
      : C.getApiBase()
        ? 'With a backend configured, “Send a code” asks the backend to send a 6-digit code.'
        : 'No send path is configured yet — connect Gmail or a backend in Settings before requesting a code.';
    /* If the backend already knows this email as verified, pick that up. */
    C.verificationStatus(account.email).then(function (r) {
      if (r.available && r.verified) {
        var a = C.getAccount(account.email);
        if (a) { a.verified = true; C.upsertAccount(a); }
        refreshVerifyPanel();
      }
    });
  }
  $('resendCodeBtn').addEventListener('click', function () {
    showError($('verifyError'), null); showFormOk($('verifyOk'), null);
    var email = account.email;
    if (gmailConnected) {
      var rec = readVerifyCode() || { email: email, attempts: [] };
      if (rec.email !== email) rec = { email: email, attempts: [] };
      if (localAttemptsInHour(rec).length >= 3) {
        return showError($('verifyError'), 'You have requested 3 codes in the last hour. Please wait before requesting another.');
      }
      var code = C.randomDigits(6);
      var salt = C.randomHex(16);
      $('verifySendNote').textContent = 'Sending the code…';
      C.sha256Hex(salt + ':' + code).then(function (hash) {
        rec.salt = salt; rec.hash = hash;
        rec.attempts = localAttemptsInHour(rec).concat([Date.now()]);
        rec.createdAt = Date.now();
        writeVerifyCode(rec);
        return sendGmailMessage({
          to: email,
          subject: 'Your ChaseFlow verification code',
          body: 'Your ChaseFlow verification code is: ' + code + '\n\nEnter this 6-digit code in ChaseFlow Settings to verify your email. It expires in 1 hour. If you did not request this, ignore this email.'
        });
      }).then(function () {
        $('verifySendNote').textContent = 'Code sent from your Gmail to ' + email + '. It expires in 1 hour.';
        if ($('verifyIntroText')) $('verifyIntroText').textContent = 'A 6-digit code was sent from your Gmail to';
        showFormOk($('verifyOk'), 'A 6-digit code was sent to ' + email + '.');
      }).catch(function (err) {
        $('verifySendNote').textContent = 'The code could not be sent. No code was sent — try again.';
        showError($('verifyError'), 'Could not send the code via Gmail: ' + (err && err.message ? err.message : 'unknown error'));
      });
      return;
    }
    /* Backend path. */
    if (!C.verificationCanResend(email)) {
      return showError($('verifyError'), 'You have requested 3 codes in the last hour. Please wait before requesting another.');
    }
    $('verifySendNote').textContent = 'Sending the code…';
    C.verificationSend(email).then(function (r) {
      if (r.available && r.sent) {
        $('verifySendNote').textContent = 'Code sent' + (r.channel ? ' via ' + r.channel : '') + '. It expires as the backend defines it.';
        if ($('verifyIntroText')) $('verifyIntroText').textContent = 'A 6-digit code was sent by the backend to';
        showFormOk($('verifyOk'), 'A 6-digit code was sent to ' + email + '.');
      } else {
        $('verifySendNote').textContent = 'The code could not be sent. No code was sent — try again.';
        showError($('verifyError'), r.detail || 'The verification code could not be sent yet. Your account stays unverified.');
      }
    }).catch(function () {
      $('verifySendNote').textContent = 'The code could not be sent. No code was sent — try again.';
      showError($('verifyError'), 'Could not reach the backend to send the code. Your account stays unverified.');
    });
  });
  $('verifyForm').addEventListener('submit', function (e) {
    e.preventDefault();
    var code = $('verifyCodeInput').value.trim();
    if (!/^\d{6}$/.test(code)) return showError($('verifyError'), 'Enter the 6-digit code from the email.');
    showError($('verifyError'), null);
    var btn = e.target.querySelector('button[type="submit"]');
    btn.disabled = true; btn.textContent = 'Verifying…';
    function done(ok, detail) {
      btn.disabled = false; btn.textContent = 'Verify email';
      if (ok) {
        var a = C.getAccount(account.email);
        if (a) { a.verified = true; C.upsertAccount(a); }
        writeVerifyCode(null);
        showFormOk($('verifyOk'), 'Email verified.');
        refreshVerifyPanel();
      } else {
        showError($('verifyError'), detail || 'That code did not match. Check the email and try again.');
      }
    }
    var rec = readVerifyCode();
    if (rec && rec.email === account.email && rec.hash) {
      if (Date.now() - (rec.createdAt || 0) > 3600000) {
        return done(false, 'That code has expired (1 hour). Request a new one.');
      }
      C.sha256Hex(rec.salt + ':' + code).then(function (hash) {
        done(hash === rec.hash);
      }).catch(function () { done(false, 'This browser cannot verify the code (secure hashing is unavailable).'); });
      return;
    }
    C.verificationVerify(account.email, code).then(function (r) {
      if (r.available) done(r.verified);
      else done(false, r.detail || 'Verification is not available yet — the backend verification endpoint is not ready. Your account stays unverified.');
    });
  });

  /* ================================================================
     IN-APP FEEDBACK (no chat-app links anywhere in the product)
     Saved in this browser; when Gmail is connected it is also
     emailed to the ChaseFlow team. Queued entries are sent the next
     time Gmail connects.
     ================================================================ */
  function openFeedback() {
    showError($('feedbackError'), null); showFormOk($('feedbackOk'), null);
    show($('feedbackModal'), true);
    var first = $('feedbackForm').querySelector('input');
    if (first) first.focus();
  }
  function closeFeedback() { show($('feedbackModal'), false); }
  $('feedbackBtn').addEventListener('click', openFeedback);
  $('footerFeedbackBtn').addEventListener('click', openFeedback);
  $('feedbackCancelBtn').addEventListener('click', closeFeedback);
  $('feedbackModal').addEventListener('click', function (e) { if (e.target === $('feedbackModal')) closeFeedback(); });
  function sendFeedbackByGmail(entry) {
    return sendGmailMessage({
      to: C.FEEDBACK_TO,
      subject: 'ChaseFlow feedback from ' + entry.name,
      body: 'From: ' + entry.name + ' (' + (entry.email || account.email) + ')\n\n' + entry.message
    }).then(function () { C.markFeedbackSent(entry.id, true); });
  }
  function flushQueuedFeedback() {
    if (!gmailConnected) return;
    C.getFeedback().filter(function (f) { return !f.sent; }).forEach(function (entry) {
      sendFeedbackByGmail(entry).catch(function () { /* stays queued */ });
    });
  }
  $('feedbackForm').addEventListener('submit', function (e) {
    e.preventDefault();
    var f = e.target;
    var name = field(f, 'name').value.trim();
    var message = field(f, 'message').value.trim();
    if (!name) return showError($('feedbackError'), 'Please enter your name.');
    if (!message) return showError($('feedbackError'), 'Please write your feedback first.');
    showError($('feedbackError'), null);
    var entry = C.addFeedback({
      id: 'FB-' + Date.now().toString(36),
      name: name, message: message, email: account.email,
      createdAt: new Date().toISOString(), sent: false
    });
    if (gmailConnected) {
      sendFeedbackByGmail(entry).then(function () {
        showFormOk($('feedbackOk'), 'Feedback sent to the ChaseFlow team. Thank you.');
        f.reset();
      }).catch(function (err) {
        showFormOk($('feedbackOk'), 'Feedback saved in this browser — the email send failed (' + (err && err.message ? err.message : 'unknown error') + '), so it is queued and will be sent when Gmail reconnects.');
        f.reset();
      });
    } else {
      showFormOk($('feedbackOk'), 'Feedback saved. It will be emailed to the ChaseFlow team once Gmail is connected — until then it is stored in this browser.');
      f.reset();
    }
  });

  /* ---------- Init ---------- */
  resetGenForm();
  renderGmailSetup();
  renderReminderSettingsPanel();
  renderRecurringPanel();
  renderAll();
  refreshBackendStatus();
  refreshVerifyPanel();
})();
