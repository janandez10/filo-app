import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseUgPhone, passwordProblems, validateUsername, validateEmail } from '../server/validators.js';

test('MTN and Airtel Uganda numbers in every common format', () => {
  assert.deepEqual(parseUgPhone('0772123456'), { e164: '+256772123456', network: 'MTN', local: '0772123456' });
  assert.equal(parseUgPhone('+256 701 234 567').network, 'Airtel');
  assert.equal(parseUgPhone('256751234567').network, 'Airtel');
  assert.equal(parseUgPhone('781234567').network, 'MTN');
  assert.equal(parseUgPhone('0741-234-567').network, 'Airtel');
});

test('other networks and invalid numbers are rejected', () => {
  assert.ok(parseUgPhone('0712345678').error, 'UTL');
  assert.ok(parseUgPhone('0392123456').error, 'landline');
  assert.ok(parseUgPhone('077212345').error, 'too short');
  assert.ok(parseUgPhone('+254712345678').error, 'Kenya');
});

test('strong password rules', () => {
  assert.deepEqual(passwordProblems('Str0ng!Pass'), []);
  assert.ok(passwordProblems('short1!').includes('at least 8 characters'));
  assert.ok(passwordProblems('alllowercase1!').includes('an uppercase letter'));
  assert.ok(passwordProblems('NoSymbols123').length === 1);
  assert.ok(passwordProblems('Janan!123x', 'janan').includes('not contain your username'));
});

test('usernames', () => {
  assert.equal(validateUsername('Janandez'), null);
  assert.ok(validateUsername('1abc'));
  assert.ok(validateUsername('ab'));
  assert.ok(validateUsername('bad name'));
});

test('email syntax', async () => {
  assert.equal(await validateEmail('player@example.com', { mxCheck: false }), null);
  assert.ok(await validateEmail('not-an-email', { mxCheck: false }));
  assert.ok(await validateEmail('a@b', { mxCheck: false }));
});
