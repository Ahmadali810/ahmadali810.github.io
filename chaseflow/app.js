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
  var LADDER_DAYS = [1, 3, 7, 14, 30];

  function $(id) { return document.getElementById(id); }
  function field(f, n) { return f.elements.namedItem(n); }
  function round2(n) { return Math.round((+n || 0) * 100) / 100; }
  function money(n) {
    var v = Math.round(n || 0);
    var sign = v < 0 ? '\u2212$' : '$';
    return sign + Math.abs(v).toLocaleString('en-US');
  }
  function moneyExact(n) {
    var v = round2(n || 0);
    var sign = v < 0 ? '\u2212$' : '$';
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
    return { enabled: true,
      email: { 1: true, 3: true, 7: true, 14: true, 30: true },
      whatsapp: { 1: false, 3: false, 7: false, 14: false, 30: false } };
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
    if (inv.ladder && (!inv.ladder.email || !inv.ladder.whatsapp)) inv.ladder = null;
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
      if (s.connected) {
        modePill.textContent = 'Backend: connected';
        modePill.className = 'pill mode-connected';
        $('modeLine').textContent = 'Backend: connected — finance and AI drafts use the server; invoices, expenses, and payroll stay in this browser (no sync endpoints yet).';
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
      if (s.connected) loadServerFinance();
      else { serverFinance = null; renderFinance(); renderProfit(); renderReport(); }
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

    $('kpiOverdue').textContent = money(overdueTotal);
    $('overdueSub').textContent = 'across ' + overdue.length + (overdue.length === 1 ? ' invoice' : ' invoices') + ' · ' + money(openTotal) + ' open in total';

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
    $('kpiExpectedSub').textContent = expectedCount + (expectedCount === 1 ? ' invoice' : ' invoices') + ' due in the next 7 days';
    $('kpiCollected').textContent = money(collectedThisMonth());
    $('kpiCollectedSub').textContent = 'Payments received in ' + monthLabel(today);
    $('kpiInvoiced').textContent = String(open.length);
    $('kpiInvoicedSub').textContent = money(openTotal) + ' still to collect';

    renderForecast(open, overdueTotal);
    renderLedger();
    renderCustomers();
    renderDraft();
  }

  /* ---------- Cash forecast (7 / 30 days, from open balances) ---------- */
  function renderForecast(open, overdueTotal) {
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
  function ladderStatusShort(inv) {
    if (!inv.ladder || !inv.ladder.enabled || isPaid(inv)) return '';
    var d = daysOverdue(inv);
    var dueSteps = LADDER_DAYS.filter(function (day) { return d >= day && inv.ladder.email[day]; });
    if (!dueSteps.length) return '<span class="tag ladder">Sequence on — next step day ' + (LADDER_DAYS.filter(function (day) { return d < day && inv.ladder.email[day]; })[0] || '—') + '</span>';
    var sent = dueSteps.filter(function (day) {
      return (inv.reminderLog || []).some(function (r) { return r.step === day && r.channel === 'email' && r.status === 'sent'; });
    });
    if (sent.length === dueSteps.length) return '<span class="tag ladder">Sequence: day ' + dueSteps[dueSteps.length - 1] + ' sent</span>';
    return '<span class="tag ladder">Sequence: day ' + dueSteps.filter(function (day) { return sent.indexOf(day) === -1; })[0] + ' due</span>';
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
    var onTime = paidInvs.filter(function (i) { return i.paidDate && i.paidDate <= i.due; }).length;
    var late = paidInvs.length - onTime;
    var lastReminder = null;
    invs.forEach(function (i) {
      (i.reminderLog || []).forEach(function (r) {
        if (r.status === 'sent' && (!lastReminder || r.at > lastReminder)) lastReminder = r.at;
      });
    });
    return { invs: invs, owed: owed, total: total, paidCount: paidInvs.length, onTime: onTime, late: late, lastReminder: lastReminder };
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
      var reliability = st.paidCount === 0 ? 'No payments yet'
        : st.late === 0 ? 'Pays on time (' + st.onTime + '/' + st.paidCount + ')'
        : st.onTime + ' on time · ' + st.late + ' late';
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
      '<span class="amt money">$0.00</span>' +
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
    if (!lad.enabled) return 'Reminder sequence is off for this invoice. Turn it on below to chase it on day 1, 3, 7, 14, and 30 after the due date.';
    var d = daysOverdue(inv);
    if (d < 1) return 'Sequence is on. The first step is due 1 day after the due date (' + fmtDate(inv.due) + ').';
    var dueSteps = LADDER_DAYS.filter(function (day) { return d >= day && lad.email[day]; });
    var sent = dueSteps.filter(function (day) {
      return (inv.reminderLog || []).some(function (r) { return r.step === day && r.channel === 'email' && r.status === 'sent'; });
    });
    if (!dueSteps.length) return 'Sequence is on. No email step is due yet (' + d + (d === 1 ? ' day' : ' days') + ' overdue).';
    if (sent.length === dueSteps.length) return 'All due email steps have been sent (latest: day ' + dueSteps[dueSteps.length - 1] + '). Next step: day ' + (LADDER_DAYS.filter(function (day) { return d < day && lad.email[day]; })[0] || '—') + '.';
    return 'Step day ' + dueSteps.filter(function (day) { return sent.indexOf(day) === -1; })[0] + ' is due and has not been sent yet. Draft it from the ledger to send it.';
  }
  function renderLadderBox(inv) {
    $('ladderStatusText').textContent = ladderStatusText(inv);
    var lad = inv.ladder || defaultLadder();
    if (!inv.ladder) { inv.ladder = lad; }
    var html = '<div class="check-row"><input type="checkbox" id="ladderEnabled" ' + (lad.enabled ? 'checked' : '') + '/>' +
      '<label for="ladderEnabled"><strong>Reminder sequence on for this invoice</strong></label></div>';
    html += '<div style="margin-top:10px">' + LADDER_DAYS.map(function (day) {
      var emailOn = !!lad.email[day];
      return '<div class="check-row"><input type="checkbox" data-ladder-email="' + day + '" ' + (emailOn ? 'checked' : '') + ' ' + (lad.enabled ? '' : 'disabled') + '/>' +
        '<label><strong>Day ' + day + ' — email</strong> <span class="toggle-note">' + (emailOn ? 'On: a reminder is drafted on day ' + day + ' after the due date.' : 'Off: no reminder on day ' + day + '.') + '</span></label>' +
        '<span class="toggle-note" style="margin-left:auto">WhatsApp: not set up yet</span></div>';
    }).join('') + '</div>';
    $('ladderSteps').innerHTML = html;
    $('ladderEnabled').addEventListener('change', function (e) {
      inv.ladder.enabled = e.target.checked;
      save(); renderLadderBox(inv); renderLedger();
    });
    Array.prototype.forEach.call($('ladderSteps').querySelectorAll('[data-ladder-email]'), function (cb) {
      cb.addEventListener('change', function () {
        inv.ladder.email[parseInt(cb.getAttribute('data-ladder-email'), 10)] = cb.checked;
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
    var st = customerStats(name);
    $('customerModalTitle').textContent = name;
    var rows = st.invs.map(function (inv) {
      var status = isPaid(inv) ? 'Paid ' + fmtDate(inv.paidDate) : isPartial(inv) ? 'Partially paid — ' + moneyExact(balance(inv)) + ' owed' : 'Unpaid — ' + moneyExact(balance(inv)) + ' owed';
      return '<tr><td>' + esc(inv.id) + '</td><td>' + fmtDate(inv.issueDate) + '</td><td>' + fmtDate(inv.due) + '</td><td>' + status + '</td><td>' + moneyExact(inv.amount) + '</td></tr>';
    }).join('');
    var payments = [];
    st.invs.forEach(function (inv) {
      (inv.payments || []).forEach(function (p) {
        payments.push({ invoiceId: inv.id, amount: p.amount, date: p.date, note: p.note || '' });
      });
    });
    payments.sort(function (a, b) { return (b.date || '').localeCompare(a.date || ''); });
    var payRows = payments.length ? payments.map(function (p) {
      return '<tr><td>' + esc(p.invoiceId) + '</td><td>' + fmtDate(p.date) + '</td><td>' + esc(p.note) + '</td><td>' + moneyExact(p.amount) + '</td></tr>';
    }).join('') : '<tr><td colspan="4" class="muted">No payments recorded yet.</td></tr>';
    var reliability = st.paidCount === 0 ? 'No payments yet — reliability will show once this customer pays an invoice.'
      : st.late === 0 ? 'Pays on time: ' + st.onTime + ' of ' + st.paidCount + ' paid invoices were paid by the due date.'
      : st.onTime + ' of ' + st.paidCount + ' paid invoices were on time, ' + st.late + ' were late.';
    var lastReminder = st.lastReminder
      ? new Date(st.lastReminder).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })
      : 'No reminder sent yet.';
    $('customerModalBody').innerHTML =
      '<div class="cards">' +
      '<div class="card kpi"><span class="kpi-label">Total owed</span><span class="kpi-value money">' + money(st.owed) + '</span><span class="kpi-sub">Across ' + st.invs.length + (st.invs.length === 1 ? ' invoice' : ' invoices') + '</span></div>' +
      '<div class="card kpi"><span class="kpi-label">Total invoiced</span><span class="kpi-value money">' + money(st.total) + '</span><span class="kpi-sub">' + st.paidCount + ' paid</span></div>' +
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

  function renderAll() { renderDashboard(); renderFinance(); renderProfit(); renderReport(); }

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
    if (key === monthKey(today) && serverFinance && serverFinance.summary) {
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
    var paidInMonth = state.invoices.filter(function (i) { return isPaid(i) && (i.paidDate || '').slice(0, 7) === key; });
    var overdueNow = state.invoices.filter(function (i) { return !isPaid(i) && daysOverdue(i) > 0; }).length;
    $('reportCards').innerHTML =
      '<div class="card kpi"><span class="kpi-label">Money in (' + monthLabel(monthDate) + ')</span><span class="kpi-value money">' + money(income) + '</span><span class="kpi-sub">' + srcNote + '</span></div>' +
      '<div class="card kpi"><span class="kpi-label">Money out</span><span class="kpi-value money">' + money(expenses + pay) + '</span><span class="kpi-sub">Expenses ' + money(expenses) + ' + payroll ' + money(pay) + '</span></div>' +
      '<div class="card kpi"><span class="kpi-label">Profit</span><span class="kpi-value money">' + money(profit) + '</span><span class="kpi-sub">Income − expenses (payroll included)</span></div>' +
      '<div class="card kpi"><span class="kpi-label">Invoices issued</span><span class="kpi-value money">' + issued.length + '</span><span class="kpi-sub">' + paidInMonth.length + ' paid in this month · ' + overdueNow + ' overdue now</span></div>';
    show($('reportEmpty'), issued.length === 0);
    $('reportRows').innerHTML = issued.map(function (inv) {
      var status = isPaid(inv) ? 'Paid' : isPartial(inv) ? 'Partially paid' : 'Unpaid';
      return '<tr><td>' + esc(inv.id) + '</td><td>' + esc(inv.client) + '</td><td>' + fmtDate(inv.issueDate) + '</td><td>' + fmtDate(inv.due) + '</td><td>' + status + '</td><td>' + moneyExact(inv.amount) + '</td><td>' + moneyExact(balance(inv)) + '</td></tr>';
    }).join('');
  }
  $('reportMonth').value = monthKey(today);
  $('refreshReportBtn').addEventListener('click', renderReport);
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
      fields = fieldHtml('client', 'Customer', inv.client, 'text', 'required') +
        fieldHtml('clientEmail', 'Customer email (optional)', inv.clientEmail || '', 'email') +
        fieldHtml('amount', 'Amount (USD)', inv.amount, 'number', 'min="0.01" step="0.01" required') +
        fieldHtml('due', 'Due date', inv.due, 'date', 'required') +
        '<label>Status <select name="status"><option value="unpaid"' + (inv.status !== 'paid' ? ' selected' : '') + '>Unpaid</option>' +
        '<option value="paid"' + (inv.status === 'paid' ? ' selected' : '') + '>Paid</option></select></label>' +
        '<label>Repeat <select name="recurring"><option value=""' + (!inv.recurring ? ' selected' : '') + '>Does not repeat</option>' +
        '<option value="weekly"' + (inv.recurring === 'weekly' ? ' selected' : '') + '>Repeats weekly</option>' +
        '<option value="monthly"' + (inv.recurring === 'monthly' ? ' selected' : '') + '>Repeats monthly</option></select></label>';
    } else if (type === 'expense') {
      var ex = state.expenses.find(function (e) { return e.id === key; });
      if (!ex) return;
      title = 'Edit expense';
      fields = fieldHtml('label', 'Description', ex.label, 'text', 'required') +
        fieldHtml('amount', 'Amount (USD)', ex.amount, 'number', 'min="1" step="0.01" required') +
        fieldHtml('date', 'Date', ex.date, 'date', 'required');
    } else if (type === 'payroll') {
      var pr = state.payroll.find(function (p) { return p.id === key; });
      if (!pr) return;
      title = 'Edit payroll entry';
      fields = fieldHtml('name', 'Staff name', pr.name, 'text', 'required') +
        fieldHtml('role', 'Role', pr.role, 'text', 'required') +
        fieldHtml('pay', 'Monthly pay (USD)', pr.pay, 'number', 'min="1" step="0.01" required');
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
      var client = field(f, 'client').value.trim();
      var amount = round2(parseFloat(field(f, 'amount').value));
      var due = field(f, 'due').value;
      var email = field(f, 'clientEmail').value.trim();
      var recurring = field(f, 'recurring').value || null;
      if (!client) return bad('Customer name is required.');
      if (!(amount > 0)) return bad('Amount must be more than 0.');
      if (amount < (inv.paidAmount || 0)) return bad('Amount cannot be less than what is already paid (' + moneyExact(inv.paidAmount || 0) + ').');
      if (!/^\d{4}-\d{2}-\d{2}$/.test(due)) return bad('Please pick a valid due date.');
      if (email && !C.validEmail(email)) return bad('Please enter a valid customer email, or leave it empty.');
      inv.client = client; inv.clientEmail = email; inv.amount = amount; inv.due = due;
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
      if (!label) return bad('Description is required.');
      if (!(amt > 0)) return bad('Amount must be more than 0.');
      if (!/^\d{4}-\d{2}-\d{2}$/.test(field(f, 'date').value)) return bad('Please pick a valid date.');
      ex.label = label; ex.amount = amt; ex.date = field(f, 'date').value;
    } else if (ctx.type === 'payroll') {
      var pr = state.payroll.find(function (p) { return p.id === ctx.key; });
      var name = field(f, 'name').value.trim(), role = field(f, 'role').value.trim();
      var pay = parseFloat(field(f, 'pay').value);
      if (!name) return bad('Staff name is required.');
      if (!role) return bad('Role is required.');
      if (!(pay > 0)) return bad('Monthly pay must be more than 0.');
      pr.name = name; pr.role = role; pr.pay = pay;
    } else if (ctx.type === 'customer') {
      var newName = field(f, 'name').value.trim();
      if (!newName) return bad('Customer name is required.');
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
        ri.status = 'unpaid'; ri.paidDate = null; ri.reminder = 'not sent';
        save(); renderAll();
      }
      return;
    }
    if (editInv) { openEdit('invoice', editInv); return; }
    if (delInv) {
      var di = state.invoices.find(function (i) { return i.id === delInv; });
      if (di && confirm('Delete invoice ' + di.id + ' (' + di.client + ', ' + moneyExact(di.amount) + ')? This cannot be undone.')) {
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
        state.expenses = state.expenses.filter(function (x) { return x.id !== delExp; });
        save(); renderAll();
      }
      return;
    }
    if (editPay) { openEdit('payroll', editPay); return; }
    if (delPay) {
      var dp = state.payroll.find(function (p) { return p.id === delPay; });
      if (dp && confirm('Delete payroll entry for ' + dp.name + ' (' + money(dp.pay) + '/month)? This cannot be undone.')) {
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
    state.expenses.push({ id: uid('EXP'), label: label, date: date, amount: amount });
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
    state.payroll.push({ id: uid('PAY'), name: name, role: role, pay: pay });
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
      lines.forEach(function (line) {
        var cols = line.split(',').map(function (c) { return c.trim().replace(/^"|"$/g, ''); });
        if (cols.length < 3) { skipped++; return; }
        var id, client, amount, due;
        if (cols.length >= 4 && /^\d{4}-\d{2}-\d{2}$/.test(cols[3])) {
          id = cols[0]; client = cols[1]; amount = parseFloat(cols[2]); due = cols[3];
        } else {
          client = cols[0]; amount = parseFloat(cols[1]); due = cols[2]; id = 'INV-' + state.nextInvoice++;
        }
        if (!client || !(amount > 0) || !/^\d{4}-\d{2}-\d{2}$/.test(due || '')) { skipped++; return; }
        if (/invoice/i.test(id) && /customer/i.test(client)) { skipped++; return; } /* header row */
        state.invoices.unshift(normalizeInvoice({
          id: id, client: client, clientEmail: '', customerAddress: '',
          amount: round2(amount), due: due, issueDate: iso(today),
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
    $('verifySendNote').textContent = gmailConnected
      ? 'With Gmail connected, the code is sent from your own Gmail account to this address.'
      : 'With a backend configured, the code is sent by the backend. Without either, no code can be sent yet.';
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
        showFormOk($('verifyOk'), 'A 6-digit code was sent to ' + email + '.');
      }).catch(function (err) {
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
        showFormOk($('verifyOk'), 'A 6-digit code was sent to ' + email + '.');
      } else {
        showError($('verifyError'), r.detail || 'The verification code could not be sent yet. Your account stays unverified.');
      }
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
  renderAll();
  refreshBackendStatus();
  refreshVerifyPanel();
})();
