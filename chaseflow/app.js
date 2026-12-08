/* ChaseFlow beta app — fully client-side.
   Auth: beta-local accounts (SHA-256 hashed passwords, localStorage).
   Data: per-account, localStorage only. Nothing is uploaded.
   Email: real Gmail API via Google Identity Services + gapi (user's own
   OAuth Client ID). Backend: optional hosted API base URL from Settings;
   AI drafting uses the backend's real engine only when its /ai/status
   reports the key working. No API keys anywhere in this file. */
(function () {
  'use strict';
  var C = window.ChaseFlowCommon;

  /* ---------- Auth guard ---------- */
  var sessionEmail = C.getSessionEmail();
  var account = sessionEmail ? C.getAccount(sessionEmail) : null;
  if (!account) { window.location.href = 'index.html'; return; }

  var DATA_KEY = 'chaseflow_data_v1_' + encodeURIComponent(account.email);
  var GMAIL_CLIENT_KEY = 'chaseflow_gmail_client_id_v1';
  var DAY = 86400000;

  function $(id) { return document.getElementById(id); }
  function money(n) {
    var sign = n < 0 ? '\u2212$' : '$';
    return sign + Math.abs(Math.round(n)).toLocaleString('en-US');
  }
  function startOfDay(d) { var x = new Date(d); x.setHours(0, 0, 0, 0); return x; }
  function addDays(d, n) { return new Date(startOfDay(d).getTime() + n * DAY); }
  function iso(d) { return d.toISOString().slice(0, 10); }
  function fmtDate(s) {
    if (!s) return '—';
    var d = new Date(s + 'T00:00:00');
    return isNaN(d) ? s : d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
  }
  function monthLabel(d) { return d.toLocaleDateString('en-US', { month: 'long', year: 'numeric' }); }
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
  function uid(prefix) { return prefix + '-' + Date.now().toString(36) + Math.floor(Math.random() * 1000); }

  /* ---------- Seed (Beta Testing sample data) ---------- */
  function seed() {
    var today = startOfDay(new Date());
    var y = today.getFullYear(), m = today.getMonth();
    function dom(day) { return iso(new Date(y, m, day)); }
    return {
      business: account.business,
      invoices: [
        { id: 'INV-1006', client: 'Northwind Retail', clientEmail: '', amount: 1250, due: iso(addDays(today, 4)), status: 'unpaid', reminder: 'not sent', paidDate: null },
        { id: 'INV-1005', client: 'Bright Mart', clientEmail: '', amount: 482, due: iso(addDays(today, -3)), status: 'unpaid', reminder: 'not sent', paidDate: null },
        { id: 'INV-1004', client: 'City Traders', clientEmail: '', amount: 2105, due: iso(addDays(today, -11)), status: 'unpaid', reminder: 'not sent', paidDate: null },
        { id: 'INV-1003', client: 'Prime Supplies', clientEmail: '', amount: 3400, due: iso(addDays(today, -23)), status: 'unpaid', reminder: 'not sent', paidDate: null },
        { id: 'INV-1002', client: 'Apex Distributors', clientEmail: '', amount: 5120, due: iso(addDays(today, -49)), status: 'unpaid', reminder: 'not sent', paidDate: null },
        { id: 'INV-1001', client: 'Sunrise Stores', clientEmail: '', amount: 1500, due: iso(addDays(today, -10)), status: 'paid', reminder: 'stopped', paidDate: iso(today) }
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
      if (raw) { var d = JSON.parse(raw); if (d && d.invoices) return d; }
    } catch (e) { /* fall through to seed */ }
    var s = seed();
    saveState(s);
    return s;
  }
  function saveState(s) {
    try { localStorage.setItem(DATA_KEY, JSON.stringify(s || state)); } catch (e) { /* ignore */ }
  }
  function save() { saveState(state); }

  var state = load();
  var today = startOfDay(new Date());
  var backendStatus = { connected: false, aiStatus: 'off', aiConfigured: false, error: 'No backend address set. Add one in Settings.' };

  function daysOverdue(inv) { return Math.floor((today - new Date(inv.due + 'T00:00:00')) / DAY); }
  function collectedThisMonth() {
    return state.invoices
      .filter(function (i) { return i.status === 'paid' && i.paidDate && sameMonth(new Date(i.paidDate + 'T00:00:00'), today); })
      .reduce(function (s, i) { return s + i.amount; }, 0);
  }
  function expensesThisMonth() {
    return state.expenses
      .filter(function (e) { return sameMonth(new Date(e.date + 'T00:00:00'), today); })
      .reduce(function (s, e) { return s + e.amount; }, 0);
  }
  function payrollTotal() { return state.payroll.reduce(function (s, p) { return s + p.pay; }, 0); }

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
      return s;
    });
  }

  /* ---------- Dashboard ---------- */
  function renderDashboard() {
    var unpaid = state.invoices.filter(function (i) { return i.status !== 'paid'; });
    var overdue = unpaid.filter(function (i) { return daysOverdue(i) > 0; });
    var overdueTotal = overdue.reduce(function (s, i) { return s + i.amount; }, 0);
    var expected = unpaid.filter(function (i) {
      var d = daysOverdue(i);
      return d <= 0 && d >= -7;
    }).reduce(function (s, i) { return s + i.amount; }, 0);
    var invoiced = state.invoices.reduce(function (s, i) { return s + i.amount; }, 0);

    $('kpiOverdue').textContent = money(overdueTotal);
    $('kpiOverdue').previousElementSibling.textContent = 'Overdue — ' + overdue.length + (overdue.length === 1 ? ' invoice' : ' invoices');
    $('kpiExpected').textContent = money(expected);
    $('kpiCollected').textContent = money(collectedThisMonth());
    $('kpiCollected').nextElementSibling.textContent = 'Payments received in ' + monthLabel(today);
    $('kpiInvoiced').textContent = money(invoiced);

    var buckets = [
      { label: 'Current', total: 0, count: 0 },
      { label: '1–7 days overdue', total: 0, count: 0 },
      { label: '8–14 days overdue', total: 0, count: 0 },
      { label: '15–30 days overdue', total: 0, count: 0 },
      { label: '30+ days overdue', total: 0, count: 0 }
    ];
    unpaid.forEach(function (i) {
      var d = daysOverdue(i), b;
      if (d <= 0) b = 0;
      else if (d <= 7) b = 1;
      else if (d <= 14) b = 2;
      else if (d <= 30) b = 3;
      else b = 4;
      buckets[b].total += i.amount; buckets[b].count += 1;
    });
    $('buckets').innerHTML = buckets.map(function (b) {
      return '<div class="bucket"><span class="bucket-label">' + b.label +
        '</span><span class="bucket-value">' + money(b.total) +
        '</span><span class="bucket-count">' + b.count + (b.count === 1 ? ' invoice' : ' invoices') + '</span></div>';
    }).join('');

    show($('invoiceEmpty'), state.invoices.length === 0);
    $('invoiceRows').innerHTML = state.invoices.map(function (inv) {
      var d = daysOverdue(inv), statusHtml, reminderHtml = '', actions = '';
      if (inv.status === 'paid') {
        statusHtml = '<span class="pill paid">Paid ' + fmtDate(inv.paidDate) + '</span>';
        reminderHtml = 'Stopped — paid';
      } else if (d > 0) {
        statusHtml = '<span class="pill overdue-pill">' + d + (d === 1 ? ' day overdue' : ' days overdue') + '</span>';
        reminderHtml = inv.reminder === 'sent' ? 'Sent — awaiting payment' : 'Not sent';
        actions = '<button class="btn btn-primary btn-sm" data-draft="' + esc(inv.id) + '" type="button">Draft reminder</button> ' +
          '<button class="btn btn-ghost btn-sm" data-pay="' + esc(inv.id) + '" type="button">Mark paid</button>';
      } else {
        statusHtml = '<span class="pill current">Current</span>';
        reminderHtml = '—';
        actions = '<button class="btn btn-ghost btn-sm" data-pay="' + esc(inv.id) + '" type="button">Mark paid</button>';
      }
      actions += ' <button class="btn btn-ghost btn-sm" data-edit-invoice="' + esc(inv.id) + '" type="button">Edit</button>' +
        ' <button class="btn btn-danger btn-sm" data-del-invoice="' + esc(inv.id) + '" type="button">Delete</button>';
      return '<tr><td>' + esc(inv.id) + '</td><td>' + esc(inv.client) + '</td><td>' +
        money(inv.amount) + '</td><td>' + fmtDate(inv.due) + '</td><td>' + statusHtml +
        '</td><td>' + reminderHtml + '</td><td>' + actions + '</td></tr>';
    }).join('');

    renderCustomers();
    renderDraft();
  }

  /* ---------- Customers ---------- */
  function renderCustomers() {
    var map = {};
    state.invoices.forEach(function (inv) {
      var c = map[inv.client] || (map[inv.client] = { name: inv.client, count: 0, total: 0, unpaid: 0 });
      c.count += 1; c.total += inv.amount;
      if (inv.status !== 'paid') c.unpaid += inv.amount;
    });
    var names = Object.keys(map).sort();
    show($('customerEmpty'), names.length === 0);
    $('customerRows').innerHTML = names.map(function (n) {
      var c = map[n];
      return '<tr><td>' + esc(c.name) + '</td><td>' + c.count + '</td><td>' + money(c.total) +
        '</td><td>' + money(c.unpaid) + '</td><td>' +
        '<button class="btn btn-ghost btn-sm" data-edit-customer="' + esc(c.name) + '" type="button">Edit</button> ' +
        '<button class="btn btn-danger btn-sm" data-del-customer="' + esc(c.name) + '" type="button">Delete</button></td></tr>';
    }).join('');
  }

  /* ---------- Reminder draft + approval gate ---------- */
  function templateDraft(inv) {
    return 'Hello ' + inv.client + ' team,\n\n' +
      'Just a friendly note that invoice ' + inv.id + ' for ' + money(inv.amount) +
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
    $('draftFor').textContent = 'For: ' + inv.id + ' — ' + inv.client + ' — ' + money(inv.amount) + ', due ' + fmtDate(inv.due) + '.';
    var canGmail = gmailConnected && !!inv.clientEmail;
    show($('sendGmailBtn'), canGmail);
    show($('gmailSendNote'), gmailConnected);
    if (gmailConnected && !inv.clientEmail) {
      $('gmailSendNote').textContent = 'Gmail is connected, but this customer has no email on file. Add it in the invoice Edit form to send this reminder via Gmail.';
    } else if (gmailConnected) {
      $('gmailSendNote').textContent = 'Gmail is connected — “Send via Gmail” sends this reminder for real to ' + inv.clientEmail + '.';
    }
  }
  function openDraft(invoiceId) {
    var inv = state.invoices.find(function (i) { return i.id === invoiceId; });
    if (!inv || inv.status === 'paid') return;
    state.draft = { invoiceId: invoiceId, text: 'Writing draft…', source: 'template' };
    save(); renderDraft();
    $('draftPanel').scrollIntoView({ behavior: 'smooth', block: 'center' });
    if (backendStatus.connected && backendStatus.aiStatus === 'on') {
      C.requestAiDraft(C.getApiBase(), inv, state.business).then(function (text) {
        if (!state.draft || state.draft.invoiceId !== invoiceId) return;
        if (text) { state.draft = { invoiceId: invoiceId, text: text, source: 'ai' }; }
        else { state.draft = { invoiceId: invoiceId, text: templateDraft(inv), source: 'template-failed' }; }
        save(); renderDraft();
      });
    } else {
      var source = backendStatus.aiStatus === 'invalid' ? 'template-invalid' : 'template';
      state.draft = { invoiceId: invoiceId, text: templateDraft(inv), source: source };
      save(); renderDraft();
    }
  }
  $('approveDraftBtn').addEventListener('click', function () {
    if (!state.draft) return;
    var inv = state.invoices.find(function (i) { return i.id === state.draft.invoiceId; });
    if (!inv) return;
    inv.reminder = 'sent'; state.draft = null; save(); renderAll();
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
      inv.reminder = 'sent'; state.draft = null; save(); renderAll();
      btn.disabled = false; btn.textContent = 'Send via Gmail';
    }).catch(function (err) {
      btn.disabled = false; btn.textContent = 'Send via Gmail';
      showError($('draftError'), 'Could not send via Gmail: ' + (err && err.message ? err.message : 'unknown error') + ' Please check the connection and try again.');
    });
  });

  /* ---------- Finance ---------- */
  function renderFinance() {
    var income = collectedThisMonth();
    var exp = expensesThisMonth();
    var pay = payrollTotal();
    var out = exp + pay;
    var invoiced = state.invoices.reduce(function (s, i) { return s + i.amount; }, 0);
    var received = state.invoices.filter(function (i) { return i.status === 'paid'; })
      .reduce(function (s, i) { return s + i.amount; }, 0);

    $('finIn').textContent = money(income);
    $('finIn').nextElementSibling.textContent = 'Payments received in ' + monthLabel(today);
    $('finOut').textContent = money(out);
    $('finOut').nextElementSibling.textContent = 'Expenses ' + money(exp) + ' + payroll ' + money(pay);
    $('finSentVs').textContent = money(invoiced) + ' sent · ' + money(received) + ' received';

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
    var income = collectedThisMonth();
    var expenses = expensesThisMonth() + payrollTotal();
    var profitThis = income - expenses;
    var last = state.history[state.history.length - 1];
    var profitLast = last.income - last.expenses;
    var ml = monthLabel(today);

    $('profitThis').textContent = money(profitThis);
    $('profitThis').nextElementSibling.textContent =
      'Income ' + money(income) + ' − expenses ' + money(expenses) + ' (payroll included)';
    $('profitThis').previousElementSibling.textContent = 'Profit this month (' + ml + ')';
    $('profitLast').textContent = money(profitLast);
    $('profitLast').nextElementSibling.textContent =
      'Income ' + money(last.income) + ' − expenses ' + money(last.expenses);
    $('profitLast').previousElementSibling.textContent = 'Profit last month (' + last.month + ')';
    $('profitChange').textContent = money(profitThis - profitLast);
    $('profitChange').nextElementSibling.textContent =
      profitThis >= profitLast ? 'Up on last month' : monthLabel(today) + ' income was lower; costs stayed similar';

    var rows = state.history.map(function (h) {
      return { month: h.month, income: h.income, expenses: h.expenses, profit: h.income - h.expenses };
    });
    rows.push({ month: ml.replace(/(\w+) (\d+)/, function (_, mo, yr) { return mo.slice(0, 3) + ' ' + yr; }),
      income: income, expenses: expenses, profit: profitThis });
    var max = Math.max.apply(null, rows.map(function (r) { return Math.max(r.income, r.expenses, Math.abs(r.profit)); }));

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

  function renderAll() { renderDashboard(); renderFinance(); renderProfit(); }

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

  /* ---------- Edit modal ---------- */
  var editContext = null;
  function fieldHtml(name, label, value, type, extra) {
    type = type || 'text';
    var attrs = extra || '';
    if (type === 'select') {
      return '<label>' + label + ' <select name="' + name + '" ' + attrs + '>' + extra + '</select></label>';
    }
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
        fieldHtml('amount', 'Amount (USD)', inv.amount, 'number', 'min="1" step="0.01" required') +
        fieldHtml('due', 'Due date', inv.due, 'date', 'required') +
        '<label>Status <select name="status"><option value="unpaid"' + (inv.status !== 'paid' ? ' selected' : '') + '>Unpaid</option>' +
        '<option value="paid"' + (inv.status === 'paid' ? ' selected' : '') + '>Paid</option></select></label>';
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
      var client = f.client.value.trim();
      var amount = parseFloat(f.amount.value);
      var due = f.due.value;
      var email = f.clientEmail.value.trim();
      if (!client) return bad('Customer name is required.');
      if (!(amount > 0)) return bad('Amount must be more than 0.');
      if (!/^\d{4}-\d{2}-\d{2}$/.test(due)) return bad('Please pick a valid due date.');
      if (email && !C.validEmail(email)) return bad('Please enter a valid customer email, or leave it empty.');
      inv.client = client; inv.clientEmail = email; inv.amount = amount; inv.due = due;
      if (f.status.value === 'paid' && inv.status !== 'paid') { inv.status = 'paid'; inv.paidDate = iso(today); inv.reminder = 'stopped'; }
      if (f.status.value === 'unpaid' && inv.status === 'paid') { inv.status = 'unpaid'; inv.paidDate = null; inv.reminder = 'not sent'; }
    } else if (ctx.type === 'expense') {
      var ex = state.expenses.find(function (x) { return x.id === ctx.key; });
      var label = f.label.value.trim();
      var amt = parseFloat(f.amount.value);
      if (!label) return bad('Description is required.');
      if (!(amt > 0)) return bad('Amount must be more than 0.');
      if (!/^\d{4}-\d{2}-\d{2}$/.test(f.date.value)) return bad('Please pick a valid date.');
      ex.label = label; ex.amount = amt; ex.date = f.date.value;
    } else if (ctx.type === 'payroll') {
      var pr = state.payroll.find(function (p) { return p.id === ctx.key; });
      var name = f.name.value.trim(), role = f.role.value.trim();
      var pay = parseFloat(f.pay.value);
      if (!name) return bad('Staff name is required.');
      if (!role) return bad('Role is required.');
      if (!(pay > 0)) return bad('Monthly pay must be more than 0.');
      pr.name = name; pr.role = role; pr.pay = pay;
    } else if (ctx.type === 'customer') {
      var newName = f.name.value.trim();
      if (!newName) return bad('Customer name is required.');
      state.invoices.forEach(function (i) { if (i.client === ctx.key) i.client = newName; });
    }
    save(); closeEdit(); renderAll();
  });

  /* ---------- Row actions (delegated) ---------- */
  document.addEventListener('click', function (e) {
    var t = e.target;
    if (!t.getAttribute) return;
    var draftId = t.getAttribute('data-draft');
    var payId = t.getAttribute('data-pay');
    var editInv = t.getAttribute('data-edit-invoice');
    var delInv = t.getAttribute('data-del-invoice');
    var editExp = t.getAttribute('data-edit-expense');
    var delExp = t.getAttribute('data-del-expense');
    var editPay = t.getAttribute('data-edit-payroll');
    var delPay = t.getAttribute('data-del-payroll');
    var editCust = t.getAttribute('data-edit-customer');
    var delCust = t.getAttribute('data-del-customer');
    if (draftId) { openDraft(draftId); return; }
    if (payId) {
      var inv = state.invoices.find(function (i) { return i.id === payId; });
      if (inv && inv.status !== 'paid') {
        inv.status = 'paid'; inv.paidDate = iso(today); inv.reminder = 'stopped';
        if (state.draft && state.draft.invoiceId === payId) state.draft = null;
        save(); renderAll();
      }
      return;
    }
    if (editInv) { openEdit('invoice', editInv); return; }
    if (delInv) {
      var di = state.invoices.find(function (i) { return i.id === delInv; });
      if (di && confirm('Delete invoice ' + di.id + ' (' + di.client + ', ' + money(di.amount) + ')? This cannot be undone.')) {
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

  /* ---------- Add invoice / expense / payroll ---------- */
  $('addInvoiceForm').addEventListener('submit', function (e) {
    e.preventDefault();
    var f = e.target;
    var client = f.client.value.trim();
    var amount = parseFloat(f.amount.value);
    var due = f.due.value;
    var email = f.clientEmail.value.trim();
    if (!client) return showError($('addInvoiceError'), 'Customer name is required.');
    if (!(amount > 0)) return showError($('addInvoiceError'), 'Amount must be more than 0.');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(due)) return showError($('addInvoiceError'), 'Please pick a valid due date.');
    if (email && !C.validEmail(email)) return showError($('addInvoiceError'), 'Please enter a valid customer email, or leave it empty.');
    showError($('addInvoiceError'), null);
    var id = 'INV-' + state.nextInvoice++;
    state.invoices.unshift({ id: id, client: client, clientEmail: email, amount: amount, due: due, status: 'unpaid', reminder: 'not sent', paidDate: null });
    save(); renderAll(); f.reset();
  });
  $('addExpenseForm').addEventListener('submit', function (e) {
    e.preventDefault();
    var f = e.target;
    var label = f.label.value.trim();
    var amount = parseFloat(f.amount.value);
    var date = f.date.value;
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
    var name = f.name.value.trim(), role = f.role.value.trim();
    var pay = parseFloat(f.pay.value);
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
        state.invoices.unshift({ id: id, client: client, clientEmail: '', amount: amount, due: due, status: 'unpaid', reminder: 'not sent', paidDate: null });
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
    if (url && /^http:\/\/localhost/i.test(url)) {
      /* Still saved — the status check will honestly report it unreachable from this page. */
    }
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
  $('resetBtn').addEventListener('click', function () {
    if (!confirm('Reset Beta Testing data for this account? Your own invoices, expenses, and payroll will be replaced with the sample data. This cannot be undone.')) return;
    state = seed();
    save(); today = startOfDay(new Date());
    renderAll();
  });
  $('logoutBtn').addEventListener('click', function () {
    C.setSessionEmail(null);
    window.location.href = 'index.html';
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
    try { return localStorage.getItem(GMAIL_CLIENT_KEY) || ''; } catch (e) { return ''; }
  }
  function setGmailClientId(id) {
    try {
      if (id) localStorage.setItem(GMAIL_CLIENT_KEY, id);
      else localStorage.removeItem(GMAIL_CLIENT_KEY);
    } catch (e) { /* ignore */ }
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
    $('gmailStatus').textContent = 'Client ID saved. Press “Connect Gmail” and sign in with Google.';
  });
  $('changeClientIdBtn').addEventListener('click', function () {
    setGmailClientId('');
    gmailConnected = false;
    renderGmailSetup();
    renderDraft();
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
    var to = f.to.value.trim(), subject = f.subject.value.trim(), body = f.body.value.trim();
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
    var to = f.to.value.trim(), subject = f.subject.value.trim(), body = f.body.value.trim();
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
        f.to.value = header(m, 'To') || '';
        f.subject.value = header(m, 'Subject') || '';
        f.body.value = messageBody(m);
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
        showError($('gmailError'), 'Could not delete the draft: ' + (err && err.message ? err.message : 'unknown error'));
      });
      return;
    }
  });

  /* ---------- Init ---------- */
  renderGmailSetup();
  renderAll();
  refreshBackendStatus();
})();
