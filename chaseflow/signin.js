/* ChaseFlow sign-in page — dedicated sign-in, separate from signup.
   Email/password (beta-local) + Continue with Google. */
(function () {
  'use strict';
  var C = window.ChaseFlowCommon;

  function $(id) { return document.getElementById(id); }
  function show(el, on) { el.hidden = !on; }
  function showError(el, msg) {
    if (!msg) { el.hidden = true; el.textContent = ''; return; }
    el.textContent = msg; el.hidden = false;
  }
  function field(f, n) { return f.elements.namedItem(n); }
  function goApp() { window.location.href = 'app.html'; }

  /* If already signed in, say so instead of showing the form again. */
  var sessionEmail = C.getSessionEmail();
  if (sessionEmail && C.getAccount(sessionEmail)) {
    show($('alreadySignedIn'), true);
    show($('signinBox'), false);
    $('alreadyEmail').textContent = sessionEmail;
  }
  $('switchAccountBtn').addEventListener('click', function () {
    C.setSessionEmail(null);
    show($('alreadySignedIn'), false);
    show($('signinBox'), true);
    renderGoogleButton();
  });

  /* ---------- Google sign-in ---------- */
  function renderGoogleButton() {
    var btn = $('googleSigninBtn');
    var note = $('googleSigninNote');
    if (!C.getGoogleClientId()) {
      btn.disabled = true;
      note.textContent = 'Google sign-in is not configured yet — add a Google OAuth Client ID in the app (Email screen, step 1) to enable it. Email sign-in below works now.';
      return;
    }
    btn.disabled = false;
    note.textContent = 'Sign in with your Google account — your email is verified by Google, so no code is needed.';
  }
  $('googleSigninBtn').addEventListener('click', function () {
    showError($('googleSigninError'), null);
    C.startGoogleSignIn(function (payload) {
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
      try { sessionStorage.removeItem('chaseflow_signed_out_v1'); } catch (e) { /* ignore */ }
      goApp();
    }, function (msg) {
      showError($('googleSigninError'), msg);
    });
  });
  renderGoogleButton();

  /* ---------- Email / password sign-in ---------- */
  $('loginForm').addEventListener('submit', function (e) {
    e.preventDefault();
    var f = e.target;
    var email = field(f, 'email').value.trim().toLowerCase();
    var password = field(f, 'password').value;
    showError($('loginError'), null);
    if (!C.validEmail(email)) return showError($('loginError'), 'Please enter a valid email address.');
    if (!password) return showError($('loginError'), 'Please enter your password.');
    var account = C.getAccount(email);
    if (!account) return showError($('loginError'), 'No account with this email. Create one first — it takes a minute.');
    if (account.authProvider === 'google' && !account.hash) {
      return showError($('loginError'), 'This account was created with Google. Use “Continue with Google” above to sign in.');
    }
    var btn = f.querySelector('button[type="submit"]');
    btn.disabled = true; btn.textContent = 'Signing in…';
    C.sha256Hex(account.salt + ':' + password).then(function (hash) {
      if (hash !== account.hash) {
        btn.disabled = false; btn.textContent = 'Sign in & open app';
        return showError($('loginError'), 'Wrong password. Please try again.');
      }
      C.setSessionEmail(email);
      try { sessionStorage.removeItem('chaseflow_signed_out_v1'); } catch (e) { /* ignore */ }
      goApp();
    }).catch(function () {
      btn.disabled = false; btn.textContent = 'Sign in & open app';
      showError($('loginError'), 'This browser cannot verify your password (secure hashing is unavailable). Try a recent browser version.');
    });
  });
})();
