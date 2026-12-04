import {
  TRACK, HOME_COLUMN, YARD_ORIGIN, START, STARS, COLORS, tokenCoord, JAIL,
} from './engine.js';
import { sleep } from './ui.js';

export const HEX = { red: '#e53935', blue: '#1e88e5', yellow: '#fbc02d', green: '#43a047' };
const LIGHT = { red: '#ffcdd2', blue: '#bbdefb', yellow: '#fff3c4', green: '#c8e6c9' };

function starPoints(cx, cy, R, r) {
  const pts = [];
  for (let i = 0; i < 10; i++) {
    const a = (Math.PI / 5) * i - Math.PI / 2;
    const rad = i % 2 === 0 ? R : r;
    pts.push(`${(cx + rad * Math.cos(a)).toFixed(3)},${(cy + rad * Math.sin(a)).toFixed(3)}`);
  }
  return pts.join(' ');
}

const cell = (r, c, fill, extra = '') => `<rect x="${c}" y="${r}" width="1" height="1" fill="${fill}" stroke="#9e9e9e" stroke-width="0.035" ${extra}/>`;

/** Classic Ludo board as an SVG string (viewBox 15×15; x = column, y = row). */
export function boardSVG(rules = 'hard') {
  let s = '<svg class="bg" viewBox="0 0 15 15" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">';
  s += '<rect width="15" height="15" fill="#fff"/>';
  for (const color of COLORS) {
    const [r0, c0] = YARD_ORIGIN[color];
    s += `<rect x="${c0}" y="${r0}" width="6" height="6" fill="${HEX[color]}"/>`;
    s += `<rect x="${c0 + 0.12}" y="${r0 + 0.12}" width="5.76" height="5.76" fill="none" stroke="rgba(0,0,0,0.18)" stroke-width="0.06" rx="0.3"/>`;
    s += `<rect x="${c0 + 1}" y="${r0 + 1}" width="4" height="4" rx="0.45" fill="#fff" stroke="rgba(0,0,0,0.12)" stroke-width="0.05"/>`;
    if (rules === 'hard') {
    // Jail: a small barred strip on the yard's outer edge.
    const [jr, jc] = tokenCoord(color, JAIL, 0);
    s += `<rect x="${jc + 0.02}" y="${jr + 0.05}" width="3.96" height="0.95" rx="0.14" fill="#1b1b1f" stroke="#000" stroke-width="0.04"/>`;
    for (let k = 0; k < 4; k++) for (const o of [0.2, 0.5, 0.8]) s += `<rect x="${jc + k + o - 0.02}" y="${jr + 0.1}" width="0.04" height="0.85" fill="rgba(255,255,255,0.25)"/>`;
    }
    for (let i = 0; i < 4; i++) {
      const [r, c] = tokenCoord(color, -1, i);
      s += `<circle cx="${c + 0.5}" cy="${r + 0.5}" r="0.52" fill="${LIGHT[color]}" stroke="${HEX[color]}" stroke-width="0.07"/>`;
    }
  }
  TRACK.forEach(([r, c], i) => {
    const startColor = COLORS.find((col) => START[col] === i);
    s += cell(r, c, startColor ? HEX[startColor] : '#fff');
  });
  for (const color of COLORS) for (const [r, c] of HOME_COLUMN[color]) s += cell(r, c, HEX[color]);
  for (const i of rules === 'normal' ? STARS : []) {
    const [r, c] = TRACK[i];
    s += `<rect x="${c}" y="${r}" width="1" height="1" fill="#e0e0e0" stroke="#9e9e9e" stroke-width="0.035"/>`;
    s += `<polygon points="${starPoints(c + 0.5, r + 0.5, 0.36, 0.15)}" fill="#fff" stroke="#9e9e9e" stroke-width="0.04"/>`;
  }
  if (rules === 'normal') {
    for (const color of COLORS) {
      const [r, c] = TRACK[START[color]];
      s += `<polygon points="${starPoints(c + 0.5, r + 0.5, 0.34, 0.14)}" fill="rgba(255,255,255,0.9)"/>`;
    }
  }
  // Home-entry arrows.
  const arrow = (r, c, rot, color) => `<g transform="translate(${c + 0.5} ${r + 0.5}) rotate(${rot})"><path d="M-0.28 0.12 L0 -0.18 L0.28 0.12" fill="none" stroke="${HEX[color]}" stroke-width="0.14" stroke-linecap="round" stroke-linejoin="round"/></g>`;
  s += arrow(14, 7, 0, 'red') + arrow(7, 0, 90, 'blue') + arrow(0, 7, 180, 'yellow') + arrow(7, 14, 270, 'green');
  // Centre triangles.
  s += `<polygon points="6,9 9,9 7.5,7.5" fill="${HEX.red}"/>`;
  s += `<polygon points="6,6 6,9 7.5,7.5" fill="${HEX.blue}"/>`;
  s += `<polygon points="6,6 9,6 7.5,7.5" fill="${HEX.yellow}"/>`;
  s += `<polygon points="9,6 9,9 7.5,7.5" fill="${HEX.green}"/>`;
  s += '<polygon points="6,6 9,6 9,9 6,9" fill="none" stroke="rgba(0,0,0,0.15)" stroke-width="0.05"/>';
  s += '<path d="M6 6 L9 9 M9 6 L6 9" stroke="rgba(255,255,255,0.35)" stroke-width="0.04"/>';
  s += '</svg>';
  return s;
}

const CROWN = '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="#fff" stroke="rgba(0,0,0,.35)" stroke-width="1" d="M3 8l4.5 4L12 5l4.5 7L21 8l-2 10H5L3 8z"/></svg>';

export class BoardView {
  constructor(container, onTokenClick, rules = 'hard') {
    this.rules = rules;
    this.root = document.createElement('div');
    this.root.className = 'board';
    this.root.innerHTML = `<div class="board-inner">${boardSVG(rules)}</div>`;
    this.inner = this.root.firstElementChild;
    container.append(this.root);
    this.tokens = new Map();
    this.onTokenClick = onTokenClick;
    this.inner.addEventListener('click', (e) => {
      const t = e.target.closest('.token.movable');
      if (t) this.onTokenClick(Number(t.dataset.idx));
    });
  }

  /** Turn the board so `color`'s yard sits bottom-left on every device. */
  setOrientation(color) {
    const deg = { red: 0, blue: -90, yellow: 180, green: 90 }[color] || 0;
    this.inner.style.transform = deg ? `rotate(${deg}deg)` : '';
    this.inner.style.setProperty('--unrot', `${-deg}deg`);
  }

  tokenEl(color, idx) {
    const key = `${color}${idx}`;
    let el = this.tokens.get(key);
    if (!el) {
      el = document.createElement('div');
      el.className = 'token';
      el.dataset.color = color;
      el.dataset.idx = idx;
      el.setAttribute('role', 'button');
      el.setAttribute('aria-label', `${color} token ${idx + 1}`);
      el.innerHTML = `<div class="pawn">${CROWN}</div>`;
      this.inner.append(el);
      this.tokens.set(key, el);
    }
    return el;
  }

  place(el, [r, c], scale = 1, dx = 0, dy = 0) {
    el.style.left = `${((c + dx) / 15) * 100}%`;
    el.style.top = `${((r + dy) / 15) * 100}%`;
    el.style.transform = scale !== 1 ? `scale(${scale})` : '';
  }

  /** Lay out all tokens from a state; stacked tokens fan out. */
  render(state, movable = []) {
    const groups = new Map();
    for (const p of state.players) {
      state.tokens[p.color].forEach((pos, i) => {
        const coord = tokenCoord(p.color, pos, i);
        const key = pos < 0 || pos === 56 ? `y${p.color}${i}${pos}` : coord.join(',');
        if (!groups.has(key)) groups.set(key, []);
        groups.get(key).push({ color: p.color, i, coord, pos });
      });
    }
    for (const list of groups.values()) {
      list.forEach(({ color, i, coord, pos }, k) => {
        const el = this.tokenEl(color, i);
        el.classList.remove('hop');
        if (list.length === 1) this.place(el, coord, pos === 56 ? 0.62 : pos === JAIL ? 0.8 : 1);
        else {
          const offs = [[-0.18, -0.18], [0.18, 0.18], [0.18, -0.18], [-0.18, 0.18], [0, 0]];
          const [dy, dx] = offs[k % offs.length];
          this.place(el, coord, 0.7, dx, dy);
        }
      });
    }
    // Remove tokens of colours not in the game.
    for (const [key, el] of this.tokens) {
      if (!state.players.some((p) => key.startsWith(p.color))) { el.remove(); this.tokens.delete(key); }
    }
    this.setMovable(state, movable);
  }

  setMovable(state, movable) {
    for (const el of this.tokens.values()) el.classList.remove('movable');
    if (!movable.length) return;
    const color = state.players[state.turn].color;
    for (const i of movable) this.tokenEl(color, i).classList.add('movable');
  }

  clearMovable() {
    for (const el of this.tokens.values()) el.classList.remove('movable');
  }

  async animateMove({ color, token, from, to }) {
    const el = this.tokenEl(color, token);
    el.style.zIndex = 6;
    const steps = from === JAIL ? [-1] : from < 0 ? [0] : Array.from({ length: to - from }, (_, k) => from + k + 1);
    for (const p of steps) {
      this.place(el, tokenCoord(color, p, token), p === 56 ? 0.62 : 1.12);
      el.classList.add('hop');
      await sleep(150);
      el.classList.remove('hop');
    }
    el.style.zIndex = '';
  }

  async animateCapture({ color, token }) {
    const el = this.tokenEl(color, token);
    el.style.transition = 'left .45s ease-in, top .45s ease-in';
    if (this.rules === 'normal') this.place(el, tokenCoord(color, -1, token));
    else this.place(el, tokenCoord(color, JAIL, token), 0.8);
    await sleep(480);
    el.style.transition = '';
  }

  flash(text) {
    const t = document.createElement('div');
    t.className = 'board-toast';
    t.textContent = text;
    this.inner.append(t);
    setTimeout(() => t.remove(), 1300);
  }
}

const PIPS = { 1: [4], 2: [0, 8], 3: [0, 4, 8], 4: [0, 2, 6, 8], 5: [0, 2, 4, 6, 8], 6: [0, 2, 3, 5, 6, 8] };
const FACE_ROT = { 1: 'rotateX(0deg) rotateY(0deg)', 2: 'rotateY(-90deg)', 3: 'rotateX(-90deg)', 4: 'rotateX(90deg)', 5: 'rotateY(90deg)', 6: 'rotateY(180deg)' };

export class Dice {
  constructor(onClick) {
    this.el = document.createElement('button');
    this.el.className = 'dice-btn';
    this.el.type = 'button';
    this.el.setAttribute('aria-label', 'Roll dice');
    let faces = '';
    for (let v = 1; v <= 6; v++) {
      faces += `<div class="face f${v}">${Array.from({ length: 9 }, (_, i) => `<i class="${PIPS[v].includes(i) ? 'on' : ''}"></i>`).join('')}</div>`;
    }
    this.el.innerHTML = `<div class="cube">${faces}</div>`;
    this.cube = this.el.firstElementChild;
    this.el.addEventListener('click', () => onClick?.());
    this.show(6);
  }

  show(v) {
    this.cube.classList.remove('rolling');
    this.cube.style.transform = FACE_ROT[v] || FACE_ROT[1];
  }

  setReady(ready) {
    this.el.disabled = !ready;
    this.el.classList.toggle('ready', ready);
  }

  async roll(v) {
    this.setReady(false);
    this.cube.style.transform = '';
    this.cube.classList.add('rolling');
    await sleep(560);
    this.show(v);
    await sleep(380);
  }
}
