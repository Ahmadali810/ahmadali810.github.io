/* ChaseFlow free beta — fully client-side demo.
   All data lives in localStorage on this device. Nothing is uploaded.
   Demo business: Demo Trading Co. */
(function () {
  'use strict';
  var KEY = 'chaseflow_beta_v1';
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
    var d = new Date(s + 'T00:00:00');
    return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
  }
  function monthLabel(d) {
    return d.toLocaleDateString('en-US', { month: 'long', year: 'numeric' });
  }
  function sameMonth(a, b) {
    return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth();
  }
  function esc(s) {
    return String(s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  function seed() {
    var today = startOfDay(new Date());
    var y = today.getFullYear(), m = today.getMonth();
    function dom(day) { return iso(new Date(y, m, day)); }
    return {
      business: 'Demo Trading Co',
      invoices: [
        { id: 'INV-1006', client: 'Northwind Retail', amount: 1250, due: iso(addDays(today, 4)), status: 'unpaid', reminder: 'not sent', paidDate: null },
        { id: 'INV-1005', client: 'Bright Mart', amount: 482, due: iso(addDays(today, -3)), status: 'unpaid', reminder: 'not sent', paidDate: null },
        { id: 'INV-1004', client: 'City Traders', amount: 2105, due: iso(addDays(today, -11)), status: 'unpaid', reminder: 'not sent', paidDate: null },
        { id: 'INV-1003', client: 'Prime Supplies', amount: 3400, due: iso(addDays(today, -23)), status: 'unpaid', reminder: 'not sent', paidDate: null },
        { id: 'INV-1002', client: 'Apex Distributors', amount: 5120, due: iso(addDays(today, -49)), status: 'unpaid', reminder: 'not sent', paidDate: null },
        { id: 'INV-1001', client: 'Sunrise Stores', amount: 1500, due: iso(addDays(today, -10)), status: 'paid', reminder: 'stopped', paidDate: iso(today) }
      ],
      expenses: [
        { label: 'Office rent', date: dom(1), amount: 600 },
        { label: 'Software subscriptions', date: dom(3), amount: 85 },
        { label: 'Fuel', date: dom(5), amount: 90 },
        { label: 'Marketing', date: dom(7), amount: 120 }
      ],
      payroll: [
        { name: 'Ayesha Khan', role: 'Sales Assistant', pay: 450 },
        { name: 'Bilal Ahmed', role: 'Delivery Rider', pay: 400 },
        { name: 'Sara Malik', role: 'Accounts Assistant', pay: 350 }
      ],
      /* Demo history, Jul-Nov. December is always calculated live. */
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
      var raw = localStorage.getItem(KEY);
      if (raw) { var d = JSON.parse(raw); if (d && d.invoices) return d; }
    } catch (e) { /* storage unavailable: fall through to seed */ }
    return seed();
  }
  function save() {
    try { localStorage.setItem(KEY, JSON.stringify(state)); } catch (e) { /* ignore */ }
  }

  var state = load();
  var today = startOfDay(new Date());

  function daysOverdue(inv) {
    return Math.floor((today - new Date(inv.due + 'T00:00:00')) / DAY);
  }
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
  function payrollTotal() {
    return state.payroll.reduce(function (s, p) { return s + p.pay; }, 0);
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
    $('kpiOverdue').previousElementSibling.textContent = 'Overdue — ' + overdue.length + ' invoices';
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

    $('invoiceRows').innerHTML = state.invoices.map(function (inv) {
      var d = daysOverdue(inv), statusHtml, reminderHtml = '', actions = '';
      if (inv.status === 'paid') {
        statusHtml = '<span class="pill paid">Paid ' + fmtDate(inv.paidDate) + '</span>';
        reminderHtml = 'Stopped — paid';
      } else if (d > 0) {
        statusHtml = '<span class="pill overdue-pill">' + d + (d === 1 ? ' day overdue' : ' days overdue') + '</span>';
        reminderHtml = inv.reminder === 'sent' ? 'Sent — awaiting payment' : 'Not sent';
        actions = '<button class="btn btn-primary btn-sm" data-draft="' + inv.id + '" type="button">Draft reminder</button> ' +
          '<button class="btn btn-ghost btn-sm" data-pay="' + inv.id + '" type="button">Mark paid</button>';
      } else {
        statusHtml = '<span class="pill current">Current</span>';
        reminderHtml = '—';
        actions = '<button class="btn btn-ghost btn-sm" data-pay="' + inv.id + '" type="button">Mark paid</button>';
      }
      return '<tr><td>' + esc(inv.id) + '</td><td>' + esc(inv.client) + '</td><td>' +
        money(inv.amount) + '</td><td>' + fmtDate(inv.due) + '</td><td>' + statusHtml +
        '</td><td>' + reminderHtml + '</td><td>' + actions + '</td></tr>';
    }).join('');

    renderDraft();
  }

  /* ---------- Reminder draft + approval gate ---------- */
  function renderDraft() {
    var panel = $('draftPanel');
    if (!state.draft) { panel.hidden = true; return; }
    var inv = state.invoices.find(function (i) { return i.id === state.draft; });
    if (!inv) { state.draft = null; panel.hidden = true; return; }
    panel.hidden = false;
    $('draftFor').textContent = 'For: ' + inv.id + ' — ' + inv.client + ' — ' + money(inv.amount) + ', due ' + fmtDate(inv.due) + '.';
    $('draftText').textContent =
      'Hello ' + inv.client + ' team,\n\n' +
      'Just a friendly note that invoice ' + inv.id + ' for ' + money(inv.amount) +
      ' was due on ' + fmtDate(inv.due) + '.\n\n' +
      'If payment has already been sent, please ignore this note. Otherwise, could you let us know when it will be paid?\n\n' +
      'Thank you,\nDemo Trading Co';
  }

  document.addEventListener('click', function (e) {
    var t = e.target;
    var draftId = t.getAttribute && t.getAttribute('data-draft');
    var payId = t.getAttribute && t.getAttribute('data-pay');
    if (draftId) {
      state.draft = draftId; save(); renderDraft();
      $('draftPanel').scrollIntoView({ behavior: 'smooth', block: 'center' });
    } else if (payId) {
      var inv = state.invoices.find(function (i) { return i.id === payId; });
      if (inv && inv.status !== 'paid') {
        inv.status = 'paid'; inv.paidDate = iso(today); inv.reminder = 'stopped';
        if (state.draft === payId) state.draft = null;
        save(); renderAll();
      }
    }
  });
  $('approveDraftBtn').addEventListener('click', function () {
    var inv = state.invoices.find(function (i) { return i.id === state.draft; });
    if (!inv) return;
    inv.reminder = 'sent'; state.draft = null; save(); renderAll();
  });
  $('discardDraftBtn').addEventListener('click', function () {
    state.draft = null; save(); renderDraft();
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

    $('expenseRows').innerHTML = state.expenses.map(function (e) {
      return '<tr><td>' + esc(e.label) + '</td><td>' + fmtDate(e.date) + '</td><td>' + money(e.amount) + '</td></tr>';
    }).join('');
    $('expenseTotal').textContent = money(state.expenses.reduce(function (s, e) { return s + e.amount; }, 0));
    $('payrollRows').innerHTML = state.payroll.map(function (p) {
      return '<tr><td>' + esc(p.name) + '</td><td>' + esc(p.role) + '</td><td>' + money(p.pay) + '</td></tr>';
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
    rows.push({ month: ml.replace(' ', ' ').replace(/(\w+) (\d+)/, function (_, mo, yr) {
      return mo.slice(0, 3) + ' ' + yr;
    }), income: income, expenses: expenses, profit: profitThis });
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

  /* ---------- Add invoice / expense ---------- */
  $('addInvoiceForm').addEventListener('submit', function (e) {
    e.preventDefault();
    var f = e.target;
    var client = f.client.value.trim();
    var amount = parseFloat(f.amount.value);
    var due = f.due.value;
    if (!client || !(amount > 0) || !due) return;
    var id = 'INV-' + state.nextInvoice++;
    state.invoices.unshift({ id: id, client: client, amount: amount, due: due, status: 'unpaid', reminder: 'not sent', paidDate: null });
    save(); renderAll(); f.reset();
  });
  $('addExpenseForm').addEventListener('submit', function (e) {
    e.preventDefault();
    var f = e.target;
    var label = f.label.value.trim();
    var amount = parseFloat(f.amount.value);
    var date = f.date.value;
    if (!label || !(amount > 0) || !date) return;
    state.expenses.push({ label: label, date: date, amount: amount });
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
        state.invoices.unshift({ id: id, client: client, amount: amount, due: due, status: 'unpaid', reminder: 'not sent', paidDate: null });
        added++;
      });
      save(); renderAll();
      $('csvStatus').textContent = added + ' invoice' + (added === 1 ? '' : 's') + ' imported' + (skipped ? ' (' + skipped + ' row' + (skipped === 1 ? '' : 's') + ' skipped)' : '') + '.';
    };
    reader.readAsText(file);
    e.target.value = '';
  });

  /* ---------- Reset demo data ---------- */
  $('resetBtn').addEventListener('click', function () {
    state = seed();
    try { localStorage.setItem(KEY, JSON.stringify(state)); } catch (err) { /* ignore */ }
    today = startOfDay(new Date());
    renderAll();
  });

  renderAll();
})();
