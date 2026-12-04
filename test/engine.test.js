import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  TRACK, HOME_COLUMN, START, FINISH, createGame, applyRoll, applyMove, legalMoves, eliminate, autoStep, currentPlayer,
} from '../public/js/engine.js';

const two = () => createGame({ players: [{ id: 1, name: 'A' }, { id: 2, name: 'B' }] });

test('track has 52 unique cells on the 15x15 grid', () => {
  assert.equal(TRACK.length, 52);
  assert.equal(new Set(TRACK.map(String)).size, 52);
  for (const [r, c] of TRACK) assert.ok(r >= 0 && r < 15 && c >= 0 && c < 15);
  // each step moves to an adjacent cell (including the wrap-around)
  for (let i = 0; i < 52; i++) {
    const [r1, c1] = TRACK[i];
    const [r2, c2] = TRACK[(i + 1) % 52];
    assert.ok(Math.abs(r1 - r2) + Math.abs(c1 - c2) === 1 || (Math.abs(r1 - r2) === 1 && Math.abs(c1 - c2) === 1), `step ${i}`);
  }
});

test('home columns start next to each colour\'s last track cell', () => {
  for (const color of Object.keys(START)) {
    const [r, c] = TRACK[(START[color] + 50) % 52];
    const [hr, hc] = HOME_COLUMN[color][0];
    assert.equal(Math.abs(r - hr) + Math.abs(c - hc), 1, color);
  }
});

test('need a six to leave the yard', () => {
  const s = two();
  applyRoll(s, 3);
  assert.equal(currentPlayer(s).color, 'yellow', 'no moves → turn passes');
  applyRoll(s, 6);
  assert.deepEqual(legalMoves(s), [0, 1, 2, 3]);
  applyMove(s, 0);
  assert.equal(s.tokens.yellow[0], 0);
  assert.equal(currentPlayer(s).color, 'yellow', 'six grants another roll');
});

test('capture sends opponent home and grants a bonus roll', () => {
  const s = two();
  s.tokens.red[0] = 30;      // red cell 30
  s.tokens.yellow[0] = 6;    // yellow cell (26+6)%52 = 32
  applyRoll(s, 2);
  const ev = applyMove(s, 0);
  assert.ok(ev.some((e) => e.type === 'capture'));
  assert.equal(s.tokens.yellow[0], -1);
  assert.equal(currentPlayer(s).color, 'red');
});

test('there are no safe squares: former star squares can be captured on', () => {
  const s = two();
  s.tokens.red[0] = 32;      // lands on 34 (formerly a star)
  s.tokens.yellow[0] = 8;    // (26+8)=34
  applyRoll(s, 2);
  applyMove(s, 0);
  assert.equal(s.tokens.yellow[0], -1);
});

test('a token entering a start square captures an opponent sitting there', () => {
  const s = two();
  s.tokens.red = [-1, -1, -1, -1];
  s.tokens.yellow[0] = 26;   // yellow cell (26+26)%52 = 0 = red's start square
  applyRoll(s, 6);
  const ev = applyMove(s, 0);
  assert.ok(ev.some((e) => e.type === 'capture'));
  assert.equal(s.tokens.yellow[0], -1);
});

test('exact roll needed to finish; winning ends the game', () => {
  const s = two();
  s.tokens.red = [FINISH, FINISH, FINISH, 53];
  applyRoll(s, 5);
  assert.deepEqual(legalMoves(s), [], '53+5 overshoots');
  s.turn = 0; s.phase = 'roll';
  applyRoll(s, 3);
  const ev = applyMove(s, 3);
  assert.equal(s.phase, 'over');
  assert.equal(s.winner, 'red');
  assert.ok(ev.some((e) => e.type === 'win'));
});

test('knockout: first token home wins', () => {
  const s = createGame({ players: [{ id: 1, name: 'A' }, { id: 2, name: 'B' }], target: 1 });
  s.tokens.red[2] = 54;
  applyRoll(s, 2);
  applyMove(s, 2);
  assert.equal(s.winner, 'red');
});

test('three sixes forfeit the turn', () => {
  const s = two();
  s.tokens.red[0] = 0;
  for (let i = 0; i < 2; i++) { applyRoll(s, 6); applyMove(s, 0); }
  const ev = applyRoll(s, 6);
  assert.ok(ev.some((e) => e.type === 'threeSixes'));
  assert.equal(currentPlayer(s).color, 'yellow');
});

test('elimination leaves the last player as winner', () => {
  const s = two();
  eliminate(s, 'red');
  assert.equal(s.winner, 'yellow');
});

test('AI games always finish', () => {
  let seed = 7;
  const rand = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  for (let g = 0; g < 50; g++) {
    const s = createGame({ players: [1, 2, 3, 4].map((id) => ({ id, name: `P${id}` })) });
    let steps = 0;
    while (s.phase !== 'over' && steps < 20000) { autoStep(s, rand); steps++; }
    assert.equal(s.phase, 'over', `game ${g} did not finish`);
  }
});

test('sixes that are not consecutive do not lose the turn', () => {
  const s = two();
  s.tokens.red[0] = 0;
  applyRoll(s, 6); applyMove(s, 0);           // 6 (streak 1) → roll again
  applyRoll(s, 6); applyMove(s, 0);           // 6 (streak 2) → roll again
  applyRoll(s, 3);                            // not a six: streak resets
  assert.equal(s.sixes, 0);
  applyMove(s, 0);                            // turn passes normally
  assert.equal(currentPlayer(s).color, 'yellow');
  // Same player later in the game can roll sixes again without penalty.
  s.turn = 0; s.phase = 'roll'; s.dice = null;
  for (let i = 0; i < 2; i++) { const ev = applyRoll(s, 6); assert.ok(!ev.some((e) => e.type === 'threeSixes')); applyMove(s, 0); }
});

test('two tokens of one colour on a square form a block that one move cannot capture', () => {
  // two(): players are red and yellow. Red cell 15 = red position 15; yellow position 41 is the same cell (26 + 41 = 67 → 15).
  const mk = (yellowTokens) => {
    const s = two();
    s.tokens.red[0] = 15; s.tokens.red[1] = yellowTokens;   // placeholder, overwritten below
    return s;
  };
  // Block: both red tokens on cell 15; yellow lands there with a 3 from position 38 (38+3 = 41).
  let s = mk(15);
  s.turn = 1; s.phase = 'move'; s.dice = 3; s.sixes = 0;
  s.tokens.yellow[0] = 38;
  const ev = applyMove(s, 0);
  assert.ok(!ev.some((e) => e.type === 'capture'), 'a block is not captured');
  assert.equal(s.tokens.red[0], 15);
  assert.equal(s.tokens.red[1], 15);

  // A single token on that square is still captured.
  s = mk(-1);
  s.turn = 1; s.phase = 'move'; s.dice = 3; s.sixes = 0;
  s.tokens.yellow[0] = 38;
  const ev2 = applyMove(s, 0);
  assert.equal(ev2.filter((e) => e.type === 'capture').length, 1);
  assert.equal(s.tokens.red[0], -1);
});
