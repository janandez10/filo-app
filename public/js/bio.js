/** Fingerprint login — only available inside the Android app (window.LudoApp from the native shell). */
let seq = 0;
const waiters = new Map();

// Native code reports back here: ok=true → payload is the result, else payload is an error message.
window.__llBio = (id, ok, payload) => {
  const w = waiters.get(id);
  if (!w) return;
  waiters.delete(id);
  if (ok) w.resolve(payload); else w.reject(new Error(payload || 'Cancelled'));
};

const native = () => window.LudoApp;
const call = (fn, ...args) => new Promise((resolve, reject) => {
  if (!native()?.[fn]) return reject(new Error('Fingerprint is not available'));
  const id = `b${++seq}`;
  waiters.set(id, { resolve, reject });
  try { native()[fn](id, ...args); } catch (e) { waiters.delete(id); reject(e); }
});

export const bio = {
  /** The phone has a fingerprint set up and this app version supports it. */
  available: () => { try { return !!native()?.biometricAvailable?.(); } catch { return false; } },
  /** This phone already has fingerprint login switched on. */
  enabled: () => { try { return !!native()?.biometricEnabled?.(); } catch { return false; } },
  name: () => { try { return native()?.biometricName?.() || ''; } catch { return ''; } },
  /** App lock: ask for the fingerprint when the app is opened or comes back after a while. */
  lockEnabled: () => { try { return !!native()?.lockEnabled?.(); } catch { return false; } },
  setLock: (on) => call('lockSet', !!on),
  unlock: () => call('lockUnlock'),
  enroll: (token, name) => call('biometricEnroll', token, name || ''),
  login: () => call('biometricLogin'),
  disable: () => { try { native()?.biometricDisable?.(); } catch { /* ignore */ } },
};
