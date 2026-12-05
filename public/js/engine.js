/**
 * Ludo League — shared game engine.
 *
 * Pure, dependency-free ES module used by BOTH the browser (offline games,
 * rendering) and the Node server (authoritative online games).
 *
 * Token progress model (per colour):
 *   -2        in jail (captured): a 6 releases it to the yard
 *   -1        in the yard (house): a 6 brings it onto the start square
 *   0..50     on the shared 52-cell track (0 = the colour's start square)
 *   51..55    in the colour's home column
 *   56        finished (centre)
 */

export const COLORS = ['red', 'blue', 'yellow', 'green']; // clockwise turn order
export const TOKENS_PER_PLAYER = 4;
export const TRACK_LEN = 52;
export const LAST_TRACK = 50;
export const FINISH = 56;
export const TURN_SECONDS = 20;
export const START = { red: 0, blue: 13, yellow: 26, green: 39 };
/**
 * Two rule sets:
 *  - 'normal': classic. Start squares and ★ squares are safe, a captured token returns to the yard,
 *    blocks can't be captured by a single move, three 6s in a row lose the turn.
 *  - 'hard': no safe squares, captured tokens go to jail (a 6 frees them), blocks need 6s to break, four 6s lose the turn.
 */
export const RULES = ['normal', 'hard'];
export const SAFE = new Set([0, 8, 13, 21, 26, 34, 39, 47]);
export const STARS = [8, 21, 34, 47];
export const JAIL = -2;
export const YARD = -1;

/** 52 track cells as [row, col] on a 15×15 grid, starting at red's start square. */
export const TRACK = (() => {
  const t = [];
  for (let r = 13; r >= 9; r--) t.push([r, 6]);   // up the bottom arm
  for (let c = 5; c >= 0; c--) t.push([8, c]);    // left along the left arm
  t.push([7, 0]);
  for (let c = 0; c <= 5; c++) t.push([6, c]);
  for (let r = 5; r >= 0; r--) t.push([r, 6]);    // up the top arm
  t.push([0, 7]);
  for (let r = 0; r <= 5; r++) t.push([r, 8]);
  for (let c = 9; c <= 14; c++) t.push([6, c]);   // right arm
  t.push([7, 14]);
  for (let c = 14; c >= 9; c--) t.push([8, c]);
  for (let r = 9; r <= 14; r++) t.push([r, 8]);   // down the bottom arm
  t.push([14, 7]);
  t.push([14, 6]);
  return t;
})();

export const HOME_COLUMN = {
  red: [[13, 7], [12, 7], [11, 7], [10, 7], [9, 7]],
  blue: [[7, 1], [7, 2], [7, 3], [7, 4], [7, 5]],
  yellow: [[1, 7], [2, 7], [3, 7], [4, 7], [5, 7]],
  green: [[7, 13], [7, 12], [7, 11], [7, 10], [7, 9]],
};

export const YARD_ORIGIN = { red: [9, 0], blue: [0, 0], yellow: [0, 9], green: [9, 9] };
/** Jail: a small strip on the outer edge of each yard. */
const JAIL_ROW = { red: 13.85, green: 13.85, blue: 0.25, yellow: 0.25 };
const FINISH_SPOT = { red: [8, 7], blue: [7, 6], yellow: [6, 7], green: [7, 8] };

export function trackIndex(color, p) {
  return (START[color] + p) % TRACK_LEN;
}

/** Board coordinate (top-left of the cell, fractional allowed) for a token. */
export function tokenCoord(color, p, tokenIdx = 0) {
  if (p === JAIL) return [JAIL_ROW[color], YARD_ORIGIN[color][1] + 1 + tokenIdx];
  if (p < 0) {
    const [r0, c0] = YARD_ORIGIN[color];
    const dr = tokenIdx < 2 ? 1.6 : 3.4;
    const dc = tokenIdx % 2 === 0 ? 1.6 : 3.4;
    return [r0 + dr, c0 + dc];
  }
  if (p <= LAST_TRACK) return TRACK[trackIndex(color, p)];
  if (p < FINISH) return HOME_COLUMN[color][p - 51];
  const [r, c] = FINISH_SPOT[color];
  const off = [[-0.18, -0.18], [-0.18, 0.18], [0.18, -0.18], [0.18, 0.18]][tokenIdx];
  return [r + off[0], c + off[1]];
}

/* ------------------------------------------------------------------ */
/* State                                                               */
/* ------------------------------------------------------------------ */

/**
 * @param {{players: {id:any,name:string,color?:string,isBot?:boolean}[]}} opts
 * 2 players → red vs yellow (opposite corners); 3 → red, blue, yellow; 4 → all.
 */
export function createGame({ players, target = TOKENS_PER_PLAYER, rules = 'hard' }) {
  if (players.length < 2 || players.length > 4) throw new Error('Ludo needs 2–4 players');
  const defaultColors = { 2: ['red', 'yellow'], 3: ['red', 'blue', 'yellow'], 4: COLORS }[players.length];
  const ps = players.map((p, i) => ({
    id: p.id, name: p.name, isBot: !!p.isBot, team: p.team || null, color: p.color || defaultColors[i], out: false,
  }));
  ps.sort((a, b) => COLORS.indexOf(a.color) - COLORS.indexOf(b.color));
  const tokens = {};
  for (const p of ps) tokens[p.color] = [-1, -1, -1, -1];
  return {
    players: ps,
    turn: 0,
    phase: 'roll', // 'roll' | 'move' | 'over'
    dice: null,
    rules: rules === 'normal' ? 'normal' : 'hard',
    sixes: 0,
    /** Consecutive sixes behind the current roll (incl. it when it is a 6): the power to break a block. */
    power: 0,
    tokens,
    winner: null,
    seq: 0,
    /** Tokens a player must bring home to win (4 = classic, 1 = Knockout). */
    target: Math.min(TOKENS_PER_PLAYER, Math.max(1, target | 0)),
  };
}

export function currentPlayer(state) {
  return state.players[state.turn];
}

/** Sixes needed to move `from`→`to` for `color`: the biggest enemy block (2–3 tokens on one square) passed over or landed on. */
export function blockNeeded(state, color, from, to) {
  if (state.rules === 'normal' || to < 0 || from === JAIL) return 0;
  const first = from < 0 ? 0 : from + 1;
  let need = 0;
  for (let q = first; q <= Math.min(to, LAST_TRACK); q++) {
    const cell = trackIndex(color, q);
    for (const other of state.players) {
      if (other.color === color || other.out) continue;
      let n = 0;
      for (const op of state.tokens[other.color]) if (op >= 0 && op <= LAST_TRACK && trackIndex(other.color, op) === cell) n++;
      if (n >= 2 && n > need) need = n;
    }
  }
  return need;
}

function destination(p, dice) {
  if (p === JAIL) return dice === 6 ? YARD : null;
  if (p === YARD) return dice === 6 ? 0 : null;
  if (p === FINISH || p + dice > FINISH) return null;
  return p + dice;
}

export function canMoveToken(p, dice, state = null, color = null) {
  const to = destination(p, dice);
  if (to === null) return false;
  if (state && color && blockNeeded(state, color, p, to) > (state.power || 0)) return false;
  return true;
}

export function legalMoves(state) {
  if (state.phase !== 'move' || state.dice == null) return [];
  const color = currentPlayer(state).color;
  const out = [];
  state.tokens[color].forEach((p, i) => { if (canMoveToken(p, state.dice, state, color)) out.push(i); });
  return out;
}

function advanceTurn(state, events) {
  state.sixes = 0;
  state.power = 0;
  state.dice = null;
  const n = state.players.length;
  for (let k = 1; k <= n; k++) {
    const idx = (state.turn + k) % n;
    if (!state.players[idx].out) { state.turn = idx; break; }
  }
  state.phase = 'roll';
  events.push({ type: 'turn', color: currentPlayer(state).color });
}

function sameTurnAgain(state, events) {
  state.dice = null;
  state.phase = 'roll';
  events.push({ type: 'again', color: currentPlayer(state).color });
}

/** Apply a dice value (1–6) for the current player. Returns animation events. */
export function applyRoll(state, value) {
  if (state.phase !== 'roll') throw new Error('Not time to roll');
  if (!(value >= 1 && value <= 6)) throw new Error('Bad dice value');
  const events = [];
  const color = currentPlayer(state).color;
  state.seq++;
  state.dice = value;
  events.push({ type: 'roll', color, value });

  // Consecutive sixes also give the power to break blocks: after 6,6 any roll can take a two-token block.
  // Only FOUR sixes in a row lose the turn; any other number resets the streak (but keeps its power for this roll).
  const prev = state.sixes;
  if (value === 6) { state.sixes++; state.power = state.sixes; }
  else { state.sixes = 0; state.power = prev; }
  if (state.sixes >= (state.rules === 'normal' ? 3 : 4)) {
    events.push({ type: 'threeSixes', color });
    advanceTurn(state, events);
    return events;
  }
  state.phase = 'move';
  if (legalMoves(state).length === 0) {
    events.push({ type: 'noMoves', color });
    if (value === 6) sameTurnAgain(state, events);
    else advanceTurn(state, events);
  }
  return events;
}

/** Move token `tokenIdx` of the current player by the rolled dice. */
/**
 * A human's roll: if exactly one move is possible (e.g. a lone token), it is played automatically
 * so nobody has to tap the only choice. Used by every game type (offline, online, party).
 */
export function applyHumanRoll(state, value) {
  const events = applyRoll(state, value);
  if (state.phase === 'move') {
    const moves = legalMoves(state);
    const color = currentPlayer(state).color;
    // One possible move — or several identical ones (e.g. four tokens in the yard) — needs no choice.
    if (moves.length && new Set(moves.map((i) => state.tokens[color][i])).size === 1) events.push(...applyMove(state, moves[0]));
  }
  return events;
}

export function applyMove(state, tokenIdx) {
  if (state.phase !== 'move') throw new Error('Not time to move');
  const player = currentPlayer(state);
  const color = player.color;
  const from = state.tokens[color][tokenIdx];
  if (from === undefined || !canMoveToken(from, state.dice, state, color)) throw new Error('Illegal move');

  state.seq++;
  const events = [];
  const to = destination(from, state.dice);
  state.tokens[color][tokenIdx] = to;
  events.push({ type: 'move', color, token: tokenIdx, from, to });

  let bonus = state.dice === 6;

  // Captures (main track only).
  if (to >= 0 && to <= LAST_TRACK) {
    const cell = trackIndex(color, to);
    const normal = state.rules === 'normal';
    if (!(normal && SAFE.has(cell))) {
      for (const other of state.players) {
        if (other.color === color) continue;
        // Normal: two tokens of one colour on a square form a block a single move can't capture.
        // Hard: landing on a block was only legal with enough 6s, and takes all of it at once. Captured → jail.
        if (normal && isBlock(state, other.color, cell)) continue;
        state.tokens[other.color].forEach((op, j) => {
          if (op >= 0 && op <= LAST_TRACK && trackIndex(other.color, op) === cell) {
            state.tokens[other.color][j] = normal ? YARD : JAIL;
            events.push({ type: 'capture', color: other.color, token: j, from: op, by: color });
            bonus = true;
          }
        });
      }
    }
  }

  if (to === FINISH) {
    events.push({ type: 'home', color, token: tokenIdx });
    bonus = true;
    const home = state.tokens[color].filter((p) => p === FINISH).length;
    if (home >= (state.target || TOKENS_PER_PLAYER)) {
      state.phase = 'over';
      state.winner = color;
      state.dice = null;
      events.push({ type: 'win', color });
      return events;
    }
  }

  if (bonus) sameTurnAgain(state, events);
  else advanceTurn(state, events);
  return events;
}

/** Remove a player (forfeit / disconnect). Ends the game if one remains. */
export function eliminate(state, color) {
  const events = [];
  const idx = state.players.findIndex((p) => p.color === color);
  if (idx < 0 || state.phase === 'over') return events;
  state.players[idx].out = true;
  events.push({ type: 'out', color });
  const alive = state.players.filter((p) => !p.out);
  if (alive.length === 1) {
    state.phase = 'over';
    state.winner = alive[0].color;
    events.push({ type: 'win', color: state.winner });
  } else if (idx === state.turn) {
    advanceTurn(state, events);
  }
  return events;
}

export function progressPercent(state, color) {
  const sum = state.tokens[color].reduce((a, p) => a + Math.max(0, p + 1), 0);
  return Math.round((sum / ((FINISH + 1) * TOKENS_PER_PLAYER)) * 100);
}

export function rollDie(rand = Math.random) {
  return 1 + Math.floor(rand() * 6);
}

/* ------------------------------------------------------------------ */
/* AI — also used to auto-play when a human's 20 s timer runs out.     */
/* ------------------------------------------------------------------ */

/** True when `color` has two or more tokens on main-track square `cell` (a protected block). */
export function isBlock(state, color, cell) {
  let n = 0;
  for (const op of state.tokens[color]) if (op >= 0 && op <= LAST_TRACK && trackIndex(color, op) === cell) n++;
  return n >= 2;
}

function isThreatened(state, color, p) {
  if (p < 0 || p > LAST_TRACK) return false;
  const cell = trackIndex(color, p);
  if (state.rules === 'normal' && SAFE.has(cell)) return false;
  if (isBlock(state, color, cell)) return false; // already part of a block
  for (const other of state.players) {
    if (other.color === color || other.out) continue;
    for (const op of state.tokens[other.color]) {
      if (op < 0 || op > LAST_TRACK) continue;
      const dist = (cell - trackIndex(other.color, op) + TRACK_LEN) % TRACK_LEN;
      if (dist >= 1 && dist <= 6) return true;
    }
  }
  return false;
}

export function chooseAIMove(state) {
  const moves = legalMoves(state);
  if (moves.length <= 1) return moves[0] ?? null;
  const color = currentPlayer(state).color;
  let best = moves[0];
  let bestScore = -Infinity;
  for (const i of moves) {
    const from = state.tokens[color][i];
    const to = destination(from, state.dice);
    let score = 0;
    if (to === FINISH) score += 120;
    if (from === YARD) score += 70;
    if (from === JAIL) score += 45;
    if (to > LAST_TRACK && from <= LAST_TRACK) score += 55; // into home column
    if (to >= 0 && to <= LAST_TRACK) {
      const cell = trackIndex(color, to);
      for (const other of state.players) {
        if (other.color === color) continue;
        for (const op of state.tokens[other.color]) {
          if (op >= 0 && op <= LAST_TRACK && trackIndex(other.color, op) === cell
            && !(state.rules === 'normal' && (SAFE.has(cell) || isBlock(state, other.color, cell)))) {
            score += 100 + op; // capturing an advanced token hurts more
          }
        }
      }
      if (state.rules === 'normal' && SAFE.has(cell)) score += 25;
      if (isThreatened(state, color, to)) score -= 40;
    }
    if (isThreatened(state, color, from)) score += 30; // escape danger
    score += to * 0.5;
    if (score > bestScore) { bestScore = score; best = i; }
  }
  return best;
}

/** One automatic step: roll if rolling, otherwise make the AI move. */
export function autoStep(state, rand = Math.random) {
  if (state.phase === 'roll') return applyRoll(state, rollDie(rand));
  if (state.phase === 'move') return applyMove(state, chooseAIMove(state));
  return [];
}

export function cloneState(state) {
  return JSON.parse(JSON.stringify(state));
}
