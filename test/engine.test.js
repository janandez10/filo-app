import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  TRACK, HOME_COLUMN, START, FINISH, JAIL, createGame, applyRoll, applyHumanRoll, applyMove, legalMoves, eliminate, autoStep, currentPlayer,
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
  assert.equal(s.tokens.yellow[0], JAIL, 'captured tokens go to jail');
  assert.equal(currentPlayer(s).color, 'red');
});

test('there are no safe squares: former star squares can be captured on', () => {
  const s = two();
  s.tokens.red[0] = 32;      // lands on 34 (formerly a star)
  s.tokens.yellow[0] = 8;    // (26+8)=34
  applyRoll(s, 2);
  applyMove(s, 0);
  assert.equal(s.tokens.yellow[0], JAIL);
});

test('a token entering a start square captures an opponent sitting there', () => {
  const s = two();
  s.tokens.red = [-1, -1, -1, -1];
  s.tokens.yellow[0] = 26;   // yellow cell (26+26)%52 = 0 = red's start square
  applyRoll(s, 6);
  const ev = applyMove(s, 0);
  assert.ok(ev.some((e) => e.type === 'capture'));
  assert.equal(s.tokens.yellow[0], JAIL);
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

test('four sixes in a row forfeit the turn', () => {
  const s = two();
  s.tokens.red[0] = 0;
  for (let i = 0; i < 3; i++) { applyRoll(s, 6); applyMove(s, 0); }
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
  applyRoll(s, 6); applyMove(s, 0);
  applyRoll(s, 6); applyMove(s, 0);
  applyRoll(s, 3);                            // not a six: streak resets
  assert.equal(s.sixes, 0);
  assert.equal(s.power, 2, 'but the roll still carries the power of the two sixes before it');
  applyMove(s, 0);
  assert.equal(currentPlayer(s).color, 'yellow');
});

// Red block of `n` tokens on red position 15 (cell 15). Yellow token at position 41-d is d squares behind it.
const blockGame = (n, d, dice, power) => {
  const s = two();
  for (let i = 0; i < n; i++) s.tokens.red[i] = 15;
  s.tokens.yellow[0] = 41 - d;
  s.turn = 1; s.phase = 'move'; s.dice = dice; s.sixes = 0; s.power = power;
  return s;
};

test('a block of two cannot be landed on or passed without two sixes of power', () => {
  let s = blockGame(2, 3, 3, 0);
  assert.deepEqual(legalMoves(s), [], 'cannot land on the block');
  s = blockGame(2, 3, 5, 1);
  assert.deepEqual(legalMoves(s), [], 'cannot pass the block with one six');
  s = blockGame(2, 3, 5, 2);
  assert.deepEqual(legalMoves(s), [0], 'after 6,6 any roll may pass');
  s.tokens.yellow[1] = 20; // an unrelated token far away is unaffected by the block
  assert.ok(legalMoves(blockGame(2, 3, 3, 0)).length === 0);
});

test('6,6 then n captures a block of two at once', () => {
  const s = blockGame(2, 3, 3, 2);
  const ev = applyMove(s, 0);
  assert.equal(ev.filter((e) => e.type === 'capture').length, 2);
  assert.equal(s.tokens.red[0], JAIL);
  assert.equal(s.tokens.red[1], JAIL);
});

test('a block of three needs three sixes', () => {
  assert.deepEqual(legalMoves(blockGame(3, 4, 4, 2)), []);
  const s = blockGame(3, 4, 4, 3);
  const ev = applyMove(s, 0);
  assert.equal(ev.filter((e) => e.type === 'capture').length, 3);
});

test('rolling 6,6 then 5 through applyRoll lets a token pass a block of two', () => {
  const s = two();
  s.tokens.red = [0, 0, -1, -1];                 // red block on cell 0
  s.tokens.yellow = [20, 5, -1, -1];             // yellow 20 = cell 46, six squares behind; token 1 is free to move
  s.turn = 1; s.phase = 'roll'; s.sixes = 0;
  applyRoll(s, 6); applyMove(s, 1);              // first 6 spent on the other token
  applyRoll(s, 6);
  assert.equal(s.power, 2);
  applyMove(s, 1);                               // second 6 spent on the other token too
  applyRoll(s, 5);
  assert.equal(s.power, 2, 'the 5 keeps the power of the two sixes before it');
  assert.ok(legalMoves(s).includes(0), 'token 0 may now pass the block');
  applyMove(s, 0);
  assert.equal(s.tokens.yellow[0], 25);
  assert.deepEqual(s.tokens.red.slice(0, 2), [0, 0]);
});

test('jail: a 6 releases a captured token to the yard, another 6 puts it on the board', () => {
  const s = two();
  s.tokens.red = [JAIL, JAIL, 5, 5];
  applyRoll(s, 3);
  assert.deepEqual(legalMoves(s).sort(), [2, 3], 'jailed tokens cannot move on a 3');
  s.turn = 0; s.phase = 'roll'; s.dice = null;
  applyRoll(s, 6);
  assert.ok(legalMoves(s).includes(0) && legalMoves(s).includes(1));
  applyMove(s, 0);
  assert.equal(s.tokens.red[0], -1);
  assert.equal(currentPlayer(s).color, 'red', 'the six gives another roll');
  applyRoll(s, 6);
  applyMove(s, 0);
  assert.equal(s.tokens.red[0], 0);
});

test('a single opposing token is still captured by a normal move', () => {
  const s = blockGame(1, 3, 3, 0);
  const ev = applyMove(s, 0);
  assert.equal(ev.filter((e) => e.type === 'capture').length, 1);
  assert.equal(s.tokens.red[0], JAIL);
});

/* ---- Normal (classic) mode ---- */
const normal2 = () => createGame({ players: [{ id: 1, name: 'A' }, { id: 2, name: 'B' }], rules: 'normal' });

test('normal mode: star and start squares are safe', () => {
  const s = normal2();
  s.tokens.red[0] = 32; s.tokens.yellow[0] = 8;     // red lands on cell 34 (a star), yellow sits there
  applyRoll(s, 2); applyMove(s, 0);
  assert.equal(s.tokens.yellow[0], 8, 'star is safe');
  const t = normal2();
  t.tokens.red = [-1, -1, -1, -1]; t.tokens.yellow[0] = 26; // yellow on red's start square (cell 0)
  applyRoll(t, 6); applyMove(t, 0);
  assert.equal(t.tokens.yellow[0], 26, 'start square is safe');
});

test('normal mode: captured token returns to the yard, no jail', () => {
  const s = normal2();
  s.tokens.red[0] = 30; s.tokens.yellow[0] = 6;
  applyRoll(s, 2); applyMove(s, 0);
  assert.equal(s.tokens.yellow[0], -1);
});

test('normal mode: blocks are landed on without needing sixes, and are not captured', () => {
  const s = normal2();
  for (let i = 0; i < 2; i++) s.tokens.red[i] = 15;
  s.tokens.yellow[0] = 38;
  s.turn = 1; s.phase = 'move'; s.dice = 3; s.sixes = 0; s.power = 0;
  assert.deepEqual(legalMoves(s), [0]);
  const ev = applyMove(s, 0);
  assert.ok(!ev.some((e) => e.type === 'capture'));
});

test('normal mode: three sixes lose the turn', () => {
  const s = normal2();
  s.tokens.red[0] = 0;
  for (let i = 0; i < 2; i++) { applyRoll(s, 6); applyMove(s, 0); }
  const ev = applyRoll(s, 6);
  assert.ok(ev.some((e) => e.type === 'threeSixes'));
});

test('normal mode AI games finish', () => {
  let seed = 11;
  const rand = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  for (let g = 0; g < 30; g++) {
    const s = createGame({ players: [1, 2, 3, 4].map((id) => ({ id, name: `P${id}` })), rules: 'normal' });
    let steps = 0;
    while (s.phase !== 'over' && steps < 20000) { autoStep(s, rand); steps++; }
    assert.equal(s.phase, 'over');
  }
});

test('a lone movable token moves automatically after the roll (both modes)', () => {
  for (const rules of ['normal', 'hard']) {
    const s = createGame({ players: [{ id: 1, name: 'A' }, { id: 2, name: 'B' }], rules });
    s.tokens.red = [5, -1, -1, -1];                 // only one token can move on a 3
    const ev = applyHumanRoll(s, 3);
    assert.equal(s.tokens.red[0], 8);
    assert.ok(ev.some((e) => e.type === 'move'));
    assert.equal(currentPlayer(s).color, 'yellow');
  }
});

test('with two possible moves the player still chooses', () => {
  const s = two();
  s.tokens.red = [5, 9, -1, -1];
  applyHumanRoll(s, 3);
  assert.equal(s.phase, 'move');
  assert.deepEqual(legalMoves(s), [0, 1]);
});

test('a 6 with the whole team in the yard enters a token automatically', () => {
  const s = two();
  applyHumanRoll(s, 6);
  assert.equal(s.tokens.red.filter((p) => p === 0).length, 1, 'one token entered');
});
