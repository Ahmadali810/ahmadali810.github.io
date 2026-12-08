/* ChaseFlow home page — signup / login (beta-local auth). */
(function () {
  'use strict';
  var C = window.ChaseFlowCommon;

  function $(id) { return document.getElementById(id); }
  function show(el, on) { el.hidden = !on; }
  function showError(el, msg) {
    if (!msg) { el.hidden = true; el.textContent = ''; return; }
    el.textContent = msg; el.hidden = false;
  }
  function scrollToAuth() { $('authSection').scrollIntoView({ behavior: 'smooth', block: 'start' }); }

  function showSignup() {
    show($('signupForm'), true); show($('loginForm'), false);
    $('authTitle').textContent = 'Create your free beta account';
  }
  function showLogin() {
    show($('signupForm'), false); show($('loginForm'), true);
    $('authTitle').textContent = 'Login to ChaseFlow';
  }

  function refreshTopbar() {
    var loggedIn = !!C.getSessionEmail();
    show($('homeOpenAppBtn'), loggedIn);
    show($('homeLogoutBtn'), loggedIn);
    show($('homeLoginBtn'), !loggedIn);
    show($('homeGetStartedBtn'), !loggedIn);
    show($('heroGetStartedBtn'), !loggedIn);
  }

  function goApp() { window.location.href = 'app.html'; }

  $('homeGetStartedBtn').addEventListener('click', function () { showSignup(); scrollToAuth(); });
  $('heroGetStartedBtn').addEventListener('click', function () { showSignup(); scrollToAuth(); });
  $('homeLoginBtn').addEventListener('click', function () { showLogin(); scrollToAuth(); });
  $('showLoginLink').addEventListener('click', showLogin);
  $('showSignupLink').addEventListener('click', showSignup);
  $('homeOpenAppBtn').addEventListener('click', goApp);
  $('homeLogoutBtn').addEventListener('click', function () {
    C.setSessionEmail(null); refreshTopbar(); showSignup();
  });

  /* ---------- Signup ---------- */
  $('signupForm').addEventListener('submit', function (e) {
    e.preventDefault();
    var f = e.target;
    var business = f.business.value.trim();
    var email = f.email.value.trim().toLowerCase();
    var password = f.password.value;
    showError($('signupError'), null);
    if (!business) return showError($('signupError'), 'Please enter your business name.');
    if (!C.validEmail(email)) return showError($('signupError'), 'Please enter a valid email address.');
    if (!password || password.length < 8) return showError($('signupError'), 'Password must be at least 8 characters.');
    if (C.getAccount(email)) return showError($('signupError'), 'An account with this email already exists. Try logging in instead.');
    var btn = f.querySelector('button[type="submit"]');
    btn.disabled = true; btn.textContent = 'Creating account…';
    var salt = C.randomHex(16);
    C.sha256Hex(salt + ':' + password).then(function (hash) {
      var accounts = C.getAccounts();
      accounts.push({ business: business, email: email, salt: salt, hash: hash, created: new Date().toISOString() });
      C.saveAccounts(accounts);
      C.setSessionEmail(email);
      goApp();
    }).catch(function () {
      btn.disabled = false; btn.textContent = 'Create account & open app';
      showError($('signupError'), 'This browser cannot create a secure account (secure hashing is unavailable). Try a recent browser version.');
    });
  });

  /* ---------- Login ---------- */
  $('loginForm').addEventListener('submit', function (e) {
    e.preventDefault();
    var f = e.target;
    var email = f.email.value.trim().toLowerCase();
    var password = f.password.value;
    showError($('loginError'), null);
    if (!C.validEmail(email)) return showError($('loginError'), 'Please enter a valid email address.');
    if (!password) return showError($('loginError'), 'Please enter your password.');
    var account = C.getAccount(email);
    if (!account) return showError($('loginError'), 'No account with this email. Create one first — it takes a minute.');
    var btn = f.querySelector('button[type="submit"]');
    btn.disabled = true; btn.textContent = 'Logging in…';
    C.sha256Hex(account.salt + ':' + password).then(function (hash) {
      if (hash !== account.hash) {
        btn.disabled = false; btn.textContent = 'Login & open app';
        return showError($('loginError'), 'Wrong password. Please try again.');
      }
      C.setSessionEmail(email);
      goApp();
    }).catch(function () {
      btn.disabled = false; btn.textContent = 'Login & open app';
      showError($('loginError'), 'This browser cannot verify your password (secure hashing is unavailable). Try a recent browser version.');
    });
  });

  /* ---------- Backend status on the home page ---------- */
  var statusEl = $('backendStatusLine');
  function renderBackendStatus(s) {
    var aiText = s.aiStatus === 'on' ? 'AI drafting: on'
      : s.aiStatus === 'invalid' ? 'AI drafting: off — key invalid (provider rejected it)'
      : 'AI drafting: off (no key configured)';
    if (s.connected) {
      statusEl.textContent = 'Backend: connected · ' + aiText;
    } else {
      statusEl.textContent = 'Backend: not connected — ' + aiText + (s.error ? ' · ' + s.error : '');
    }
  }
  statusEl.textContent = 'Backend: checking…';
  C.checkBackend().then(renderBackendStatus);

  refreshTopbar();
  showSignup();
})();
