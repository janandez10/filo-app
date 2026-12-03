/** Tiny synthesized sound effects (no audio files). Browsers need a tap first; emoji taps provide it. */
let ac = null;
let muted = false;
try { muted = localStorage.getItem('ll_sound') === 'off'; } catch { /* storage unavailable */ }

function ctx() {
  if (!ac) {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return null;
    ac = new AC();
  }
  if (ac.state === 'suspended') ac.resume().catch(() => {});
  return ac;
}

export const isMuted = () => muted;
export function setMuted(v) {
  muted = !!v;
  try { localStorage.setItem('ll_sound', muted ? 'off' : 'on'); } catch { /* storage unavailable */ }
}
/** Call from a tap handler so later (received) sounds are allowed to play. */
export const unlock = () => { ctx(); };

/** One tone: frequency glide f0→f1 over `d` seconds starting `t` seconds from now. */
function tone(a, { f0, f1 = f0, t = 0, d = 0.15, type = 'sine', vol = 0.25 }) {
  const o = a.createOscillator();
  const g = a.createGain();
  const s = a.currentTime + t;
  o.type = type;
  o.frequency.setValueAtTime(f0, s);
  if (f1 !== f0) o.frequency.exponentialRampToValueAtTime(Math.max(20, f1), s + d);
  g.gain.setValueAtTime(0.0001, s);
  g.gain.exponentialRampToValueAtTime(vol, s + 0.012);
  g.gain.exponentialRampToValueAtTime(0.0001, s + d);
  o.connect(g).connect(a.destination);
  o.start(s);
  o.stop(s + d + 0.03);
}

function noise(a, { t = 0, d = 0.2, vol = 0.18, lo = 400, hi = 4000 }) {
  const n = Math.floor(a.sampleRate * d);
  const buf = a.createBuffer(1, n, a.sampleRate);
  const ch = buf.getChannelData(0);
  for (let i = 0; i < n; i++) ch[i] = (Math.random() * 2 - 1) * (1 - i / n);
  const src = a.createBufferSource();
  src.buffer = buf;
  const f = a.createBiquadFilter();
  f.type = 'bandpass';
  const s = a.currentTime + t;
  f.frequency.setValueAtTime(lo, s);
  f.frequency.exponentialRampToValueAtTime(hi, s + d);
  const g = a.createGain();
  g.gain.value = vol;
  src.connect(f).connect(g).connect(a.destination);
  src.start(s);
}

const SOUNDS = {
  '😀': (a) => { tone(a, { f0: 660, f1: 880, d: 0.12 }); tone(a, { f0: 880, f1: 1175, t: 0.12, d: 0.18 }); },
  '😂': (a) => { for (let i = 0; i < 5; i++) tone(a, { f0: 520 - i * 25, f1: 380 - i * 25, t: i * 0.11, d: 0.09, type: 'square', vol: 0.12 }); },
  '😎': (a) => { tone(a, { f0: 196, f1: 147, d: 0.45, type: 'sawtooth', vol: 0.14 }); tone(a, { f0: 294, f1: 220, t: 0.1, d: 0.4, type: 'triangle', vol: 0.14 }); },
  '😡': (a) => { tone(a, { f0: 140, f1: 90, d: 0.5, type: 'sawtooth', vol: 0.22 }); tone(a, { f0: 146, f1: 95, d: 0.5, type: 'square', vol: 0.1 }); },
  '😭': (a) => { tone(a, { f0: 620, f1: 330, d: 0.55, vol: 0.2 }); tone(a, { f0: 560, f1: 280, t: 0.5, d: 0.6, vol: 0.18 }); },
  '👍': (a) => { tone(a, { f0: 784, d: 0.1, type: 'triangle' }); tone(a, { f0: 1175, t: 0.09, d: 0.25, type: 'triangle' }); },
  '🔥': (a) => { noise(a, { d: 0.6, vol: 0.22, lo: 300, hi: 3000 }); tone(a, { f0: 90, f1: 220, d: 0.5, type: 'sawtooth', vol: 0.08 }); },
  '🎲': (a) => { for (let i = 0; i < 6; i++) noise(a, { t: i * 0.07, d: 0.05, vol: 0.3, lo: 1500, hi: 2500 }); },
  GG: (a) => { [523, 659, 784, 1047].forEach((f, i) => tone(a, { f0: f, t: i * 0.11, d: 0.3, type: 'triangle', vol: 0.2 })); },
};

export function playEmote(e) {
  if (muted) return;
  try {
    const a = ctx();
    if (a) (SOUNDS[e] || SOUNDS['👍'])(a);
  } catch { /* audio unavailable */ }
}
