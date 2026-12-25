// ============================================================================
// profile/profile-account.js — account modal (login / register / recovery /
// change username-password-email / logout), first run (name-prompt), profile
// photo change, welcome popups (normal and Founder), _onSessionReady (sync on
// session restore) and _updateProfileBtnLabel.
//
// Classic <script>s sharing one global scope, loaded in order in play/index.html.
// ============================================================================

// ── ACCOUNT MODAL ────────────────────────────────────────────────────────────
(function () {
  const btn   = document.getElementById('profile-account-btn');
  const modal = document.getElementById('account-modal');
  const close = document.getElementById('account-modal-close');
  const login = document.getElementById('account-modal-login');
  const reg   = document.getElementById('account-modal-register');
  if (!modal) return;

  const viewMain           = document.getElementById('account-view-main');
  const viewLogin          = document.getElementById('account-view-login');
  const viewRegister       = document.getElementById('account-view-register');
  const viewLoading        = document.getElementById('account-view-loading');
  const viewVerify         = document.getElementById('account-view-verify');
  const viewWelcome        = document.getElementById('account-view-welcome');
  const viewLoggedIn       = document.getElementById('account-view-loggedin');
  const viewChangePass     = document.getElementById('account-view-change-pass');
  const viewChangePassOk   = document.getElementById('account-view-change-pass-ok');
  const viewChangeEmail    = document.getElementById('account-view-change-email');
  const viewChangeEmailSent  = document.getElementById('account-view-change-email-sent');
  const viewLogoutConfirm    = document.getElementById('account-view-logout-confirm');
  const viewForgot           = document.getElementById('account-view-forgot');
  const viewForgotCode       = document.getElementById('account-view-forgot-code');
  const viewChangeUsername        = document.getElementById('account-view-change-username');
  const viewChangeUsernameConfirm = document.getElementById('account-view-change-username-confirm');
  const viewChangeUsernameOk      = document.getElementById('account-view-change-username-ok');

  const allViews = [viewMain, viewLogin, viewRegister, viewLoading, viewVerify, viewWelcome,
                    viewLoggedIn, viewChangePass, viewChangePassOk, viewChangeEmail, viewChangeEmailSent, viewLogoutConfirm,
                    viewForgot, viewForgotCode, viewChangeUsername, viewChangeUsernameConfirm, viewChangeUsernameOk];

  const box = modal.querySelector('.account-modal-box');
  let currentView = null;

  const noCloseViews = new Set([viewLoading, viewWelcome, viewChangeEmailSent]);
  // backMap: X button goes to parent view; null = close modal
  const backMap = new Map([
    [viewMain,            null],
    [viewLoggedIn,        null],
    [viewLogin,           viewMain],
    [viewRegister,        viewMain],
    [viewChangePass,      viewLoggedIn],
    [viewChangePassOk,    viewLoggedIn],
    [viewChangeEmail,     viewLoggedIn],
    [viewLogoutConfirm,   viewLoggedIn],
    [viewChangeUsername,        viewLoggedIn],
    [viewChangeUsernameConfirm, viewChangeUsername],
    [viewChangeUsernameOk,      viewLoggedIn],
    [viewForgot,          viewLogin],
    [viewForgotCode,      viewForgot],
  ]);

  function showView(v) {
    allViews.forEach(el => { if (el) el.style.display = 'none'; });
    if (v) v.style.display = 'flex';
    currentView = v;
    if (box) {
      const forceHideClose = v === viewChangePass && !!window._isPasswordReset;
      box.classList.toggle('hide-close', noCloseViews.has(v) || forceHideClose);
      box.style.animation = 'none'; box.offsetWidth; box.style.animation = '';
    }
  }
  function isLoggedIn() {
    return !!(window._accountLoggedIn || document.body.classList.contains('account-logged'));
  }
  function openModal() {
    if (isLoggedIn()) {
      const nameEl = document.getElementById('account-linked-name');
      if (nameEl) nameEl.textContent = (window._sbProfile?.username) || localStorage.getItem('playerName') || '';
      showView(viewLoggedIn || document.getElementById('account-view-loggedin'));
    } else {
      showView(viewMain);
    }
    modal.classList.add('open');
  }
  function closeModal() { modal.classList.remove('open'); }

  // Exposed so the name-prompt can open the modal straight to login or register
  window.openAccountModal = function (startView) {
    if (startView === 'login')    { showView(viewLogin);    modal.classList.add('open'); return; }
    if (startView === 'register') { showView(viewRegister); modal.classList.add('open'); return; }
    openModal();
  };

  // Exposed so sb.js can open the "new password" view after a recovery
  // (PASSWORD_RECOVERY event), reusing the real showView pipeline (animation, hidden X, etc.)
  window._openRecoveryChangePassView = function () {
    ['chpass-current','chpass-new','chpass-confirm'].forEach(id => {
      const el = document.getElementById(id); if (el) { el.value = ''; el.classList.remove('input-error'); }
    });
    document.querySelectorAll('[id^="chpass-err"]').forEach(el => { el.textContent = ''; });
    const strengthWrap = document.getElementById('chpass-strength-wrap');
    if (strengthWrap) strengthWrap.style.display = 'none';
    const currentWrap = document.getElementById('chpass-current-wrap');
    if (currentWrap) currentWrap.style.display = 'none';
    window._isPasswordReset = true;
    showView(viewChangePass);
    modal.classList.add('open');
  };

  if (!btn) return;
  btn.addEventListener('click', () => { sfxCheck.currentTime = 0; sfxPlay(sfxCheck); openModal(); });
  close.addEventListener('click', () => {
    sfxCheck.currentTime = 0; sfxPlay(sfxCheck);
    const back = backMap.get(currentView);
    if (back === undefined || back === null) closeModal();
    else showView(back);
  });

  login?.addEventListener('click', () => { sfxCheck.currentTime = 0; sfxPlay(sfxCheck); showView(viewLogin); });
  reg?.addEventListener('click',   () => { sfxCheck.currentTime = 0; sfxPlay(sfxCheck); showView(viewRegister); });

  document.getElementById('reg-verify-ok')?.addEventListener('click', () => {
    sfxCheck.currentTime = 0; sfxPlay(sfxCheck);
    if (_pendingLoginFill) {
      const userEl = document.getElementById('login-user');
      const passEl = document.getElementById('login-pass');
      if (userEl) userEl.value = _pendingLoginFill.username;
      if (passEl) passEl.value = _pendingLoginFill.password;
      const errU = document.getElementById('login-err-user');
      const errP = document.getElementById('login-err-pass');
      if (errU) errU.textContent = '';
      if (errP) errP.textContent = '';
      _pendingLoginFill = null;
    }
    showView(viewLogin);
  });

  document.getElementById('login-forgot-btn')?.addEventListener('click', () => {
    sfxCheck.currentTime = 0; sfxPlay(sfxCheck);
    const userEl = document.getElementById('forgot-user');
    if (userEl) userEl.value = document.getElementById('login-user')?.value || '';
    const errEl = document.getElementById('forgot-err-user');
    if (errEl) errEl.textContent = '';
    showView(viewForgot);
  });

  document.getElementById('forgot-back')?.addEventListener('click', () => {
    sfxCheck.currentTime = 0; sfxPlay(sfxCheck);
    showView(viewLogin);
  });

  // Username being recovered — the email itself never reaches the browser
  // (account-auth resolves it server-side, see sbResetPassword in js/sb.js).
  let _forgotUser = null;
  function _authErrText(code) {
    const en = typeof window.getLang === 'function' && window.getLang() === 'en';
    if (code === '__too_many__') return en ? 'Too many attempts. Try again in 15 minutes.' : 'Demasiados intentos. Intenta de nuevo en 15 minutos.';
    if (code === '__no_email__') return en ? "This account has no email to send the code to." : 'Esta cuenta no tiene un correo al que enviar el código.';
    return null;
  }
  let _forgotResendCooldown = false;

  document.getElementById('forgot-submit')?.addEventListener('click', async () => {
    const userEl = document.getElementById('forgot-user');
    const errEl  = document.getElementById('forgot-err-user');
    const username = userEl?.value.trim() || '';
    if (!username) { if (errEl) errEl.textContent = t('account.errLoginUser') || 'Ingresa tu usuario.'; return; }
    sfxCheck.currentTime = 0; sfxPlay(sfxCheck);
    showView(viewLoading);
    try {
      await window.sbResetPassword(username);
      _forgotUser = username;
      const codeEl = document.getElementById('forgot-code');
      const codeErrEl = document.getElementById('forgot-err-code');
      if (codeEl) codeEl.value = '';
      if (codeErrEl) codeErrEl.textContent = '';
      showView(viewForgotCode);
    } catch(e) {
      showView(viewForgot);
      if (errEl) errEl.textContent = e.message === '__user_not_found__'
        ? (t('account.errUserNotFound') || 'Este usuario no existe.')
        : (_authErrText(e.message) || 'Error al enviar el correo.');
    }
  });

  document.getElementById('forgot-code')?.addEventListener('input', (e) => {
    e.target.value = e.target.value.replace(/\D/g, '').slice(0, 6);
  });

  document.getElementById('forgot-code-back')?.addEventListener('click', () => {
    sfxCheck.currentTime = 0; sfxPlay(sfxCheck);
    showView(viewForgot);
  });

  document.getElementById('forgot-code-submit')?.addEventListener('click', async () => {
    const codeEl = document.getElementById('forgot-code');
    const errEl  = document.getElementById('forgot-err-code');
    const code = codeEl?.value.trim() || '';
    if (!_forgotUser) { showView(viewForgot); return; }
    if (!/^\d{6}$/.test(code)) {
      if (errEl) errEl.textContent = t('account.errCodeInvalid') || 'Ingresa el código de 6 dígitos.';
      return;
    }
    sfxCheck.currentTime = 0; sfxPlay(sfxCheck);
    if (errEl) errEl.textContent = '';
    showView(viewLoading);
    try {
      await window.sbVerifyResetCode(_forgotUser, code);
      localStorage.setItem('_pendingPasswordReset', '1');
      _forgotUser = null;
      // The session comes from setSession (no PASSWORD_RECOVERY event), so
      // the new-password view is opened here directly.
      window._openRecoveryChangePassView();
    } catch(e) {
      showView(viewForgotCode);
      if (errEl) errEl.textContent = _authErrText(e.message) || t('account.errCodeInvalid') || 'Código inválido o expirado.';
    }
  });

  document.getElementById('forgot-code-resend')?.addEventListener('click', async () => {
    const resendBtn = document.getElementById('forgot-code-resend');
    if (_forgotResendCooldown || !_forgotUser) return;
    sfxCheck.currentTime = 0; sfxPlay(sfxCheck);
    _forgotResendCooldown = true;
    try {
      await window.sbResetPassword(_forgotUser);
      const errEl = document.getElementById('forgot-err-code');
      if (errEl) { errEl.classList.add('account-error-ok'); errEl.textContent = t('account.codeResent') || 'Código reenviado.'; }
    } catch(e) { /* silent: doesn't block the flow */ }
    if (resendBtn) resendBtn.classList.add('disabled');
    setTimeout(() => {
      _forgotResendCooldown = false;
      if (resendBtn) resendBtn.classList.remove('disabled');
      const errEl = document.getElementById('forgot-err-code');
      if (errEl) { errEl.classList.remove('account-error-ok'); errEl.textContent = ''; }
    }, 20000);
  });

  document.getElementById('login-welcome-ok')?.addEventListener('click', () => {
    sfxCheck.currentTime = 0; sfxPlay(sfxCheck);
    closeModal();
    // Manual login (not session restore on reload, that goes through
    // _onSessionReady): if the account already qualified before (founder with at
    // least 1 COMPLETE Gira Mundial — campaigns_completed — or at least 1
    // GloboReto — gq_streak_count), show it as soon as this modal closes onto
    // the menu — same rule as _onSessionReady.
    const p = window._sbProfile;
    if (p && p.is_founder && !p.founder_popup_seen && ((p.campaigns_completed || 0) > 0 || (p.gq_streak_count || 0) > 0)) {
      setTimeout(() => { if (typeof window.showFounderWelcomePopup === 'function') window.showFounderWelcomePopup(); }, 500);
    }
  });

  ['login-user','login-pass'].forEach(id => {
    document.getElementById(id)?.addEventListener('keydown', e => {
      if (e.key === 'Enter') document.getElementById('login-submit')?.click();
    });
  });
  document.getElementById('login-submit')?.addEventListener('click', () => {
    const userEl  = document.getElementById('login-user');
    const passEl  = document.getElementById('login-pass');
    const errU    = document.getElementById('login-err-user');
    const errP    = document.getElementById('login-err-pass');

    let ok = true;
    const setErr = (input, el, msg) => {
      el.textContent = msg;
      input.classList.toggle('input-error', !!msg);
      if (msg) ok = false;
    };

    const uVal = userEl.value.trim();
    if (!uVal) {
      setErr(userEl, errU, t('account.errLoginUser'));
    } else if (!/^[a-zA-Z0-9]{4,12}$/.test(uVal)) {
      setErr(userEl, errU, t('account.errLoginUserInvalid'));
    } else {
      setErr(userEl, errU, '');
    }

    const pVal = passEl.value;
    if (pVal.length < 6) setErr(passEl, errP, t('account.errPassShort'));
    else setErr(passEl, errP, '');

    if (ok) {
      sfxCheck.currentTime = 0; sfxPlay(sfxCheck);
      showView(viewLoading);
      (typeof window.withConnTimeout === 'function' ? window.withConnTimeout(window.sbLogin(uVal, pVal), 6000) : window.sbLogin(uVal, pVal))
        .then(async data => {
          if (!data) { showView(viewLogin); return; } // timeout: connection-error bubble already shown
          window._accountLoggedIn = true;
          window._sbUserId = data.user.id;
          document.body.classList.add('account-logged');
          if (typeof window.sbClaimAnonymousEvents === 'function') window.sbClaimAnonymousEvents();
          try {
            await syncLocalDataToAccount(data.user.id);
            const profile = await window.sbGetProfile(data.user.id);
            window._sbProfile = profile;
            if (profile.username) localStorage.setItem('playerName', profile.username);
            if (profile.avatar_url) {
              localStorage.setItem('profilePhoto', profile.avatar_url);
              applyStoredProfilePic();
            }
            syncHsFromProfile(profile);   // local hs ← max(local, supabase)
            clearLocalScores();           // only avgs/playcount → 0
            if (typeof window.refreshProfileStats === 'function') window.refreshProfileStats();
            if (typeof window.gqRefreshMenuStreakBadge === 'function') window.gqRefreshMenuStreakBadge();
            _ensureCountryCode(profile);
            if (typeof _updateProfileBtnLabel === 'function') _updateProfileBtnLabel();
            if (typeof loadFriends === 'function') loadFriends();
            if (typeof window.sbUpdateLastActive === 'function') window.sbUpdateLastActive(data.user.id).catch(() => {});
            // Listen for versus invites in realtime.
            // Session guard DISABLED (see same note in sb.js) — the account
            // must work on several devices at once.
            if (typeof window._vsStartListening === 'function') window._vsStartListening();
            if (window.LB && typeof window.LB.listenForInvites === 'function') {
              window.LB.listenForInvites(p => { if (typeof window.showLobbyIncomingInvite === 'function') window.showLobbyIncomingInvite(p); });
            }
            setTimeout(() => { if (typeof window.refreshVersusBell === 'function') window.refreshVersusBell(); }, 600);
            // Heartbeat: refresh last_active every 45s while logged in
            clearInterval(window._presenceHeartbeat);
            window._presenceHeartbeat = setInterval(() => {
              if (window._sbUserId && typeof window.sbUpdateLastActive === 'function')
                window.sbUpdateLastActive(window._sbUserId).catch(() => {});
            }, 45000);
            const displayName = profile.username || uVal;
            const nameEl   = document.getElementById('account-welcome-name');
            const prefixEl = document.getElementById('account-welcome-prefix');
            const descEl   = document.getElementById('account-welcome-desc');
            if (prefixEl) prefixEl.textContent = t('account.welcomePrefix');
            if (nameEl)   nameEl.textContent   = displayName;
            if (descEl)   descEl.innerHTML     = t('account.welcomeDesc');
          } catch(e) {}
          showView(viewWelcome);
        })
        .catch(err => {
          showView(viewLogin);
          const errU = document.getElementById('login-err-user');
          const errP = document.getElementById('login-err-pass');
          const userEl = document.getElementById('login-user');
          const passEl = document.getElementById('login-pass');
          if (err.message === '__user_not_found__') {
            if (errU) errU.textContent = t('account.errUserNotFound');
            if (userEl) userEl.classList.add('input-error');
          } else if (err.message === '__too_many__') {
            if (errP) errP.textContent = _authErrText('__too_many__');
          } else {
            if (errP) errP.textContent = t('account.errWrongPass');
            if (passEl) passEl.classList.add('input-error');
          }
        });
    }
  });

  // Password == username + trivial variation (e.g. "mateo" / "Mateo01") should
  // never rate above "weak", no matter how many length/digit/uppercase points
  // it scores — the username is public anyway (Rankings, Friends, etc.), so a
  // simple suffix adds no real security. It's enough that the password CONTAINS
  // the full username (case-normalized) to count as insecure; variations that
  // don't include the whole username (anagrams, different words, etc.) don't
  // trip this rule. A 1-2 char username doesn't count (too short to matter).
  function _passContainsUsername(pass, username) {
    if (!pass || !username || username.length < 3) return false;
    return pass.toLowerCase().includes(username.toLowerCase());
  }

  document.getElementById('reg-pass')?.addEventListener('input', function () {
    const wrap  = document.getElementById('pass-strength-wrap');
    const fill  = document.getElementById('pass-strength-fill');
    const label = document.getElementById('pass-strength-label');
    const v = this.value;
    if (!v) { wrap.style.display = 'none'; return; }
    wrap.style.display = 'flex';
    let score = 0;
    if (v.length >= 8)  score++;
    if (v.length >= 12) score++;
    if (/[A-Z]/.test(v) && /[a-z]/.test(v)) score++;
    if (/[0-9]/.test(v)) score++;
    if (/[^a-zA-Z0-9]/.test(v)) score++;
    // Penalize common passwords, repeats and sequences
    const commonPasswords = ['123456','1234567','12345678','123456789','password','contraseña','111111','000000','qwerty','abc123','654321','987654','112233','123123','aaaaaa','888888','666666','999999','pass123'];
    const isCommon    = commonPasswords.includes(v.toLowerCase());
    const isRepeating = /^(.)\1+$/.test(v);
    const isSequential = /^(0123|1234|2345|3456|4567|5678|6789|abcd|bcde|cdef|qwer|asdf|zxcv)/i.test(v);
    const usernameEl = document.getElementById('reg-username');
    const hasUsername = _passContainsUsername(v, usernameEl ? usernameEl.value.trim() : '');
    if (isCommon || isRepeating || isSequential || hasUsername) score = 0;
    if (score <= 1)      { fill.style.width = '33%';  fill.style.background = '#e74c3c'; label.style.color = '#e74c3c'; label.textContent = t('account.passWeak'); }
    else if (score <= 3) { fill.style.width = '66%';  fill.style.background = '#f39c12'; label.style.color = '#c87800'; label.textContent = t('account.passMedium'); }
    else                 { fill.style.width = '100%'; fill.style.background = '#2bd14b'; label.style.color = '#1a7a30'; label.textContent = t('account.passStrong'); }
  });
  // If the username is typed AFTER the password, the meter was computed with
  // the old (empty) username — re-evaluate the password when the username
  // changes too.
  document.getElementById('reg-username')?.addEventListener('input', () => {
    document.getElementById('reg-pass')?.dispatchEvent(new Event('input'));
  });

  // Just-registered credentials, to prefill the login as soon as the email is
  // confirmed (see reg-submit below and reg-verify-ok above) — in memory only,
  // never localStorage.
  let _pendingLoginFill = null;

  document.getElementById('reg-submit')?.addEventListener('click', () => {
    const username = document.getElementById('reg-username');
    const email    = document.getElementById('reg-email');
    const pass     = document.getElementById('reg-pass');
    const pass2    = document.getElementById('reg-pass2');
    const errU  = document.getElementById('reg-err-username');
    const errE  = document.getElementById('reg-err-email');
    const errP  = document.getElementById('reg-err-pass');
    const errP2 = document.getElementById('reg-err-pass2');

    let ok = true;
    const setErr = (input, el, msg) => {
      el.textContent = msg;
      input.classList.toggle('input-error', !!msg);
      if (msg) ok = false;
    };

    const uVal = username.value.trim();
    if (uVal.length < 4 || uVal.length > 12)
      setErr(username, errU, t('account.errUserChars'));
    else if (!/^[a-zA-Z0-9]+$/.test(uVal))
      setErr(username, errU, t('account.errUserInvalid'));
    else if (typeof window.containsBadWord === 'function' && window.containsBadWord(uVal))
      setErr(username, errU, t('account.errUserBadWord'));
    else setErr(username, errU, '');

    const eVal = email.value.trim();
    if (!/^[a-zA-Z0-9_%+-]+(\.[a-zA-Z0-9_%+-]+)*@[a-zA-Z0-9](?:[a-zA-Z0-9-]*[a-zA-Z0-9])?(?:\.[a-zA-Z0-9](?:[a-zA-Z0-9-]*[a-zA-Z0-9])?)*\.(com|net|edu|org|io|co|es|mx|ar|uk|de|fr|br|ca|jp|au)(\.[a-z]{2})?$/i.test(eVal))
      setErr(email, errE, t('account.errEmailInvalid'));
    else setErr(email, errE, '');

    const pVal = pass.value;
    if (pVal.length < 6)
      setErr(pass, errP, t('account.errPassShort'));
    else if (_passContainsUsername(pVal, uVal))
      setErr(pass, errP, t('account.errPassContainsUser'));
    else setErr(pass, errP, '');

    const p2Val = pass2.value;
    if (p2Val !== pVal)
      setErr(pass2, errP2, t('account.errPassMismatch'));
    else setErr(pass2, errP2, '');

    if (ok) {
      sfxCheck.currentTime = 0; sfxPlay(sfxCheck);
      showView(viewLoading);
      const _regUsername = document.getElementById('reg-username').value.trim();
      const _regPassword = document.getElementById('reg-pass').value;
      // Stored to prefill the login once the email is confirmed (see
      // reg-verify-ok below) — so they don't retype what they wrote seconds
      // ago. In memory only, never localStorage, cleared after one use.
      _pendingLoginFill = { username: _regUsername, password: _regPassword };
      const _regPromise = window.sbRegister(_regUsername, document.getElementById('reg-email').value.trim(), _regPassword);
      // 18s instead of the usual 6s: signUp() isn't a simple query, it fires
      // the trigger that creates the profile AND sends the verification email —
      // with slow SMTP that often took over 6s and the timeout showed "couldn't
      // connect" even though the account was created fine server-side (left
      // orphaned: created in Supabase but the player never saw the verify-email
      // screen).
      (typeof window.withConnTimeout === 'function' ? window.withConnTimeout(_regPromise, 18000) : _regPromise)
       .then(result => { if (result) showView(viewVerify); else showView(viewRegister); }) // undefined = timeout, bubble already shown
       .catch(err => {
         showView(viewRegister);
         const errU = document.getElementById('reg-err-username');
         if (errU) errU.textContent = err.message;
       });
    }
  });

  // ── Logged-in view: action buttons ────────────────────────────────────────
  document.getElementById('account-go-change-pass')?.addEventListener('click', () => {
    sfxCheck.currentTime = 0; sfxPlay(sfxCheck);
    ['chpass-current','chpass-new','chpass-confirm'].forEach(id => { const el = document.getElementById(id); if (el) { el.value = ''; el.classList.remove('input-error'); } });
    const wrap = document.getElementById('chpass-strength-wrap');
    if (wrap) wrap.style.display = 'none';
    const currentWrap = document.getElementById('chpass-current-wrap');
    if (currentWrap) currentWrap.style.display = '';
    window._isPasswordReset = false;
    ['chpass-err-current','chpass-err-new','chpass-err-confirm'].forEach(id => { const el = document.getElementById(id); if (el) el.textContent = ''; });
    showView(viewChangePass);
  });

  // ── Change username (once every 30 days, see RPC change_username) ──────────
  let _pendingNewUsername = null;

  function _usernameCooldownRemainingMs() {
    const changedAt = window._sbProfile?.username_changed_at;
    if (!changedAt) return 0;
    const nextEligible = new Date(changedAt).getTime() + 30 * 24 * 60 * 60 * 1000;
    return Math.max(0, nextEligible - Date.now());
  }

  document.getElementById('account-go-change-username')?.addEventListener('click', () => {
    sfxCheck.currentTime = 0; sfxPlay(sfxCheck);
    const inp = document.getElementById('chusername-new');
    const err = document.getElementById('chusername-err');
    if (inp) { inp.value = ''; inp.classList.remove('input-error'); }
    const remainingMs = _usernameCooldownRemainingMs();
    if (remainingMs > 0) {
      const days = Math.ceil(remainingMs / (24 * 60 * 60 * 1000));
      if (err) err.textContent = tn('account.errUsernameCooldown', days);
      if (inp) inp.disabled = true;
      const submitBtn = document.getElementById('chusername-submit');
      if (submitBtn) submitBtn.classList.add('disabled');
    } else {
      if (err) err.textContent = '';
      if (inp) inp.disabled = false;
      const submitBtn = document.getElementById('chusername-submit');
      if (submitBtn) submitBtn.classList.remove('disabled');
    }
    showView(viewChangeUsername);
  });

  document.getElementById('chusername-submit')?.addEventListener('click', () => {
    if (_usernameCooldownRemainingMs() > 0) return;
    const inp = document.getElementById('chusername-new');
    const err = document.getElementById('chusername-err');
    const uVal = inp?.value.trim() || '';
    const setErr = (msg) => { if (err) err.textContent = msg; inp?.classList.toggle('input-error', !!msg); };
    if (uVal.length < 4 || uVal.length > 12) { setErr(t('account.errUserChars')); return; }
    if (!/^[a-zA-Z0-9]+$/.test(uVal)) { setErr(t('account.errUserInvalid')); return; }
    if (typeof window.containsBadWord === 'function' && window.containsBadWord(uVal)) { setErr(t('account.errUserBadWord')); return; }
    if (uVal === (window._sbProfile?.username || '')) { setErr(t('account.errSameUsername')); return; }
    setErr('');
    sfxCheck.currentTime = 0; sfxPlay(sfxCheck);
    _pendingNewUsername = uVal;
    const descEl = document.getElementById('account-change-username-confirm-desc');
    if (descEl) descEl.textContent = t('account.changeUsernameConfirmDesc', { name: uVal });
    showView(viewChangeUsernameConfirm);
  });

  document.getElementById('chusername-confirm-no')?.addEventListener('click', () => {
    sfxCheck.currentTime = 0; sfxPlay(sfxCheck);
    showView(viewChangeUsername);
  });

  document.getElementById('chusername-confirm-yes')?.addEventListener('click', () => {
    if (!_pendingNewUsername) return;
    sfxCheck.currentTime = 0; sfxPlay(sfxCheck);
    showView(viewLoading);
    const newName = _pendingNewUsername;
    window.sbChangeUsername(newName)
      .then((changedAt) => {
        _pendingNewUsername = null;
        if (window._sbProfile) {
          window._sbProfile.username = newName;
          window._sbProfile.username_changed_at = changedAt || new Date().toISOString();
        }
        localStorage.setItem('playerName', newName);
        const nameEl = document.getElementById('loading-player-name');
        if (nameEl) nameEl.textContent = newName;
        const linkedNameEl = document.getElementById('account-linked-name');
        if (linkedNameEl) linkedNameEl.textContent = newName;
        if (typeof window._updateProfileBtnLabel === 'function') window._updateProfileBtnLabel();
        if (typeof window.refreshProfileStats === 'function') window.refreshProfileStats();
        const okDescEl = document.getElementById('account-change-username-ok-desc');
        if (okDescEl) okDescEl.textContent = t('account.changeUsernameOkDesc', { name: newName });
        showView(viewChangeUsernameOk);
      })
      .catch(err => {
        showView(viewChangeUsername);
        const errEl = document.getElementById('chusername-err');
        const msg = err.message || '';
        let friendly = t('account.errGeneric') || 'Ocurrió un error. Intenta de nuevo.';
        if (msg.startsWith('__cooldown_active__')) {
          const iso = msg.split(':').slice(1).join(':');
          const days = Math.max(1, Math.ceil((new Date(iso).getTime() - Date.now()) / (24 * 60 * 60 * 1000)));
          friendly = tn('account.errUsernameCooldown', days);
          if (window._sbProfile) window._sbProfile.username_changed_at = new Date(new Date(iso).getTime() - 30 * 24 * 60 * 60 * 1000).toISOString();
          const inp = document.getElementById('chusername-new');
          if (inp) inp.disabled = true;
          document.getElementById('chusername-submit')?.classList.add('disabled');
        } else if (msg === '__username_taken__') {
          friendly = t('account.errUserTaken') || 'Ese nombre de usuario ya está en uso.';
        } else if (msg === '__same_username__') {
          friendly = t('account.errSameUsername');
        } else if (msg === '__invalid_username__') {
          friendly = t('account.errUserInvalid');
        }
        if (errEl) errEl.textContent = friendly;
      });
  });

  document.getElementById('chusername-ok-close')?.addEventListener('click', () => {
    sfxCheck.currentTime = 0; sfxPlay(sfxCheck);
    showView(viewLoggedIn);
  });

  document.getElementById('account-go-change-email')?.addEventListener('click', () => {
    sfxCheck.currentTime = 0; sfxPlay(sfxCheck);
    const inp = document.getElementById('chemail-new');
    if (inp) inp.value = '';
    const err = document.getElementById('chemail-err');
    if (err) err.textContent = '';
    showView(viewChangeEmail);
  });

  document.getElementById('account-logout-btn')?.addEventListener('click', () => {
    sfxCheck.currentTime = 0; sfxPlay(sfxCheck);
    showView(viewLogoutConfirm || document.getElementById('account-view-logout-confirm'));
  });

  document.getElementById('account-logout-cancel')?.addEventListener('click', () => {
    sfxCheck.currentTime = 0; sfxPlay(sfxCheck);
    showView(viewLoggedIn || document.getElementById('account-view-loggedin'));
  });

  async function _doLogout() {
    if (window._sbUserId) window.sbSetPlaying(window._sbUserId, false).catch(() => {});
    if (window._sbUserId && typeof window.sbSetPlayingMode === 'function') window.sbSetPlayingMode(window._sbUserId, null).catch(() => {});
    if (window.LB?.getId?.()) { try { await window.LB.leave(); } catch (e) {} }
    window.sbStopSessionGuard?.();
    window.sbStopTop1Watch?.();
    localStorage.removeItem('_sbSessionToken');
    if (_friendRealtimeChannel)  { window.sb.removeChannel(_friendRealtimeChannel);  _friendRealtimeChannel = null; }
    if (_friendshipsChannel)     { window.sb.removeChannel(_friendshipsChannel);     _friendshipsChannel = null; _friendshipsLive = false; }
    await window.sbLogout?.();
    window._accountLoggedIn = false;
    window._sbUserId = null;
    window._sbProfile = null;
    document.body.classList.remove('account-logged');
    localStorage.removeItem('profilePhoto');
    applyStoredProfilePic();
    // Customization (frame/card/panel/cell): _applyFounderFrame falls back to
    // this local cache when no profile is logged in — without clearing it here,
    // a guest playing after logout kept seeing the previous account's frame,
    // leaderboard card and panel.
    localStorage.removeItem('cust_frame_code');
    localStorage.removeItem('cust_card_code');
    localStorage.removeItem('cust_panel_code');
    localStorage.removeItem('cust_cell_code');
    if (typeof window._applyFounderFrame === 'function') window._applyFounderFrame();
    // GlobeQuiz guest streak + visitor_id: without resetting them here, the
    // next person who plays as a guest on this device (without logging in)
    // inherits the streak and visitor_id of the account that just left, mixing
    // their history with someone else's.
    localStorage.removeItem('gq_streak_count');
    localStorage.removeItem('gq_streak_last_date');
    window.Analytics?.resetVisitorId?.();
    if (typeof window.gqRefreshMenuStreakBadge === 'function') window.gqRefreshMenuStreakBadge();
    clearLocalScores(true);
    // clearLocalScores only clears localStorage — the `highscore` /
    // `monumentsHighscore` variables are read from there ONCE on page load and
    // then live only in memory. Without this reset, playing as a guest right
    // after logout (no reload) left the Cities/Monuments splash showing the
    // previous account's record, and the end-of-game "new record" comparison
    // ran against that old value instead of 0.
    if (typeof highscore !== 'undefined') {
      highscore = 0;
      if (typeof highscoreEl !== 'undefined' && highscoreEl) highscoreEl.textContent = '0';
      if (typeof updateSplashHighscore === 'function') updateSplashHighscore();
    }
    if (typeof monumentsHighscore !== 'undefined') monumentsHighscore = 0;
    if (typeof window.refreshProfileStats === 'function') window.refreshProfileStats();
    _updateProfileBtnLabel();
  }

  // Forced logout: duplicate session on another device
  window._forceSessionLogout = async function() {
    if (!window._accountLoggedIn) return;
    if (typeof closeModal === 'function') closeModal();
    if (typeof window.showVersusToast === 'function')
      window.showVersusToast('Sesión iniciada en otro dispositivo. Cerrando sesión…');
    await _doLogout();
  };

  document.getElementById('account-logout-confirm')?.addEventListener('click', async () => {
    sfxCheck.currentTime = 0; sfxPlay(sfxCheck);
    closeModal();
    await _doLogout();
  });

  // ── Change password ──────────────────────────────────────────────────────
  document.getElementById('chpass-new')?.addEventListener('input', function () {
    const wrap  = document.getElementById('chpass-strength-wrap');
    const fill  = document.getElementById('chpass-strength-fill');
    const label = document.getElementById('chpass-strength-label');
    const v = this.value;
    if (!v) { wrap.style.display = 'none'; return; }
    wrap.style.display = 'flex';
    let score = 0;
    if (v.length >= 8)  score++;
    if (v.length >= 12) score++;
    if (/[A-Z]/.test(v) && /[a-z]/.test(v)) score++;
    if (/[0-9]/.test(v)) score++;
    if (/[^a-zA-Z0-9]/.test(v)) score++;
    const _common2 = ['123456','1234567','12345678','123456789','password','contraseña','111111','000000','qwerty','abc123','654321','987654','112233','123123','aaaaaa','888888','666666','999999','pass123'];
    const hasUsername2 = _passContainsUsername(v, window._sbProfile?.username || '');
    if (_common2.includes(v.toLowerCase()) || /^(.)\1+$/.test(v) || /^(0123|1234|2345|3456|4567|5678|6789|abcd|bcde|cdef|qwer|asdf|zxcv)/i.test(v) || hasUsername2) score = 0;
    if (score <= 1)      { fill.style.width = '33%';  fill.style.background = '#e74c3c'; label.style.color = '#e74c3c'; label.textContent = t('account.passWeak'); }
    else if (score <= 3) { fill.style.width = '66%';  fill.style.background = '#f39c12'; label.style.color = '#c87800'; label.textContent = t('account.passMedium'); }
    else                 { fill.style.width = '100%'; fill.style.background = '#2bd14b'; label.style.color = '#1a7a30'; label.textContent = t('account.passStrong'); }
  });

  document.getElementById('chpass-submit')?.addEventListener('click', () => {
    const curInp  = document.getElementById('chpass-current');
    const newInp  = document.getElementById('chpass-new');
    const conf    = document.getElementById('chpass-confirm');
    const errCur  = document.getElementById('chpass-err-current');
    const errNew  = document.getElementById('chpass-err-new');
    const errConf = document.getElementById('chpass-err-confirm');
    let ok = true;
    const setErr = (inp, el, msg) => { el.textContent = msg; inp.classList.toggle('input-error', !!msg); if (msg) ok = false; };
    const isReset = !!window._isPasswordReset;

    if (!isReset) {
      if (!curInp.value) setErr(curInp, errCur, t('account.errLoginUser'));
      else setErr(curInp, errCur, '');
    }

    if (newInp.value.length < 6) setErr(newInp, errNew, t('account.errPassShort'));
    else if (_passContainsUsername(newInp.value, window._sbProfile?.username || '')) setErr(newInp, errNew, t('account.errPassContainsUser'));
    else setErr(newInp, errNew, '');

    if (conf.value !== newInp.value) setErr(conf, errConf, t('account.errPassMismatch'));
    else setErr(conf, errConf, '');

    if (ok) {
      sfxCheck.currentTime = 0; sfxPlay(sfxCheck);
      showView(viewLoading);
      const doChange = () => window.sbChangePassword(newInp.value)
        .then(() => { window._isPasswordReset = false; localStorage.removeItem('_pendingPasswordReset'); showView(viewChangePassOk); })
        .catch(err => {
          showView(viewChangePass);
          if (errNew) errNew.textContent = err.message || t('account.errPassShort');
        });
      if (isReset) {
        doChange();
      } else {
        const username = (window._sbProfile?.username) || localStorage.getItem('playerName') || '';
        window.sbLogin(username, curInp.value)
          .then(doChange)
          .catch(err => {
            showView(viewChangePass);
            if (err.message === '__wrong_password__' || err.message === '__user_not_found__') {
              if (errCur) { errCur.textContent = t('account.errWrongPass'); curInp.classList.add('input-error'); }
            } else {
              if (errNew) errNew.textContent = err.message || t('account.errPassShort');
            }
          });
      }
    }
  });

  document.getElementById('chpass-ok-close')?.addEventListener('click', () => {
    sfxCheck.currentTime = 0; sfxPlay(sfxCheck);
    const nameEl = document.getElementById('account-linked-name');
    if (nameEl) nameEl.textContent = (window._sbProfile?.username) || localStorage.getItem('playerName') || '';
    showView(viewLoggedIn);
  });

  // ── Change email ─────────────────────────────────────────────────────────
  document.getElementById('chemail-submit')?.addEventListener('click', () => {
    const inp = document.getElementById('chemail-new');
    const err = document.getElementById('chemail-err');
    const eVal = inp.value.trim();
    if (!/^[a-zA-Z0-9_%+-]+(\.[a-zA-Z0-9_%+-]+)*@[a-zA-Z0-9](?:[a-zA-Z0-9-]*[a-zA-Z0-9])?(?:\.[a-zA-Z0-9](?:[a-zA-Z0-9-]*[a-zA-Z0-9])?)*\.(com|net|edu|org|io|co|es|mx|ar|uk|de|fr|br|ca|jp|au)(\.[a-z]{2})?$/i.test(eVal)) {
      err.textContent = t('account.errEmailInvalid');
      inp.classList.add('input-error');
      return;
    }
    err.textContent = '';
    inp.classList.remove('input-error');
    sfxCheck.currentTime = 0; sfxPlay(sfxCheck);
    showView(viewLoading);
    window.sbChangeEmail(eVal)
      .then(() => showView(viewChangeEmailSent))
      .catch(e => {
        showView(viewChangeEmail);
        if (err) err.textContent = e.message === '__same_email__'
          ? (t('account.errSameEmail') || 'Este correo es igual al actual.')
          : (e.message || t('account.errEmailInvalid'));
      });
  });

  document.getElementById('chemail-sent-ok')?.addEventListener('click', () => {
    sfxCheck.currentTime = 0; sfxPlay(sfxCheck);
    closeModal();
  });
})();

document.getElementById('loading-name-edit')?.addEventListener('click', () => {
  sfxCheck.currentTime = 0; sfxPlay(sfxCheck);
  const wrap  = document.getElementById('loading-name-wrap');
  const input = document.getElementById('loading-name-input');
  input.value = localStorage.getItem('playerName') || 'John';
  wrap.classList.add('editing');
  input.focus();
  input.select();
});

// Visual feedback when containsBadWord() rejects a name: red border + brief
// shake (reuses the lb-shake keyframe), without blocking editing — the input
// stays as it was, ready to be corrected.
function _flashBadWordInput(input) {
  if (!input) return;
  input.classList.remove('badword-flash');
  void input.offsetWidth;
  input.classList.add('badword-flash');
  setTimeout(() => input.classList.remove('badword-flash'), 500);
}

function confirmNameChange() {
  const wrap  = document.getElementById('loading-name-wrap');
  const input = document.getElementById('loading-name-input');
  const clean = input.value.trim().slice(0, 12);
  if (clean && typeof window.containsBadWord === 'function' && window.containsBadWord(clean)) {
    _flashBadWordInput(input);
    return;
  }
  if (clean) {
    localStorage.setItem('playerName', clean);
    const el = document.getElementById('loading-player-name');
    if (el) el.textContent = clean;
    maybeAutoAssignPic(clean);
    _updateProfileBtnLabel();
    // The cup no longer depends on the name width (it lives on the "played X
    // times" line, which doesn't change on rename) — no need to reposition it
    // here.
    const flagBadge = document.getElementById('profile-flag-badge');
    if (flagBadge && flagBadge.style.display !== 'none') {
      requestAnimationFrame(() => _centerBadgeWithText(wrap, flagBadge, 'after'));
    }
  }
  wrap.classList.remove('editing');
}

document.getElementById('loading-name-confirm')?.addEventListener('click', () => {
  sfxCheck.currentTime = 0; sfxPlay(sfxCheck);
  const c = document.getElementById('loading-name-confirm');
  c.classList.add('confirm-pressed');
  setTimeout(() => c.classList.remove('confirm-pressed'), 50);
  confirmNameChange();
});

document.getElementById('loading-name-input')?.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') { e.preventDefault(); confirmNameChange(); }
});

// Resize an image File to max 256×256 and return a compressed JPEG dataURL
function resizeImageFile(file, callback) {
  const img = new Image();
  const url = URL.createObjectURL(file);
  img.onload = () => {
    URL.revokeObjectURL(url);
    const MAX = 256;
    let w = img.width, h = img.height;
    if (w > h) { h = Math.round(h * MAX / w); w = MAX; }
    else        { w = Math.round(w * MAX / h); h = MAX; }
    const canvas = document.createElement('canvas');
    canvas.width = w; canvas.height = h;
    canvas.getContext('2d').drawImage(img, 0, 0, w, h);
    callback(canvas.toDataURL('image/jpeg', 0.82));
  };
  img.src = url;
}

// If the name contains "nuti" or any derivative (case-insensitive), auto-assign nutix.jpg
function maybeAutoAssignPic(nombre) {
  if (/nuti/i.test(nombre)) {
    localStorage.setItem('profilePhoto', 'images/profilepic/nutix.jpg');
    applyStoredProfilePic();
  }
}

// Apply the stored profile photo everywhere the player appears
function applyStoredProfilePic() {
  const src = window._sbProfile?.avatar_url || localStorage.getItem('profilePhoto') || 'images/profilepic/ppdefault.png';
  document.querySelectorAll('.loading-profile-pic:not(#loading-friend-pic)').forEach(el => { el.src = src; });
  const modalPic = document.getElementById('name-prompt-pic');
  if (modalPic) modalPic.src = src;
  const lbImg = document.querySelector('#lb-player .lb-avatar-img');
  if (lbImg) lbImg.src = src;
}
window.applyStoredProfilePic = applyStoredProfilePic;
applyStoredProfilePic();

// When the Supabase session is restored on reload: sync local data → account
async function _onSessionReady(userId) {
  if (!userId) return;
  // Reset is_playing in case it's stale (e.g. browser closed mid-game)
  if (typeof window.sbSetPlaying === 'function') window.sbSetPlaying(userId, false).catch(() => {});
  if (typeof window.sbSetPlayingMode === 'function') window.sbSetPlayingMode(userId, null).catch(() => {});
  try {
    await syncLocalDataToAccount(userId);
    const profile = await window.sbGetProfile(userId);
    window._sbProfile = profile;
    if (profile.username) localStorage.setItem('playerName', profile.username);
    if (profile.avatar_url) {
      localStorage.setItem('profilePhoto', profile.avatar_url);
      applyStoredProfilePic();
    }
    syncHsFromProfile(profile);  // local hs ← max(local, supabase) for in-game display
    clearLocalScores();          // only avgs/playcount
    if (typeof window.refreshProfileStats === 'function') window.refreshProfileStats();
    if (typeof window.gqRefreshMenuStreakBadge === 'function') window.gqRefreshMenuStreakBadge();
    _ensureCountryCode(profile);
    if (typeof loadFriends === 'function') loadFriends();  // populate the ingame bar with real friends
    _updateProfileBtnLabel();
    // Founder popup: does NOT fire on login alone — needs at least 1 COMPLETE
    // Gira Mundial played (campaigns_completed > 0) OR at least 1 GloboReto
    // played ever (gq_streak_count > 0 — set the first time updateStreak()
    // runs in js/globequiz.js, never reset back to 0). If the account already
    // qualified before (played before this popup existed), it shows here on
    // reaching the menu. With neither, it doesn't show here — eligibility
    // begins on finishing the first Gira Mundial (window._pendingFounderPopupCheck,
    // set in the campaign-complete branch of this file and consumed in
    // js/final.js) or the first GloboReto (checked in quitToMenu(), js/modes/
    // mapgame-core.js) and returning to the menu.
    // CrazyGames accounts skip that gate: they already played there, and
    // founder is only granted to them on logging in here (see
    // grant_founder_on_web in js/sb.js), so it shows right away.
    if (profile.is_founder && !profile.founder_popup_seen && ((profile.campaigns_completed || 0) > 0 || (profile.gq_streak_count || 0) > 0 || profile.crazygames_user_id)) {
      setTimeout(() => { if (typeof window.showFounderWelcomePopup === 'function') window.showFounderWelcomePopup(); }, 800);
    }
    // Top 1 popups: no campaigns_completed gate like Founder — is_top1 can
    // only ever be true because a score was already submitted, so there's
    // nothing to wait for. Mutually exclusive (never both at once, see the
    // recompute_top1 DB function clearing top1_lost_pending on promotion).
    if (profile.is_top1 && !profile.top1_popup_seen) {
      setTimeout(() => { if (typeof window.showTop1WelcomePopup === 'function') window.showTop1WelcomePopup(); }, 800);
    } else if (profile.top1_lost_pending) {
      setTimeout(() => { if (typeof window.showTop1LostPopup === 'function') window.showTop1LostPopup(); }, 800);
    }
    // Live watch: is_top1/top1_lost_pending can flip from ANOTHER player's
    // game at any moment this session is open, not just from this account's
    // own actions — see sbStartTop1Watch in js/sb.js.
    if (typeof window.sbStartTop1Watch === 'function') window.sbStartTop1Watch(userId);
  } catch(e) {}
  _subscribeFriendshipChanges(userId);
  _startSocialListPoll();
  if (typeof window._vsStartListening === 'function') window._vsStartListening();
  // Listen for room invites (friend push)
  if (window.LB && typeof window.LB.listenForInvites === 'function') {
    window.LB.listenForInvites(p => { if (typeof window.showLobbyIncomingInvite === 'function') window.showLobbyIncomingInvite(p); });
  }
  // On reload: close/transfer my waiting rooms from the previous session
  // (refresh = leave the room), and if I came in via an invite link, join.
  if (window.LB && typeof window.LB.cleanupMine === 'function') window.LB.cleanupMine();
  if (typeof window.tryPendingLobbyJoin === 'function') window.tryPendingLobbyJoin();
  setTimeout(() => { if (typeof window.refreshVersusBell === 'function') window.refreshVersusBell(); }, 600);
}
document.addEventListener('sbSessionReady', (e) => _onSessionReady(e.detail?.userId));
// If the event already fired before this listener was registered, run now
if (window._sessionReady && window._sbUserId) _onSessionReady(window._sbUserId);
// Show "Cuenta/Account" if no session is active on load
_updateProfileBtnLabel();

// Photo change from the profile panel
(function () {
  function initProfilePicChange() {
    const wrap  = document.getElementById('loading-profile-pic-wrap');
    const input = document.getElementById('loading-profile-pic-input');
    if (!wrap || !input) return;
    wrap.addEventListener('click', () => { input.value = ''; input.click(); });
    // Also from the account modal
    const accountPicWrap = document.getElementById('account-modal-pic-wrap');
    if (accountPicWrap) {
      accountPicWrap.addEventListener('click',       () => { input.value = ''; input.click(); });
      accountPicWrap.addEventListener('mouseenter',  () => accountPicWrap.classList.add('pic-hover'));
      accountPicWrap.addEventListener('mouseleave',  () => accountPicWrap.classList.remove('pic-hover'));
    }
    function _setAvatarUploading(on) {
      // Account modal pic — inline styles (CSS class-opacity breaks inside animated stacking context)
      const acctOverlay = document.getElementById('account-modal-pic-overlay');
      const acctPencil  = document.getElementById('account-modal-pic-pencil');
      const acctSpinner = document.getElementById('account-modal-pic-spinner');
      if (acctOverlay) {
        acctOverlay.style.opacity    = on ? '1' : '';
        acctOverlay.style.background = on ? 'rgba(0,0,0,0.5)' : '';
      }
      if (acctPencil)  acctPencil.style.display  = on ? 'none'  : '';
      if (acctSpinner) acctSpinner.style.display  = on ? 'block' : 'none';
      // Profile panel — inline styles
      const profOverlay = document.getElementById('loading-profile-pic-overlay');
      const profPencil  = document.getElementById('loading-profile-pic-pencil');
      const profSpinner = document.getElementById('loading-profile-pic-spinner');
      if (profOverlay) {
        profOverlay.style.opacity    = on ? '1' : '';
        profOverlay.style.background = on ? 'rgba(0,0,0,0.5)' : '';
      }
      if (profPencil)  profPencil.style.display  = on ? 'none'  : '';
      if (profSpinner) profSpinner.style.display  = on ? 'block' : 'none';
    }
    input.addEventListener('change', () => {
      const file = input.files[0];
      if (!file) return;
      if (window._accountLoggedIn && window._sbUserId) _setAvatarUploading(true);
      resizeImageFile(file, async (dataURL) => {
        localStorage.setItem('profilePhoto', dataURL);
        applyStoredProfilePic();
        if (window._accountLoggedIn && window._sbUserId) {
          try {
            const res  = await fetch(dataURL);
            const blob = await res.blob();
            const url  = await window.sbUploadAvatar(window._sbUserId, blob);
            if (window._sbProfile) window._sbProfile.avatar_url = url;
            localStorage.setItem('profilePhoto', url);
            applyStoredProfilePic();
          } catch (e) { console.warn('[avatar] upload error:', e.message); }
          finally { _setAvatarUploading(false); }
        }
      });
    });
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', initProfilePicChange);
  else initProfilePicChange();
})();

// ── FIRST RUN: require a name (can't be skipped) ─────────────────────────────
(function () {
  function initNamePrompt() {
    const prompt   = document.getElementById('name-prompt');
    const input    = document.getElementById('name-prompt-input');
    const btn      = document.getElementById('name-prompt-btn');
    const picWrap  = document.getElementById('name-prompt-pic-wrap');
    const picImg   = document.getElementById('name-prompt-pic');
    const picInput = document.getElementById('name-prompt-pic-input');
    if (!prompt || !input || !btn) return;
    if (localStorage.getItem('playerName')) return; // already has a name: don't show

    // Photo change from the modal
    if (picWrap && picInput && picImg) {
      picWrap.addEventListener('click', () => picInput.click());
      picInput.addEventListener('change', () => {
        const file = picInput.files[0];
        if (!file) return;
        resizeImageFile(file, (data) => {
          localStorage.setItem('profilePhoto', data);
          applyStoredProfilePic();
        });
      });
    }

    prompt.classList.add('visible');
    setTimeout(() => { try { input.focus(); } catch (e) {} }, 60);

    function update() { btn.disabled = input.value.trim().length === 0; }
    input.addEventListener('input', update);
    update();

    function submit() {
      const clean = input.value.trim().slice(0, 12);
      if (!clean) return;
      if (typeof window.containsBadWord === 'function' && window.containsBadWord(clean)) {
        if (typeof _flashBadWordInput === 'function') _flashBadWordInput(input);
        return;
      }
      localStorage.setItem('playerName', clean);
      // Direct ping (no throttle) for guests: confirming with Enter doesn't
      // fire 'click' (the generic heartbeat depends on it), and even confirming
      // with the button, an earlier click (e.g. focusing the input) may have
      // consumed the 15s throttle leaving this one no-op — see guestPing in
      // js/analytics.js.
      if (!window._sbUserId && window.Analytics && typeof window.Analytics.guestPing === 'function') {
        window.Analytics.guestPing();
      }
      const el = document.getElementById('loading-player-name');
      if (el) el.textContent = clean;
      maybeAutoAssignPic(clean);
      if (typeof refreshProfileStats === 'function') refreshProfileStats();
      try { sfxCheck.currentTime = 0; sfxPlay(sfxCheck); } catch (e) {}
      prompt.classList.remove('visible');
      showWelcomePopup(clean);
    }
    btn.addEventListener('click', submit);
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); submit(); }
    });

    // "Have an account?" button — hides the name-prompt, opens the account modal
    const accountBtn = document.getElementById('name-prompt-account-btn');
    const accountModal = document.getElementById('account-modal');
    if (accountBtn && accountModal) {
      accountBtn.addEventListener('click', () => {
        try { sfxCheck.currentTime = 0; sfxPlay(sfxCheck); } catch (e) {}
        prompt.classList.remove('visible');
        prompt.style.display = 'none';
        if (typeof window.openAccountModal === 'function') window.openAccountModal();
        else accountModal.classList.add('open');

        const observer = new MutationObserver(() => {
          if (!accountModal.classList.contains('open')) {
            observer.disconnect();
            if (window._accountLoggedIn) {
              const loggedName = localStorage.getItem('playerName');
              if (loggedName) {
                const el = document.getElementById('loading-player-name');
                if (el) el.textContent = loggedName;
              }
            } else {
              prompt.classList.add('visible');
              prompt.style.display = '';
            }
          }
        });
        observer.observe(accountModal, { attributes: true, attributeFilter: ['class'] });
      });
    }
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', initNamePrompt);
  else initNamePrompt();
})();

function showWelcomePopup(nombre) {
  const popup    = document.getElementById('welcome-popup');
  const picEl    = document.getElementById('welcome-popup-pic');
  const nameEl   = document.getElementById('welcome-popup-name');
  const subEl    = document.getElementById('welcome-popup-sub');
  const confirmW = document.getElementById('welcome-popup-confirm');
  if (!popup) return;
  const src = localStorage.getItem('profilePhoto') || 'images/profilepic/ppdefault.png';
  if (picEl)  picEl.src = src;
  if (nameEl) nameEl.textContent = (typeof t === 'function') ? t('name.greet', { name: nombre }) : `¡Hola, ${nombre}!`;
  if (subEl)  subEl.textContent  = (typeof t === 'function') ? t('name.greetSub') : 'Bienvenido a myGeoChallenge.';
  popup.classList.add('visible');
  if (confirmW) {
    const onClick = () => {
      try { sfxCheck.currentTime = 0; sfxPlay(sfxCheck); } catch (e) {}
      confirmW.classList.add('confirm-pressed');
      setTimeout(() => {
        confirmW.classList.remove('confirm-pressed');
        popup.classList.remove('visible');
      }, 120);
      confirmW.removeEventListener('click', onClick);
    };
    confirmW.addEventListener('click', onClick);
  }
}

// Welcome popup for Founder accounts (first 100), once only — the pack
// (frame/card/panel/cell 0002) is NOT equipped up front, it's granted only on
// confirming here (see the button onClick). founder_popup_seen is set in
// Supabase on close so it doesn't reappear on another device/browser (see
// _onSessionReady, which calls this when
// profile.is_founder && !profile.founder_popup_seen).
function showFounderWelcomePopup() {
  const popup    = document.getElementById('founder-popup');
  const confirmW = document.getElementById('founder-popup-confirm');
  if (!popup) return;
  const CA = window.CustomizeAssets;
  if (CA) {
    const frameImg = document.getElementById('founder-popup-frame-img');
    if (frameImg) frameImg.src = localStorage.getItem('profilePhoto') || 'images/profilepic/ppdefault.png';
    CA.applyFrame(document.getElementById('founder-popup-frame'), '0002');
    const cardSq = document.getElementById('founder-popup-card');
    if (cardSq) cardSq.style.backgroundImage = `url('${CA.cardUrl('0002')}')`;
    const panelSq = document.getElementById('founder-popup-panel');
    if (panelSq) panelSq.style.backgroundImage = `url('${CA.panelUrl('0002')}')`;
    const cellSq = document.getElementById('founder-popup-cell');
    if (cellSq) cellSq.style.backgroundImage = `url('${CA.cellUrl('0002')}')`;
  }
  popup.classList.add('visible');
  if (confirmW) {
    const onClick = () => {
      try { sfxCheck.currentTime = 0; sfxPlay(sfxCheck); } catch (e) {}
      confirmW.classList.add('confirm-pressed');
      setTimeout(() => {
        confirmW.classList.remove('confirm-pressed');
        popup.classList.remove('visible');
      }, 120);
      confirmW.removeEventListener('click', onClick);
      // This only UNLOCKS (becomes selectable in Customize, see isFounder in
      // _renderGrid) — nothing is equipped automatically. The player chooses to
      // wear it like any other catalog item.
      // sbClaimFounderPack (atomic RPC), NOT a direct sbUpdateProfile: a DB
      // trigger silently blocks any UPDATE of is_founder/founder_popup_seen
      // that doesn't go through that RPC — and it's also what counts the "first
      // 100 claims" and closes eligibility once the quota is hit.
      if (window._sbProfile) window._sbProfile.founder_popup_seen = true;
      if (window._sbUserId && typeof window.sbClaimFounderPack === 'function') {
        window.sbClaimFounderPack(window._sbUserId).catch(() => {});
      }
    };
    confirmW.addEventListener('click', onClick);
  }
}
window.showFounderWelcomePopup = showFounderWelcomePopup;

// Realtime handler for the logged-in user's OWN profile row (see
// sbStartTop1Watch in js/sb.js, started from _onSessionReady above) —
// is_top1/top1_lost_pending can flip from ANOTHER player's game finishing,
// not just from this account's own actions, so this can fire at any time.
// profiles has default REPLICA IDENTITY (primary key only), so payload.old
// only ever has {id: ...} — NOT the previous field values — hence no
// old-vs-new diffing here. Fires on every UPDATE of this row (e.g. the
// periodic last_active heartbeat too, not just is_top1 changes), which is
// harmless: showTop1WelcomePopup/showTop1LostPopup both no-op if already
// visible, and once acked the DB value itself goes false so later events
// stop matching — EXCEPT there's a real race there: clicking confirm updates
// window._sbProfile optimistically and fires the ack write, but doesn't wait
// for it: if the periodic last_active heartbeat (js/sb.js, every 25s) lands
// an UPDATE before that ack has actually committed, its payload still carries
// the pre-ack DB row (top1_popup_seen still false) — which used to reopen an
// already-dismissed popup. Fixed by only reacting to an actual FALSE→TRUE
// transition (comparing against window._sbProfile as it stood right before
// this merge, not the DB's raw booleans): once the optimistic update lands,
// it stays true/false as far as this handler is concerned, so later stale
// deliveries of the same not-yet-committed state no longer look "new".
window._onOwnProfileRealtimeUpdate = function(newRow) {
  if (!newRow) return;
  const wasTop1        = window._sbProfile ? window._sbProfile.is_top1 : undefined;
  const wasLostPending  = window._sbProfile ? window._sbProfile.top1_lost_pending : undefined;
  if (window._sbProfile) Object.assign(window._sbProfile, newRow);
  // Picks up a server-side reverted frame_code (recompute_top1 forces it back
  // if 0003 was equipped) so the avatar/leaderboard art updates immediately
  // instead of waiting for the next full profile refresh.
  if (typeof window._applyFounderFrame === 'function') window._applyFounderFrame();
  if (newRow.is_top1 && !newRow.top1_popup_seen && wasTop1 === false) {
    if (typeof window.showTop1WelcomePopup === 'function') window.showTop1WelcomePopup();
  } else if (newRow.top1_lost_pending && wasLostPending === false) {
    if (typeof window.showTop1LostPopup === 'function') window.showTop1LostPopup();
  }
};

// Welcome popup for whoever currently holds #1 (highest hs_total, see
// recompute_top1 in the DB) — same unlock-not-equip split as Founder
// (showFounderWelcomePopup above): frame 0003 is granted (becomes selectable
// in Customize, see isTop1 in _renderGrid/js/menu/customize-panel.js) only on
// confirming here, never auto-equipped. Unlike Founder this is NOT
// permanent: losing #1 to another player revokes it again (see
// showTop1LostPopup below) and reclaiming the spot re-shows this popup.
// Must NEVER interrupt an active game (a match, VS, or a lobby room) — under
// no circumstance, per explicit product requirement. Both popup functions
// below check this FIRST and bail out silently if true; nothing is lost, the
// underlying DB flag (top1_popup_seen/top1_lost_pending) stays pending, so
// the next retrigger — the realtime handler above fires again on every
// profile UPDATE, including the periodic last_active heartbeat every 25s
// (see _onOwnProfileRealtimeUpdate), or the immediate re-check in js/final.js
// on returning to the menu after a Gira Mundial — shows it once truly safe.
function _top1PopupsBlocked() {
  return !!(window._isPlaying || window._lobbyActive || window._vsActive);
}

function showTop1WelcomePopup() {
  if (_top1PopupsBlocked()) return;
  const popup    = document.getElementById('top1-popup');
  const confirmW = document.getElementById('top1-popup-confirm');
  if (!popup || popup.classList.contains('visible')) return;
  // Mutually exclusive with the "lost" popup — is_top1 flipping true again
  // while that one is still up (unacked) would otherwise stack both at the
  // same z-index, reading as the same message showing twice.
  document.getElementById('top1-lost-popup')?.classList.remove('visible');
  const CA = window.CustomizeAssets;
  if (CA) {
    const frameImg = document.getElementById('top1-popup-frame-img');
    if (frameImg) frameImg.src = localStorage.getItem('profilePhoto') || 'images/profilepic/ppdefault.png';
    CA.applyFrame(document.getElementById('top1-popup-frame'), '0003');
  }
  popup.classList.add('visible');
  if (confirmW) {
    const onClick = () => {
      try { sfxCheck.currentTime = 0; sfxPlay(sfxCheck); } catch (e) {}
      confirmW.classList.add('confirm-pressed');
      setTimeout(() => {
        confirmW.classList.remove('confirm-pressed');
        popup.classList.remove('visible');
      }, 120);
      confirmW.removeEventListener('click', onClick);
      if (window._sbProfile) window._sbProfile.top1_popup_seen = true;
      if (window._sbUserId && typeof window.sbAckTop1Popup === 'function') {
        window.sbAckTop1Popup(window._sbUserId).catch(() => {});
      }
    };
    confirmW.addEventListener('click', onClick);
  }
}
window.showTop1WelcomePopup = showTop1WelcomePopup;

// Notice shown when the account loses #1 to another player (top1_lost_pending,
// set by recompute_top1 in the DB, which also reverts frame_code back to
// whatever was equipped before if 0003 was on) — encourages playing again;
// reclaiming #1 brings the whole flow (and the frame) back.
function showTop1LostPopup() {
  if (_top1PopupsBlocked()) return;
  const popup    = document.getElementById('top1-lost-popup');
  const confirmW = document.getElementById('top1-lost-popup-confirm');
  if (!popup || popup.classList.contains('visible')) return;
  // Mutually exclusive with the welcome popup — see the matching comment in
  // showTop1WelcomePopup above.
  document.getElementById('top1-popup')?.classList.remove('visible');
  const CA = window.CustomizeAssets;
  if (CA) {
    const frameImg = document.getElementById('top1-lost-popup-frame-img');
    if (frameImg) frameImg.src = localStorage.getItem('profilePhoto') || 'images/profilepic/ppdefault.png';
    // Still the 0003 art (grayed out via .top1-lost-frame in style.css) —
    // showing what they no longer have, not the frame they fell back to.
    CA.applyFrame(document.getElementById('top1-lost-popup-frame'), '0003');
  }
  popup.classList.add('visible');
  if (confirmW) {
    const onClick = () => {
      try { sfxCheck.currentTime = 0; sfxPlay(sfxCheck); } catch (e) {}
      confirmW.classList.add('confirm-pressed');
      setTimeout(() => {
        confirmW.classList.remove('confirm-pressed');
        popup.classList.remove('visible');
      }, 120);
      confirmW.removeEventListener('click', onClick);
      if (window._sbProfile) window._sbProfile.top1_lost_pending = false;
      if (window._sbUserId && typeof window.sbAckTop1Lost === 'function') {
        window.sbAckTop1Lost(window._sbUserId).catch(() => {});
      }
    };
    confirmW.addEventListener('click', onClick);
  }
}
window.showTop1LostPopup = showTop1LostPopup;

function _updateProfileBtnLabel() {
  const el = document.getElementById('profile-btn-label');
  if (!el) return;
  if (window._accountLoggedIn) {
    el.textContent = (window._sbProfile?.username) || localStorage.getItem('playerName') || '';
  } else {
    el.textContent = t('nav.account');
  }
}

document.getElementById('loading-profile-btn')?.addEventListener('click', () => {
  sfxCheck.currentTime = 0; sfxPlay(sfxCheck);
  document.getElementById('loading-table-group')?.classList.remove('table-gone');
  document.getElementById('loading-screen').classList.add('table-shown');
  if (typeof window.refreshProfileStats === 'function') window.refreshProfileStats();
});
