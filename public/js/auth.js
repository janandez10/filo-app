import { api } from './api.js';
import { bio } from './bio.js';
import { esc, $, toast, modal, passwordChecks, detectNetwork } from './ui.js';

/* ------------------------------------------------------------------ */
/* Artwork: logo, background, icons                                    */
/* ------------------------------------------------------------------ */
const ICON = {
  user: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="7.5" r="4.5"/><path d="M3 21c0-4.4 4-7.5 9-7.5s9 3.1 9 7.5z"/></svg>',
  mail: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 5h18a1 1 0 0 1 1 1v12a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1zm1.6 2L12 12.4 19.4 7z"/></svg>',
  lock: '<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2"><rect x="4.5" y="10.5" width="15" height="10.5" rx="2"/><path d="M8 10.5V7.5a4 4 0 0 1 8 0v3"/><circle cx="12" cy="15.5" r="1.3" fill="currentColor"/></svg>',
  code: '<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 3l7 3v5c0 5-3 8.5-7 10-4-1.5-7-5-7-10V6z"/><path d="M9 12l2 2 4-4"/></svg>',
  eye: '<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2"><path d="M1.5 12S5.5 5 12 5s10.5 7 10.5 7-4 7-10.5 7S1.5 12 1.5 12z"/><circle cx="12" cy="12" r="3"/></svg>',
  eyeOff: '<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2"><path d="M3 3l18 18M10.6 5.1A10 10 0 0 1 12 5c6.5 0 10.5 7 10.5 7a17 17 0 0 1-3.2 4M6.6 6.6C3.4 8.5 1.5 12 1.5 12s4 7 10.5 7a10 10 0 0 0 5.4-1.6M9.9 9.9a3 3 0 0 0 4.2 4.2"/></svg>',
  crown: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M2 8l5 4 5-7 5 7 5-4-2 11H4z"/><rect x="4" y="20" width="16" height="2" rx="1"/></svg>',
  userPlus: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="9" cy="7.5" r="4.5"/><path d="M0.5 21c0-4.4 3.8-7.5 8.5-7.5s8.5 3.1 8.5 7.5z"/><path d="M19 7v8M15 11h8" stroke="currentColor" stroke-width="2.4" fill="none"/></svg>',
  chevron: '<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2.5"><path d="M6 9l6 6 6-6"/></svg>',
  wifiOff: '<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2"><path d="M2 2l20 20M8.5 16.4a5 5 0 0 1 7 0M5 12.6a10 10 0 0 1 4.3-2.5M19 12.6a10 10 0 0 0-2.6-1.9M1.5 9a15 15 0 0 1 5.3-3.2M22.5 9A15 15 0 0 0 10.7 5"/><circle cx="12" cy="20" r="1.2" fill="currentColor"/></svg>',
};

const UG_FLAG = `<svg class="lx-flag" viewBox="0 0 30 20" aria-hidden="true">
  <rect width="30" height="20" fill="#000"/><rect y="3.33" width="30" height="3.33" fill="#fcdc04"/><rect y="6.67" width="30" height="3.33" fill="#d90000"/>
  <rect y="13.33" width="30" height="3.33" fill="#fcdc04"/><rect y="16.67" width="30" height="3.33" fill="#d90000"/>
  <circle cx="15" cy="10" r="4.3" fill="#fff"/></svg>`;

const LOGO = (small) => `
  <div class="lx-logo${small ? ' small' : ''}" role="img" aria-label="Ludo League">
    <svg class="lx-word" viewBox="0 0 400 210" aria-hidden="true">
      <defs>
        <linearGradient id="lxGold" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#fff3b0"/><stop offset=".45" stop-color="#f7c531"/><stop offset="1" stop-color="#b9780b"/></linearGradient>
        <linearGradient id="lxShine" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#fff" stop-opacity=".55"/><stop offset=".5" stop-color="#fff" stop-opacity="0"/></linearGradient>
      </defs>
      <!-- crown -->
      <g transform="translate(118 6)">
        <path d="M6 70 0 18l34 26L62 0l28 44 34-26-6 52z" fill="url(#lxGold)" stroke="#8a5a06" stroke-width="3" stroke-linejoin="round"/>
        <rect x="4" y="68" width="116" height="16" rx="5" fill="url(#lxGold)" stroke="#8a5a06" stroke-width="3"/>
        <circle cx="0" cy="18" r="6" fill="url(#lxGold)" stroke="#8a5a06" stroke-width="2"/><circle cx="62" cy="1" r="7" fill="url(#lxGold)" stroke="#8a5a06" stroke-width="2"/><circle cx="124" cy="18" r="6" fill="url(#lxGold)" stroke="#8a5a06" stroke-width="2"/>
        <path d="M62 34l9 13-9 13-9-13z" fill="#2f6df6" stroke="#0b2a7a" stroke-width="2"/>
        <circle cx="32" cy="76" r="3.5" fill="#2f6df6"/><circle cx="92" cy="76" r="3.5" fill="#1e88e5"/>
      </g>
      <!-- die -->
      <g transform="translate(330 30) rotate(18)">
        <rect x="-26" y="-26" width="52" height="52" rx="10" fill="#fdfdfd" stroke="#c9c9c9" stroke-width="2"/>
        <rect x="-26" y="-26" width="52" height="24" rx="10" fill="url(#lxShine)"/>
        <g fill="#161616"><circle cx="-13" cy="-13" r="4.6"/><circle cx="13" cy="-13" r="4.6"/><circle cx="0" cy="0" r="4.6"/><circle cx="-13" cy="13" r="4.6"/><circle cx="13" cy="13" r="4.6"/></g>
      </g>
      <!-- letters: dark 3D extrusion, white outline, colour fill -->
      <g font-family="'Lilita One','Luckiest Guy','Arial Black',Impact,sans-serif" font-size="128" text-anchor="middle">
        <g fill="#0c0c0c" stroke="#0c0c0c" stroke-width="16" stroke-linejoin="round" transform="translate(4 9)">
          <text x="70" y="196">L</text><text x="160" y="196">u</text><text x="252" y="196">d</text><text x="340" y="196">o</text>
        </g>
        <g stroke="#fff" stroke-width="9" stroke-linejoin="round" paint-order="stroke">
          <text x="70" y="192" fill="#2f7bff">L</text><text x="160" y="192" fill="#f7c531">u</text><text x="252" y="192" fill="#e8eefc">d</text><text x="340" y="192" fill="#1a56d6">o</text>
        </g>
        <g fill="url(#lxShine)"><text x="70" y="192">L</text><text x="160" y="192">u</text><text x="252" y="192">d</text><text x="340" y="192">o</text></g>
      </g>
    </svg>
    <div class="lx-league">LEAGUE</div>
    <div class="lx-tag"><span class="r">COMPETE.</span> <span class="y">PLAY.</span> <span class="g">WIN.</span><i></i></div>
  </div>`;

/** Glowing board-square clusters behind the form (red/blue left, yellow/green right). */
function background() {
  const cluster = (cls) => `<div class="lx-cluster ${cls}">${'<i></i>'.repeat(9)}</div>`;
  return `<div class="lx-bg" aria-hidden="true">
    ${cluster('c-red')}${cluster('c-yellow')}${cluster('c-blue')}${cluster('c-green')}
    <div class="lx-dots d1"></div><div class="lx-dots d2"></div><div class="lx-dots d3"></div><div class="lx-dots d4"></div>
  </div>`;
}

const shell = (inner, { small = false, ctx } = {}) => `
  <section class="lx">
    ${background()}
    <div class="lx-inner">
      ${LOGO(small)}
      ${ctx?.serverDown ? serverBanner() : ''}
      ${inner}
    </div>
  </section>`;

function serverBanner() {
  return `<div class="lx-banner" role="alert">
    <span class="ico">${ICON.wifiOff}</span>
    <div><b>Can't reach the server</b><small>Check your internet connection, then try again.</small></div>
    <div class="acts">
      <button type="button" class="lx-mini" data-retry>Retry</button>
    </div>
  </div>`;
}

/* ------------------------------------------------------------------ */
/* Form pieces                                                         */
/* ------------------------------------------------------------------ */
const err = (name) => `<div class="lx-err" data-err="${name}"></div>`;

function field({ name, type = 'text', icon, placeholder, autocomplete, extra = '' }) {
  return `<div class="lx-fieldwrap">
    <label class="lx-field">
      <span class="lx-ico">${ICON[icon]}</span>
      <input id="${name}" name="${name}" type="${type}" placeholder="${placeholder}" autocomplete="${autocomplete || 'off'}" ${extra}>
    </label>${err(name)}</div>`;
}

function passwordField(name, placeholder, autocomplete) {
  return `<div class="lx-fieldwrap">
    <label class="lx-field">
      <span class="lx-ico">${ICON.lock}</span>
      <input id="${name}" name="${name}" type="password" placeholder="${placeholder}" autocomplete="${autocomplete}">
      <button type="button" class="lx-eye" data-eye="${name}" aria-label="Show password">${ICON.eye}</button>
    </label>${err(name)}</div>`;
}

function phoneField() {
  return `<div class="lx-fieldwrap">
    <label class="lx-field lx-phone">
      <span class="lx-cc">${UG_FLAG}<b>+256</b><small>(Uganda)</small><span class="chev">${ICON.chevron}</span></span>
      <span class="lx-divider"></span>
      <input id="phone" name="phone" type="tel" inputmode="tel" placeholder="Phone Number" autocomplete="tel-national" maxlength="16">
    </label>${err('phone')}</div>`;
}

const submitBtn = (icon, label) => `<button class="lx-btn" type="submit"><span class="lx-btn-ico">${ICON[icon]}</span><span>${label}</span></button>`;

function wireCommon(root, ctx) {
  root.addEventListener('click', (e) => {
    const eye = e.target.closest('[data-eye]');
    if (eye) {
      e.preventDefault();
      const input = $(`#${eye.dataset.eye}`, root);
      const show = input.type === 'password';
      input.type = show ? 'text' : 'password';
      eye.innerHTML = show ? ICON.eyeOff : ICON.eye;
      eye.setAttribute('aria-label', show ? 'Hide password' : 'Show password');
    }
  });
  $('[data-retry]', root)?.addEventListener('click', () => ctx.retryServer?.());
  const phone = $('#phone', root);
  if (phone) {
    phone.addEventListener('input', () => {
      phone.value = phone.value.replace(/[^\d+\s-]/g, '');
      const { network, valid, digits } = detectNetwork(phone.value);
      setFieldError(root, 'phone', '');
      const slot = $('[data-err="phone"]', root);
      if (digits.length >= 2 && !network) slot.textContent = 'Use an MTN or Airtel Uganda number';
      else if (network && valid) slot.innerHTML = `<span class="lx-ok"><span class="net-badge net-${network}">${network}</span> valid number</span>`;
      else if (network) slot.innerHTML = `<span class="net-badge net-${network}">${network}</span>`;
    });
  }
  root.querySelectorAll('.lx-field input').forEach((i) => i.addEventListener('input', () => {
    i.closest('.lx-field').classList.remove('invalid');
  }));
}

function setFieldError(root, name, msg) {
  const slot = $(`[data-err="${name}"]`, root);
  if (slot) slot.textContent = msg;
  $(`#${name}`, root)?.closest('.lx-field')?.classList.toggle('invalid', !!msg);
}

function showErrors(root, e, map = {}) {
  root.querySelectorAll('.lx-field.invalid').forEach((f) => f.classList.remove('invalid'));
  root.querySelectorAll('[data-err]').forEach((s) => { s.textContent = ''; });
  const fields = e?.data?.fields || {};
  for (const [k, v] of Object.entries(fields)) setFieldError(root, map[k] || k, v);
  const box = $('.lx-form-error', root);
  if (box) { box.textContent = e ? e.message : ''; box.hidden = !e; }
}

async function submitting(btn, fn) {
  const html = btn.innerHTML;
  btn.disabled = true;
  btn.innerHTML = '<span class="spinner"></span>';
  try { return await fn(); } finally { btn.disabled = false; btn.innerHTML = html; }
}

/** Normalise a Ugandan number to +2567XXXXXXXX (server also accepts other formats). */
function phoneValue(raw) {
  const { digits } = detectNetwork(raw);
  return /^7\d{8}$/.test(digits) ? `+256${digits}` : raw.trim();
}

function validatePhone(raw) {
  const { network, valid, digits } = detectNetwork(raw);
  if (!digits) return 'Enter your phone number';
  if (!network) return 'Use an MTN or Airtel Uganda number';
  if (!valid) return 'Enter the full 9-digit number, e.g. 772 123 456';
  return '';
}

function termsModal() {
  modal(`<h2>Terms &amp; Privacy</h2>
    <div class="lx-terms">
      <p><b>Terms &amp; Conditions.</b> You must be 18 or older to play with coins. One account per person; accounts are personal and may not be shared or sold. Coins have no cash value except through the official Buy Coins / Withdraw service. Cheating, collusion, using bots or exploiting bugs leads to suspension and loss of coins. Games are decided by the server; results are final.</p>
      <p><b>Privacy Policy.</b> We store your name, email, phone number and game history to run your account, verify your identity and prevent fraud. Passwords are stored only as secure hashes. We never sell your data. You can ask us to delete your account at any time through Contact.</p>
      <p class="muted">These are placeholder terms — the operator should replace them with the final legal text.</p>
    </div>
    <div class="modal-actions"><button class="btn btn-red" data-close>OK</button></div>`);
}

/* --------------------------------- login --------------------------------- */
export function loginScreen(app, ctx) {
  app.innerHTML = shell(`
    <form class="lx-form" novalidate>
      <div class="lx-form-error" hidden></div>
      ${phoneField()}
      ${passwordField('password', 'Password', 'current-password')}
      <div class="lx-row-end"><button type="button" class="lx-forgot" data-go="forgot">Forgot Password?</button></div>
      ${submitBtn('crown', 'Login')}
    </form>
    ${bio.enabled() ? `<button type="button" class="lx-finger" data-finger><span class="fp">👆</span> Login with fingerprint</button>` : ''}
    <p class="lx-switch">Don't have an account? <button type="button" class="lx-link" data-go="register">Sign Up</button></p>`, { ctx });
  wireCommon(app, ctx);
  app.querySelectorAll('[data-go]').forEach((b) => { b.onclick = () => ctx.go(b.dataset.go); });
  const form = $('form', app);
  const finger = $('[data-finger]', app);
  const fingerLogin = async () => {
    showErrors(app, null);
    let token;
    try { token = await bio.login(); } catch { return; } // cancelled or not recognised — stay on the login screen
    try {
      const { user } = await api.post('/api/auth/biometric/login', { token });
      ctx.loggedIn(user);
    } catch (err2) {
      if (err2.status === 401) { bio.disable(); finger?.remove(); }
      showErrors(app, err2);
    }
  };
  if (finger) {
    finger.onclick = fingerLogin;
    setTimeout(fingerLogin, document.getElementById('splash') ? 3300 : 400); // ask for the fingerprint once the launch banner is gone
  }
  form.onsubmit = (e) => {
    e.preventDefault();
    const raw = $('#phone', app).value;
    const password = $('#password', app).value;
    showErrors(app, null);
    const pe = validatePhone(raw);
    if (pe) return setFieldError(app, 'phone', pe);
    if (!password) return setFieldError(app, 'password', 'Enter your password');
    submitting($('[type=submit]', form), async () => {
      try {
        const { user } = await api.post('/api/auth/login', { phone: phoneValue(raw), password });
        ctx.loggedIn(user);
      } catch (err2) {
        if (err2.data?.needsVerification) {
          ctx.pending = err2.data;
          toast('Verify your email and phone to finish setting up your account');
          return ctx.go('verify');
        }
        showErrors(app, err2);
      }
    });
  };
}

/* -------------------------------- register ------------------------------- */
export function registerScreen(app, ctx) {
  app.innerHTML = shell(`
    <div class="lx-pill"><b>Create Your Account</b><small>Join the Ludo League today!</small></div>
    <form class="lx-form" novalidate>
      <div class="lx-form-error" hidden></div>
      ${field({ name: 'fullName', icon: 'user', placeholder: 'Full Name', autocomplete: 'name', extra: 'maxlength="60"' })}
      ${phoneField()}
      ${field({ name: 'email', type: 'email', icon: 'mail', placeholder: 'Email Address', autocomplete: 'email', extra: 'inputmode="email"' })}
      ${passwordField('password', 'Password', 'new-password')}
      <ul class="lx-rules" hidden></ul>
      ${passwordField('confirmPassword', 'Confirm Password', 'new-password')}
      <label class="lx-check"><input type="checkbox" name="terms" id="terms"><span class="box"></span>
        <span>I agree to the <button type="button" class="lx-link" data-terms>Terms &amp; Conditions</button> and <button type="button" class="lx-link" data-terms>Privacy Policy</button></span></label>
      ${err('terms')}
      ${submitBtn('userPlus', 'Create Account')}
    </form>
    <div class="lx-or"><span>or</span></div>
    <p class="lx-switch">Already have an account? <button type="button" class="lx-link" data-go="login">Login</button></p>`, { ctx });
  wireCommon(app, ctx);
  app.querySelector('[data-go]').onclick = () => ctx.go('login');
  app.querySelectorAll('[data-terms]').forEach((b) => { b.onclick = (e) => { e.preventDefault(); termsModal(); }; });
  const form = $('form', app);
  const pw = $('#password', app);
  const rules = $('.lx-rules', app);
  const paint = () => {
    rules.hidden = !pw.value;
    rules.innerHTML = passwordChecks(pw.value).slice(0, 5).map((c) => `<li class="${c.ok ? 'ok' : ''}">${c.label}</li>`).join('');
  };
  pw.addEventListener('input', paint);
  $('#terms', app).addEventListener('change', () => setFieldError(app, 'terms', ''));
  form.onsubmit = (e) => {
    e.preventDefault();
    showErrors(app, null);
    const fullName = $('#fullName', app).value.trim().replace(/\s+/g, ' ');
    const rawPhone = $('#phone', app).value;
    const email = $('#email', app).value.trim();
    const password = pw.value;
    const confirm = $('#confirmPassword', app).value;
    let bad = false;
    const fail = (k, m) => { setFieldError(app, k, m); bad = true; };
    if (fullName.length < 2 || fullName.length > 60) fail('fullName', 'Enter your full name (2–60 characters)');
    else if (!/^[\p{L}][\p{L}\s.'-]*$/u.test(fullName)) fail('fullName', 'Use letters only');
    const pe = validatePhone(rawPhone);
    if (pe) fail('phone', pe);
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) fail('email', 'Enter a valid email address');
    if (passwordChecks(password).slice(0, 5).some((c) => !c.ok)) { fail('password', 'Password must meet every rule below'); paint(); rules.hidden = false; }
    if (password !== confirm) fail('confirmPassword', 'Passwords do not match');
    if (!$('#terms', app).checked) fail('terms', 'Please accept the Terms & Conditions and Privacy Policy');
    if (bad) return;
    submitting($('[type=submit]', form), async () => {
      try {
        ctx.pending = await api.post('/api/auth/register', { fullName, email, phone: phoneValue(rawPhone), password });
        ctx.go('verify');
      } catch (err2) { showErrors(app, err2, { name: 'fullName', username: 'fullName' }); }
    });
  };
}

/* --------------------------------- verify -------------------------------- */
export function verifyScreen(app, ctx) {
  const p = ctx.pending;
  if (!p) return ctx.go('login');
  const dev = p.devCodes || {};
  // SMS DISABLED: the SMS-code box was  codeBlock('phoneCode', 'SMS code', p.phone, p.phoneVerified)  — add it back to the form below to re-enable.
  const codeBlock = (id, label, target, done) => (done
    ? `<div class="lx-done">✓ ${esc(label)} verified <small>${esc(target)}</small></div>`
    : `<div class="lx-code-label">${esc(label)} <small>sent to ${esc(target)}</small></div>
       <div class="lx-fieldwrap"><div class="lx-code-row">
         <label class="lx-field"><span class="lx-ico">${ICON[id === 'emailCode' ? 'mail' : 'code']}</span>
           <input id="${id}" name="${id}" inputmode="numeric" pattern="[0-9]*" maxlength="6" placeholder="6-digit code" autocomplete="one-time-code"></label>
         <button type="button" class="lx-mini" data-resend="${id === 'emailCode' ? 'email' : 'phone'}">Resend</button>
       </div>${err(id)}</div>`);
  app.innerHTML = shell(`
    <div class="lx-pill"><b>Verify Your Account</b><small>Enter the code we emailed you · valid 10 minutes</small></div>
    ${dev.email ? `<div class="dev-note">Dev mode (no email provider set): email code <b>${esc(dev.email)}</b></div>` : ''}
    ${p.notice ? `<div class="form-ok">${esc(p.notice)}</div>` : ''}
    <form class="lx-form" novalidate>
      <div class="lx-form-error" hidden></div>
      ${codeBlock('emailCode', 'Email code', p.email, p.emailVerified)}
      ${submitBtn('code', 'Verify &amp; Continue')}
    </form>
    <p class="lx-switch"><button type="button" class="lx-link" data-go="login">Back to Login</button></p>`, { small: true, ctx });
  wireCommon(app, ctx);
  $('[data-go]', app).onclick = () => ctx.go('login');
  app.querySelectorAll('.lx-code-row input').forEach((i) => i.addEventListener('input', () => { i.value = i.value.replace(/\D/g, '').slice(0, 6); }));
  app.querySelectorAll('[data-resend]').forEach((b) => {
    b.onclick = () => submitting(b, async () => {
      try {
        const r = await api.post('/api/auth/resend', { pendingToken: p.pendingToken, channel: b.dataset.resend });
        toast(r.devCode ? `New code (dev): ${r.devCode}` : 'New code sent', 'ok', 6000);
      } catch (err2) { toast(err2.message, 'error'); }
    });
  });
  const form = $('form', app);
  form.onsubmit = (e) => {
    e.preventDefault();
    showErrors(app, null);
    const body = { pendingToken: p.pendingToken, ...Object.fromEntries(new FormData(form)) };
    for (const k of ['emailCode' /* SMS DISABLED: , 'phoneCode' */]) {
      if (k in body && !/^\d{6}$/.test(body[k])) return setFieldError(app, k, 'Enter the 6-digit code');
    }
    submitting($('[type=submit]', form), async () => {
      try {
        const { user } = await api.post('/api/auth/verify', body);
        ctx.pending = null;
        toast('Account verified — welcome to Ludo League!', 'ok');
        ctx.loggedIn(user);
      } catch (err2) { showErrors(app, err2); }
    });
  };
}

/* ------------------------------ forgot / reset --------------------------- */
export function forgotScreen(app, ctx) {
  let email = '';
  const step1 = () => {
    app.innerHTML = shell(`
      <div class="lx-pill"><b>Forgot Password</b><small>We'll email you a reset code</small></div>
      <form class="lx-form" novalidate>
        <div class="lx-form-error" hidden></div>
        ${field({ name: 'email', type: 'email', icon: 'mail', placeholder: 'Email Address', autocomplete: 'email', extra: 'inputmode="email"' })}
        ${submitBtn('mail', 'Send Reset Code')}
      </form>
      <p class="lx-switch"><button type="button" class="lx-link" data-go="login">Back to Login</button></p>`, { small: true, ctx });
    wireCommon(app, ctx);
    $('[data-go]', app).onclick = () => ctx.go('login');
    const form = $('form', app);
    form.onsubmit = (e) => {
      e.preventDefault();
      showErrors(app, null);
      email = $('#email', app).value.trim();
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) return setFieldError(app, 'email', 'Enter a valid email address');
      submitting($('[type=submit]', form), async () => {
        try { step2(await api.post('/api/auth/forgot', { email })); } catch (err2) { showErrors(app, err2); }
      });
    };
  };
  const step2 = (r) => {
    app.innerHTML = shell(`
      <div class="lx-pill"><b>Reset Password</b><small>${esc(r.message || 'Enter the code we emailed you')}</small></div>
      ${r.devCode ? `<div class="dev-note">Dev mode: reset code <b>${esc(r.devCode)}</b></div>` : ''}
      <form class="lx-form" novalidate>
        <div class="lx-form-error" hidden></div>
        ${field({ name: 'code', icon: 'code', placeholder: '6-digit reset code', autocomplete: 'one-time-code', extra: 'inputmode="numeric" maxlength="6"' })}
        ${passwordField('password', 'New Password', 'new-password')}
        <ul class="lx-rules" hidden></ul>
        ${passwordField('confirmPassword', 'Confirm New Password', 'new-password')}
        ${submitBtn('lock', 'Reset Password')}
      </form>
      <p class="lx-switch"><button type="button" class="lx-link" data-back>Use a different email</button> · <button type="button" class="lx-link" data-go="login">Back to Login</button></p>`, { small: true, ctx });
    wireCommon(app, ctx);
    $('[data-go]', app).onclick = () => ctx.go('login');
    $('[data-back]', app).onclick = step1;
    const pw = $('#password', app);
    const rules = $('.lx-rules', app);
    const paint = () => {
      rules.hidden = !pw.value;
      rules.innerHTML = passwordChecks(pw.value).slice(0, 5).map((c) => `<li class="${c.ok ? 'ok' : ''}">${c.label}</li>`).join('');
    };
    pw.addEventListener('input', paint);
    const form = $('form', app);
    form.onsubmit = (e) => {
      e.preventDefault();
      showErrors(app, null);
      const code = $('#code', app).value.trim();
      const password = pw.value;
      if (!/^\d{6}$/.test(code)) return setFieldError(app, 'code', 'Enter the 6-digit code');
      if (passwordChecks(password).slice(0, 5).some((c) => !c.ok)) { rules.hidden = false; paint(); return setFieldError(app, 'password', 'Password must meet every rule below'); }
      if (password !== $('#confirmPassword', app).value) return setFieldError(app, 'confirmPassword', 'Passwords do not match');
      submitting($('[type=submit]', form), async () => {
        try {
          await api.post('/api/auth/reset', { email, code, password });
          toast('Password updated — please log in', 'ok');
          ctx.go('login');
        } catch (err2) { showErrors(app, err2); }
      });
    };
  };
  step1();
}
