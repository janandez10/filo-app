import { api } from './api.js';
import { esc, $, toast, passwordChecks, detectNetwork } from './ui.js';
import { boardSVG } from './board.js';

const hero = () => `
  <div class="auth-hero">
    <div class="hero-board panel" style="padding:6px;border-radius:12px"><div style="position:relative;aspect-ratio:1">${boardSVG()}</div></div>
    <h1>Ludo<span>League</span></h1>
    <p>Real players. Live coin stakes. Weekly seasons with cash prizes.</p>
    <ul class="feature-list">
      <li>Quick Play, Battle best-of-3 and 4-player Party</li>
      <li>20-second turns keep every game moving</li>
      <li>Climb the season standings for UGX prizes</li>
      <li>Offline practice vs the computer</li>
    </ul>
  </div>`;

const shell = (inner) => `<section class="auth-wrap">${hero()}<div class="auth-card panel">${inner}</div></section>`;

function pwField(id, label, autocomplete) {
  return `<div class="field"><label for="${id}">${label}</label>
    <div class="pw-wrap"><input class="input" id="${id}" name="${id}" type="password" autocomplete="${autocomplete}" required>
    <button type="button" class="pw-toggle" data-toggle="${id}">Show</button></div>
    <div class="field-error" data-err="${id}"></div></div>`;
}

function phoneField() {
  return `<div class="field"><label for="phone">Phone number (MTN / Airtel UG)</label>
    <div class="input-group"><span class="prefix">🇺🇬 +256</span>
    <input class="input" id="phone" name="phone" type="tel" inputmode="tel" placeholder="772 123 456" autocomplete="tel-national" required></div>
    <div class="field-error" data-err="phone"></div></div>`;
}

function wireCommon(root) {
  root.addEventListener('click', (e) => {
    const t = e.target.closest('[data-toggle]');
    if (!t) return;
    const input = $(`#${t.dataset.toggle}`, root);
    input.type = input.type === 'password' ? 'text' : 'password';
    t.textContent = input.type === 'password' ? 'Show' : 'Hide';
  });
  const phone = $('#phone', root);
  if (phone) {
    const err = $('[data-err="phone"]', root);
    phone.addEventListener('input', () => {
      const { network, valid, digits } = detectNetwork(phone.value);
      phone.classList.remove('invalid');
      if (digits.length >= 2 && !network) err.innerHTML = 'Only MTN (076–079) and Airtel (070, 074, 075) numbers';
      else if (network) err.innerHTML = `<span class="net-badge net-${network}">${network}</span>${valid ? ' <span class="verified-pill">✓ valid number</span>' : ''}`;
      else err.textContent = '';
    });
  }
}

function showErrors(root, err) {
  root.querySelectorAll('.input.invalid').forEach((i) => i.classList.remove('invalid'));
  root.querySelectorAll('[data-err]').forEach((e) => { if (e.dataset.err !== 'phone' || err?.data?.fields?.phone) e.textContent = ''; });
  const box = $('.form-error', root);
  const fields = err?.data?.fields || {};
  for (const [k, v] of Object.entries(fields)) {
    const slot = $(`[data-err="${k}"]`, root);
    if (slot) slot.textContent = v;
    $(`#${k}`, root)?.classList.add('invalid');
  }
  if (box) { box.textContent = err ? err.message : ''; box.hidden = !err; }
}

async function submitting(btn, fn) {
  const label = btn.textContent;
  btn.disabled = true;
  btn.innerHTML = '<span class="spinner"></span>';
  try { return await fn(); } finally { btn.disabled = false; btn.textContent = label; }
}

/* --------------------------------- login --------------------------------- */
export function loginScreen(app, ctx) {
  app.innerHTML = shell(`
    <h2>Log in</h2>
    <p class="sub">Welcome back to Ludo League.</p>
    <form novalidate>
      <div class="form-error" hidden></div>
      <div class="field"><label for="username">Username</label>
        <input class="input" id="username" name="username" autocomplete="username" required autofocus>
        <div class="field-error" data-err="username"></div></div>
      ${phoneField()}
      ${pwField('password', 'Password', 'current-password')}
      <button class="btn btn-red btn-block" type="submit">Log in</button>
    </form>
    <div class="auth-links">
      <button class="link-btn" data-go="forgot">Forgot password?</button>
      <button class="link-btn" data-go="register">Create account</button>
    </div>`);
  wireCommon(app);
  app.querySelectorAll('[data-go]').forEach((b) => { b.onclick = () => ctx.go(b.dataset.go); });
  const form = $('form', app);
  form.onsubmit = (e) => {
    e.preventDefault();
    const body = Object.fromEntries(new FormData(form));
    submitting($('[type=submit]', form), async () => {
      try {
        const { user } = await api.post('/api/auth/login', body);
        ctx.loggedIn(user);
      } catch (err) {
        if (err.data?.needsVerification) {
          ctx.pending = err.data;
          toast('Verify your email and phone to finish setting up your account');
          return ctx.go('verify');
        }
        showErrors(app, err);
      }
    });
  };
}

/* -------------------------------- register ------------------------------- */
export function registerScreen(app, ctx) {
  app.innerHTML = shell(`
    <h2>Create account</h2>
    <p class="sub">We'll verify your email and phone with one-time codes.</p>
    <form novalidate>
      <div class="form-error" hidden></div>
      <div class="field"><label for="username">Username</label>
        <input class="input" id="username" name="username" autocomplete="username" maxlength="20" required autofocus>
        <div class="field-error" data-err="username"></div></div>
      <div class="field"><label for="email">Email</label>
        <input class="input" id="email" name="email" type="email" autocomplete="email" required>
        <div class="field-error" data-err="email"></div></div>
      ${phoneField()}
      ${pwField('password', 'Password', 'new-password')}
      <div class="strength" aria-hidden="true"><i></i><i></i><i></i><i></i><i></i></div>
      <ul class="pw-rules"></ul>
      <div style="height:10px"></div>
      ${pwField('confirmPassword', 'Confirm password', 'new-password')}
      <button class="btn btn-red btn-block" type="submit">Create account</button>
    </form>
    <div class="auth-links"><span class="muted">Already registered?</span><button class="link-btn" data-go="login">Log in</button></div>`);
  wireCommon(app);
  $('[data-go]', app).onclick = () => ctx.go('login');
  const form = $('form', app);
  const pw = $('#password', app);
  const user = $('#username', app);
  const rules = $('.pw-rules', app);
  const meter = $('.strength', app);
  const paint = () => {
    const checks = passwordChecks(pw.value, user.value);
    rules.innerHTML = checks.map((c) => `<li class="${c.ok ? 'ok' : ''}">${c.label}</li>`).join('');
    const score = pw.value ? Math.min(5, checks.filter((c) => c.ok).length - (pw.value.length < 8 ? 2 : 0) + (pw.value.length >= 12 ? 0 : -1)) : 0;
    meter.className = `strength s${Math.max(pw.value ? 1 : 0, score)}`;
  };
  pw.addEventListener('input', paint);
  user.addEventListener('input', paint);
  paint();
  form.onsubmit = (e) => {
    e.preventDefault();
    const body = Object.fromEntries(new FormData(form));
    if (passwordChecks(body.password, body.username).some((c) => !c.ok)) {
      return showErrors(app, { message: 'Choose a stronger password', data: { fields: { password: 'Password must meet every rule below' } } });
    }
    if (body.password !== body.confirmPassword) {
      return showErrors(app, { message: 'Passwords do not match', data: { fields: { confirmPassword: 'Passwords do not match' } } });
    }
    submitting($('[type=submit]', form), async () => {
      try {
        ctx.pending = await api.post('/api/auth/register', body);
        ctx.go('verify');
      } catch (err) { showErrors(app, err); }
    });
  };
}

/* --------------------------------- verify -------------------------------- */
export function verifyScreen(app, ctx) {
  const p = ctx.pending;
  if (!p) return ctx.go('login');
  const dev = p.devCodes || {};
  const codeField = (id, label, target, done) => (done
    ? `<div class="field"><label>${label}</label><div class="verified-pill">✓ ${esc(target)} verified</div></div>`
    : `<div class="field"><label for="${id}">${label} — sent to ${esc(target)}</label>
        <div class="verify-row"><input class="input code-input" id="${id}" name="${id}" inputmode="numeric" pattern="[0-9]*" maxlength="6" autocomplete="one-time-code" required>
        <button type="button" class="btn btn-sm" data-resend="${id === 'emailCode' ? 'email' : 'phone'}">Resend</button></div>
        <div class="field-error" data-err="${id}"></div></div>`);
  app.innerHTML = shell(`
    <h2>Verify account</h2>
    <p class="sub">Enter the 6-digit codes we sent you. Codes expire in 10 minutes.</p>
    ${dev.email || dev.phone ? `<div class="dev-note">Dev mode (no email/SMS provider set): email code <b>${esc(dev.email || '—')}</b>, SMS code <b>${esc(dev.phone || '—')}</b></div>` : ''}
    ${p.notice ? `<div class="form-ok">${esc(p.notice)}</div>` : ''}
    <form novalidate>
      <div class="form-error" hidden></div>
      ${codeField('emailCode', 'Email code', p.email, p.emailVerified)}
      ${codeField('phoneCode', 'SMS code', p.phone, p.phoneVerified)}
      <button class="btn btn-red btn-block" type="submit">Verify &amp; continue</button>
    </form>
    <div class="auth-links"><button class="link-btn" data-go="login">Back to log in</button></div>`);
  $('[data-go]', app).onclick = () => ctx.go('login');
  app.querySelectorAll('[data-resend]').forEach((b) => {
    b.onclick = () => submitting(b, async () => {
      try {
        const r = await api.post('/api/auth/resend', { pendingToken: p.pendingToken, channel: b.dataset.resend });
        toast(r.devCode ? `New code (dev): ${r.devCode}` : 'New code sent', 'ok', 6000);
      } catch (err) { toast(err.message, 'error'); }
    });
  });
  const form = $('form', app);
  form.onsubmit = (e) => {
    e.preventDefault();
    const body = { pendingToken: p.pendingToken, ...Object.fromEntries(new FormData(form)) };
    submitting($('[type=submit]', form), async () => {
      try {
        const { user } = await api.post('/api/auth/verify', body);
        ctx.pending = null;
        toast('Account verified — welcome bonus added!', 'ok');
        ctx.loggedIn(user);
      } catch (err) { showErrors(app, err); }
    });
  };
}

/* ------------------------------ forgot / reset --------------------------- */
export function forgotScreen(app, ctx) {
  let email = '';
  const step1 = () => {
    app.innerHTML = shell(`
      <h2>Forgot password</h2>
      <p class="sub">Enter your account email and we'll send a reset code.</p>
      <form novalidate>
        <div class="form-error" hidden></div>
        <div class="field"><label for="email">Email</label>
          <input class="input" id="email" name="email" type="email" autocomplete="email" required autofocus>
          <div class="field-error" data-err="email"></div></div>
        <button class="btn btn-red btn-block" type="submit">Send reset code</button>
      </form>
      <div class="auth-links"><button class="link-btn" data-go="login">Back to log in</button></div>`);
    $('[data-go]', app).onclick = () => ctx.go('login');
    const form = $('form', app);
    form.onsubmit = (e) => {
      e.preventDefault();
      email = $('#email', app).value.trim();
      if (!/^\S+@\S+\.\S+$/.test(email)) return showErrors(app, { message: 'Enter a valid email', data: { fields: { email: 'Enter a valid email' } } });
      submitting($('[type=submit]', form), async () => {
        try {
          const r = await api.post('/api/auth/forgot', { email });
          step2(r);
        } catch (err) { showErrors(app, err); }
      });
    };
  };
  const step2 = (r) => {
    app.innerHTML = shell(`
      <h2>Reset password</h2>
      <p class="sub">${esc(r.message)}</p>
      ${r.devCode ? `<div class="dev-note">Dev mode: reset code <b>${esc(r.devCode)}</b></div>` : ''}
      <form novalidate>
        <div class="form-error" hidden></div>
        <div class="field"><label for="code">Reset code</label>
          <input class="input code-input" id="code" name="code" inputmode="numeric" maxlength="6" autocomplete="one-time-code" required autofocus>
          <div class="field-error" data-err="code"></div></div>
        ${pwField('password', 'New password', 'new-password')}
        <ul class="pw-rules"></ul><div style="height:10px"></div>
        ${pwField('confirmPassword', 'Confirm new password', 'new-password')}
        <button class="btn btn-red btn-block" type="submit">Reset password</button>
      </form>
      <div class="auth-links"><button class="link-btn" data-back>Use a different email</button><button class="link-btn" data-go="login">Back to log in</button></div>`);
    wireCommon(app);
    $('[data-go]', app).onclick = () => ctx.go('login');
    $('[data-back]', app).onclick = step1;
    const pw = $('#password', app);
    const rules = $('.pw-rules', app);
    const paint = () => { rules.innerHTML = passwordChecks(pw.value).slice(0, 5).map((c) => `<li class="${c.ok ? 'ok' : ''}">${c.label}</li>`).join(''); };
    pw.addEventListener('input', paint); paint();
    const form = $('form', app);
    form.onsubmit = (e) => {
      e.preventDefault();
      const body = Object.fromEntries(new FormData(form));
      if (body.password !== body.confirmPassword) return showErrors(app, { message: 'Passwords do not match', data: { fields: { confirmPassword: 'Passwords do not match' } } });
      submitting($('[type=submit]', form), async () => {
        try {
          await api.post('/api/auth/reset', { email, code: body.code, password: body.password });
          toast('Password updated — please log in', 'ok');
          ctx.go('login');
        } catch (err) { showErrors(app, err); }
      });
    };
  };
  step1();
}
