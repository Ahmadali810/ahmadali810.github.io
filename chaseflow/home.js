/* ChaseFlow home page — signup / login (beta-local auth) + Google
   sign-in + email verification + in-app feedback. */
(function () {
  'use strict';
  var C = window.ChaseFlowCommon;

  function $(id) { return document.getElementById(id); }
  /* Named form control lookup. (form.<name> does NOT work for every
     name — e.g. form.name is the form's own name attribute — so use
     elements.namedItem everywhere instead of the named getter.) */
  function field(f, n) { return f.elements.namedItem(n); }
  function show(el, on) { el.hidden = !on; }
  function showError(el, msg) {
    if (!msg) { el.hidden = true; el.textContent = ''; return; }
    el.textContent = msg; el.hidden = false;
  }
  function showOk(el, msg) {
    if (!msg) { el.hidden = true; el.textContent = ''; return; }
    el.textContent = msg; el.hidden = false;
  }
  function scrollToAuth() { $('authSection').scrollIntoView({ behavior: 'smooth', block: 'start' }); }

  function showSignup() {
    $('authTitle').textContent = 'Create your free beta account';
  }

  function refreshTopbar() {
    var loggedIn = !!C.getSessionEmail();
    show($('homeOpenAppBtn'), loggedIn);
    show($('homeLogoutBtn'), loggedIn);
    show($('homeGetStartedBtn'), !loggedIn);
    show($('heroGetStartedBtn'), !loggedIn);
  }

  function goApp() { window.location.href = 'app.html'; }
  /* Sign-out is its own page: clear the session, mark that a logout
     just happened (the Sign Out page only opens with this flag), and
     navigate there. */
  function signOut() {
    C.setSessionEmail(null);
    try { sessionStorage.setItem('chaseflow_signed_out_v1', '1'); } catch (e) { /* ignore */ }
    window.location.href = 'signout.html';
  }

  $('homeGetStartedBtn').addEventListener('click', function () { showSignup(); scrollToAuth(); });
  $('heroGetStartedBtn').addEventListener('click', function () { showSignup(); scrollToAuth(); });
  $('homeOpenAppBtn').addEventListener('click', goApp);
  $('homeLogoutBtn').addEventListener('click', signOut);

  /* ---------- Feedback modal (in-app; no WhatsApp) ---------- */
  function openFeedback() {
    showError($('feedbackError'), null); showOk($('feedbackOk'), null);
    show($('feedbackModal'), true);
    var first = $('feedbackForm').querySelector('input');
    if (first) first.focus();
  }
  function closeFeedback() { show($('feedbackModal'), false); }
  $('homeFeedbackBtn').addEventListener('click', openFeedback);
  $('aboutFeedbackBtn').addEventListener('click', openFeedback);
  $('footerFeedbackBtn').addEventListener('click', openFeedback);
  $('feedbackCancelBtn').addEventListener('click', closeFeedback);
  $('feedbackModal').addEventListener('click', function (e) { if (e.target === $('feedbackModal')) closeFeedback(); });
  $('feedbackForm').addEventListener('submit', function (e) {
    e.preventDefault();
    var f = e.target;
    var name = field(f, 'name').value.trim();
    var message = field(f, 'message').value.trim();
    if (!name) return showError($('feedbackError'), 'Please enter your name.');
    if (!message) return showError($('feedbackError'), 'Please write your feedback first.');
    showError($('feedbackError'), null);
    C.addFeedback({
      id: 'FB-' + Date.now().toString(36),
      name: name, message: message,
      email: (C.getSessionEmail() || ''),
      createdAt: new Date().toISOString(), sent: false
    });
    /* No Gmail session on the home page, so feedback is queued here
       and sent from the app once Gmail is connected. Say so. */
    showOk($('feedbackOk'), 'Feedback saved. It will be emailed to the ChaseFlow team once Gmail is connected in the app — until then it is stored in this browser.');
    f.reset();
  });

  /* ---------- Google sign-in (Google Identity Services) ----------
     Uses the same Client ID as the Gmail connector. Until a Client ID
     is configured, the button shows an honest not-configured state and
     the email/password flow stays working. The ID token is decoded
     client-side only; Google has verified the email, so a Google
     account is marked verified. Never invents a Client ID. */
  var googleReady = false;
  function decodeJwtPayload(token) {
    try {
      var parts = token.split('.');
      if (parts.length < 2) return null;
      var b64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
      while (b64.length % 4) b64 += '=';
      return JSON.parse(decodeURIComponent(escape(atob(b64))));
    } catch (e) { return null; }
  }
  function renderGoogleButton() {
    var btn = $('googleSigninBtn');
    var note = $('googleSigninNote');
    var clientId = C.getGoogleClientId();
    if (!clientId) {
      btn.disabled = true;
      note.textContent = 'Google sign-in is not configured yet — add a Google OAuth Client ID in the app (Email screen, step 1) to enable it. Email sign-up below works now.';
      return;
    }
    btn.disabled = false;
    note.textContent = 'Sign in with your Google account — your email is verified by Google, so no code is needed.';
    if (!window.google || !google.accounts || !google.accounts.id) return;
    try {
      google.accounts.id.initialize({
        client_id: clientId,
        callback: handleGoogleCredential,
        auto_select: false
      });
      googleReady = true;
    } catch (e) {
      showError($('googleSigninError'), 'Google sign-in could not start: ' + (e && e.message ? e.message : 'unknown error'));
    }
  }
  function handleGoogleCredential(resp) {
    showError($('googleSigninError'), null);
    var payload = resp && resp.credential ? decodeJwtPayload(resp.credential) : null;
    if (!payload || !payload.email || !C.validEmail(payload.email)) {
      return showError($('googleSigninError'), 'Google did not return a usable email address. Please use email sign-up below.');
    }
    var email = String(payload.email).toLowerCase();
    var name = payload.name || email.split('@')[0];
    var existing = C.getAccount(email);
    var acct = existing || {
      business: name, email: email, salt: '', hash: '',
      created: new Date().toISOString()
    };
    acct.verified = true;
    acct.authProvider = 'google';
    if (!acct.business) acct.business = name;
    C.upsertAccount(acct);
    C.setSessionEmail(email);
    goApp();
  }
  $('googleSigninBtn').addEventListener('click', function () {
    if (!C.getGoogleClientId()) return;
    showError($('googleSigninError'), null);
    if (googleReady && window.google && google.accounts && google.accounts.id) {
      google.accounts.id.prompt(function (notification) {
        if (notification && notification.isNotDisplayed && notification.isNotDisplayed()) {
          showError($('googleSigninError'), 'Google sign-in did not open. Your browser may be blocking the Google prompt — try again, or use email sign-up below.');
        }
      });
    } else {
      showError($('googleSigninError'), 'The Google sign-in library has not loaded yet. Check your connection and reload the page.');
    }
  });
  /* Retry initialising GIS once its script has loaded. */
  var gisTries = 0;
  (function waitGis() {
    if (window.google && google.accounts && google.accounts.id) { renderGoogleButton(); return; }
    if (++gisTries < 50) setTimeout(waitGis, 200);
    else renderGoogleButton();
  })();

  /* ---------- Email verification ----------
     After signup a 6-digit code is sent via the engine
     POST /auth/verification/send when a backend is configured.
     On this page there is no Gmail session, so Gmail is not a send
     path here (the app can send via Gmail once connected). When no
     send path exists the panel says so honestly and the account is
     NOT marked verified. Resend is limited to 3 per hour. */
  var pendingVerifyEmail = null;
  /* The intro line must never claim a code was sent before one was:
     it is rebuilt with the send outcome each time. */
  function setVerifyIntro(before, after) {
    var p = $('verifyIntro');
    p.textContent = '';
    p.appendChild(document.createTextNode(before + ' '));
    var strong = document.createElement('strong');
    strong.id = 'verifyEmailText';
    strong.textContent = pendingVerifyEmail || '';
    p.appendChild(strong);
    p.appendChild(document.createTextNode(after));
  }
  function openVerifyPanel(email) {
    pendingVerifyEmail = email;
    setVerifyIntro('No code has been sent yet. Trying to send a 6-digit code to', '. Enter it below to verify your account.');
    $('verifyCodeInput').value = '';
    showError($('verifyError'), null); showOk($('verifyOk'), null);
    show($('verifyPanel'), true);
    $('verifyPanel').scrollIntoView({ behavior: 'smooth', block: 'center' });
    requestVerificationCode(email, true);
  }
  function requestVerificationCode(email, firstTry) {
    $('verifyStatus').textContent = 'Sending the code…';
    showError($('verifyError'), null);
    C.verificationSend(email).then(function (r) {
      if (r.available && r.sent) {
        setVerifyIntro('A 6-digit code was sent to', '. Enter it below to verify your account.');
        $('verifyStatus').textContent = 'Code sent' + (r.channel ? ' via ' + r.channel : '') + '. You can request up to 3 codes per hour.';
        showOk($('verifyOk'), 'A 6-digit code was sent to ' + email + '.');
      } else {
        setVerifyIntro('No code was sent. The backend could not send a code to', ' yet — you can verify later from Settings in the app.');
        $('verifyStatus').textContent = 'You can request up to 3 codes per hour.';
        showError($('verifyError'), r.detail || 'The verification code could not be sent yet. Your account is not verified — you can verify later from Settings in the app.');
      }
    }).catch(function () {
      /* A rejected send (network error, backend down) used to leave
         the note stuck on "Sending the code…" — clear it to the
         failure state instead. */
      setVerifyIntro('No code was sent. The backend could not send a code to', ' yet — you can verify later from Settings in the app.');
      $('verifyStatus').textContent = 'The code could not be sent. No code was sent — try again.';
      showError($('verifyError'), 'Could not reach the backend to send the code. Your account is not verified — you can verify later from Settings in the app.');
    });
  }
  $('resendCodeBtn').addEventListener('click', function () {
    if (!pendingVerifyEmail) return;
    if (!C.verificationCanResend(pendingVerifyEmail)) {
      return showError($('verifyError'), 'You have requested 3 codes in the last hour. Please wait before requesting another.');
    }
    requestVerificationCode(pendingVerifyEmail, false);
  });
  $('verifyLaterBtn').addEventListener('click', function () {
    show($('verifyPanel'), false);
    goApp();
  });
  $('verifyForm').addEventListener('submit', function (e) {
    e.preventDefault();
    var email = pendingVerifyEmail;
    var code = $('verifyCodeInput').value.trim();
    if (!email) return showError($('verifyError'), 'No email to verify. Please sign up again.');
    if (!/^\d{6}$/.test(code)) return showError($('verifyError'), 'Enter the 6-digit code from the email.');
    showError($('verifyError'), null);
    var btn = e.target.querySelector('button[type="submit"]');
    btn.disabled = true; btn.textContent = 'Verifying…';
    C.verificationVerify(email, code).then(function (r) {
      btn.disabled = false; btn.textContent = 'Verify & open app';
      if (r.available && r.verified) {
        var acct = C.getAccount(email);
        if (acct) { acct.verified = true; C.upsertAccount(acct); }
        showOk($('verifyOk'), 'Email verified.');
        goApp();
      } else if (r.available) {
        showError($('verifyError'), 'That code did not match. Check the email and try again.');
      } else {
        showError($('verifyError'), r.detail || 'Verification is not available yet — the backend verification endpoint is not ready. Your account stays unverified.');
      }
    });
  });

  /* ---------- Signup ---------- */
  $('signupForm').addEventListener('submit', function (e) {
    e.preventDefault();
    var f = e.target;
    var business = field(f, 'business').value.trim();
    var email = field(f, 'email').value.trim().toLowerCase();
    var password = field(f, 'password').value;
    showError($('signupError'), null);
    if (!business) return showError($('signupError'), 'Please enter your business name.');
    if (!C.validEmail(email)) return showError($('signupError'), 'Please enter a valid email address.');
    if (!password || password.length < 8) return showError($('signupError'), 'Password must be at least 8 characters.');
    if (C.getAccount(email)) return showError($('signupError'), 'An account with this email already exists. Try logging in instead.');
    var btn = f.querySelector('button[type="submit"]');
    btn.disabled = true; btn.textContent = 'Creating account…';
    var salt = C.randomHex(16);
    C.sha256Hex(salt + ':' + password).then(function (hash) {
      C.upsertAccount({ business: business, email: email, salt: salt, hash: hash, created: new Date().toISOString(), verified: false, authProvider: 'password' });
      C.setSessionEmail(email);
      btn.disabled = false; btn.textContent = 'Create account';
      refreshTopbar();
      openVerifyPanel(email);
    }).catch(function () {
      btn.disabled = false; btn.textContent = 'Create account';
      showError($('signupError'), 'This browser cannot create a secure account (secure hashing is unavailable). Try a recent browser version.');
    });
  });

  /* Sign-in lives on its own page (signin.html). There is no login
     form on this page. */

  /* ---------- Backend status on the home page ---------- */
  var statusEl = $('backendStatusLine');
  var modePill = $('modePill');
  function renderBackendStatus(s) {
    var aiText = s.aiStatus === 'on' ? 'AI drafting: on'
      : s.aiStatus === 'invalid' ? 'AI drafting: off — key invalid (provider rejected it)'
      : 'AI drafting: off (no key configured)';
    if (s.connected) {
      modePill.textContent = 'Backend: connected';
      modePill.className = 'pill mode-connected';
      statusEl.textContent = 'Backend: connected — finance and AI drafts use the server; invoices, expenses, and payroll stay in this browser. ' + aiText + '.';
    } else {
      modePill.textContent = 'Local mode';
      modePill.className = 'pill mode-local';
      statusEl.textContent = 'Local mode — data stays in this browser. ' + aiText + (s.error ? ' · ' + s.error : '');
    }
  }
  statusEl.textContent = 'Backend: checking…';
  C.checkBackend().then(renderBackendStatus);

  renderGoogleButton();
  refreshTopbar();
  showSignup();
})();
