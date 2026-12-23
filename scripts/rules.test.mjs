// Checks that the in-browser ledger keeps the same promises as the real API.
// Run with:  node scripts/rules.test.mjs   (or npm test)

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createLedger, FUNDING_ACCOUNT_NAME, requestFingerprint } from '../src/ledger.js';
import { sha256Hex } from '../src/sha256.js';
import { formatKes, kesToAmountField } from '../src/money.js';

let passed = 0;
const results = [];
function test(name, fn) {
  try {
    fn();
    passed++;
    results.push(`  ok   ${name}`);
  } catch (err) {
    results.push(`  FAIL ${name}\n       ${err.message.split('\n').join('\n       ')}`);
    process.exitCode = 1;
  }
}

// A small seeded random generator so every run is the same.
function rng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

let keyCounter = 0;
const key = () => `test-key-${++keyCounter}`;
const post = (L, path, body, k = key()) =>
  L.request({ method: 'POST', path, headers: { 'Content-Type': 'application/json', 'Idempotency-Key': k }, body });

function setup() {
  const L = createLedger();
  for (const name of ['Amina', 'Brian', 'Wanjiku']) {
    const r = L.request({ method: 'POST', path: '/accounts', body: { name, currency: 'KES' } });
    assert.equal(r.status, 201);
  }
  return L;
}

const balances = (L) => Object.fromEntries(L.accounts.map((a) => [a.id, L.balance(a.id)]));

function checkInvariants(L, where = '') {
  for (const a of L.accounts) {
    const b = L.balance(a.id);
    assert.ok(Number.isInteger(b), `balance of ${a.id} is not a whole number ${where}`);
    if (a.kind === 'customer') assert.ok(b >= 0, `customer ${a.id} went negative (${b}) ${where}`);
  }
  let debits = 0;
  let credits = 0;
  for (const e of L.entries) {
    assert.ok(Number.isInteger(e.amount) && e.amount > 0, `entry ${e.id} has a bad amount ${where}`);
    if (e.direction === 'debit') debits += e.amount;
    else credits += e.amount;
  }
  assert.equal(debits, credits, `debits ${debits} != credits ${credits} ${where}`);
  const tb = L.request({ method: 'GET', path: '/ledger/trial-balance' }).body;
  assert.equal(tb.balanced, true, `trial balance says unbalanced ${where}`);
  assert.equal(tb.total_debits, debits);
  const sum = L.accounts.reduce((s, a) => s + L.balance(a.id), 0);
  assert.equal(sum, 0, `all balances should sum to zero, got ${sum} ${where}`);
  for (const t of L.transfers) {
    const lines = L.entries.filter((e) => e.transfer_id === t.id);
    assert.equal(lines.length, 2, `transfer ${t.id} should have exactly 2 entries ${where}`);
    const d = lines.find((e) => e.direction === 'debit');
    const c = lines.find((e) => e.direction === 'credit');
    assert.ok(d && c, `transfer ${t.id} needs one debit and one credit`);
    assert.equal(d.account_id, t.from_account);
    assert.equal(c.account_id, t.to_account);
    assert.equal(d.amount, t.amount);
    assert.equal(c.amount, t.amount);
  }
}

// ---------------------------------------------------------------------------

test('500 random operations: balances never negative, debits always equal credits', () => {
  const L = setup();
  const rand = rng(20261223);
  const pick = (arr) => arr[Math.floor(rand() * arr.length)];
  const sent = []; // earlier successful requests, for replays
  const counts = {};
  for (let i = 0; i < 500; i++) {
    const ids = L.accounts.map((a) => a.id).concat([99]); // 99 does not exist
    const roll = rand();
    let r;
    let kind;
    if (roll < 0.25) {
      kind = 'deposit';
      r = post(L, '/deposits', { account_id: pick(ids), amount: 1 + Math.floor(rand() * 500000), currency: 'KES', reference: 'Top-up' });
    } else if (roll < 0.6) {
      // A sensible payment between two customers, sometimes more than they have.
      kind = 'transfer';
      const customers = L.accounts.filter((a) => a.kind === 'customer').map((a) => a.id);
      const from = pick(customers);
      const to = pick(customers.filter((id) => id !== from));
      const amount = 1 + Math.floor(rand() * (L.balance(from) * 1.3 + 100));
      r = post(L, '/transfers', { from_account_id: from, to_account_id: to, amount, currency: 'KES' });
    } else if (roll < 0.75) {
      // Anything goes: bad amounts, unknown or system accounts, wrong currency.
      kind = 'transfer';
      const amount = pick([1 + Math.floor(rand() * 300000), 0, -5, 10.5, '100', 2_000_000_000_000]);
      r = post(L, '/transfers', { from_account_id: pick(ids), to_account_id: pick(ids), amount, currency: pick(['KES', 'KES', 'KES', 'USD']) });
    } else if (roll < 0.9 && sent.length) {
      kind = 'replay';
      const before = JSON.stringify(balances(L));
      const nEntries = L.entries.length;
      const s = pick(sent);
      r = post(L, s.path, s.body, s.key);
      assert.equal(r.status, 201);
      assert.equal(r.headers['Idempotent-Replayed'], 'true');
      assert.equal(JSON.stringify(r.body), JSON.stringify(s.response));
      assert.equal(L.entries.length, nEntries, 'a replay must not add entries');
      assert.equal(JSON.stringify(balances(L)), before, 'a replay must not move money');
    } else if (sent.length) {
      kind = 'reuse';
      const s = pick(sent);
      const nEntries = L.entries.length;
      r = post(L, s.path, { ...s.body, amount: s.body.amount + 1 }, s.key);
      assert.equal(r.status, 422);
      assert.equal(r.body.error.code, 'idempotency_key_reused');
      assert.equal(L.entries.length, nEntries);
    } else {
      continue;
    }
    counts[`${kind} ${r.status}`] = (counts[`${kind} ${r.status}`] || 0) + 1;
    if (r.status === 201 && !r.headers['Idempotent-Replayed']) {
      const path = kind === 'deposit' ? '/deposits' : '/transfers';
      const req = L.transfers[L.transfers.length - 1];
      // Rebuild the exact body that was sent, so a replay is the same request.
      const body =
        path === '/deposits'
          ? { account_id: req.to_account, amount: req.amount, currency: req.currency, reference: req.reference }
          : { from_account_id: req.from_account, to_account_id: req.to_account, amount: req.amount, currency: req.currency };
      sent.push({ path, key: req.idempotency_key, body, response: r.body });
    }
    checkInvariants(L, `after operation ${i + 1} (${kind})`);
  }
  // Make sure the random run actually exercised the interesting paths.
  for (const must of ['deposit 201', 'transfer 201', 'transfer 422', 'replay 201', 'reuse 422']) {
    assert.ok(counts[must] > 0, `random run never hit "${must}"`);
  }
  test.summary = counts;
});

test('replay returns the identical response and moves no money', () => {
  const L = setup();
  post(L, '/deposits', { account_id: 1, amount: 500000, currency: 'KES', reference: 'M-Pesa top-up' });
  const body = { from_account_id: 1, to_account_id: 2, amount: 120000, currency: 'KES', reference: 'Rent share' };
  const first = post(L, '/transfers', body, 'rent-2026-12');
  assert.equal(first.status, 201);
  assert.equal(first.headers['Idempotent-Replayed'], undefined);
  const before = balances(L);
  const nEntries = L.entries.length;
  // Same body with the fields in a different order: still the same request.
  const again = post(L, '/transfers', { reference: 'Rent share', currency: 'KES', amount: 120000, to_account_id: 2, from_account_id: 1 }, 'rent-2026-12');
  assert.equal(again.status, 201);
  assert.equal(again.headers['Idempotent-Replayed'], 'true');
  assert.equal(JSON.stringify(again.body), JSON.stringify(first.body));
  assert.deepEqual(balances(L), before);
  assert.equal(L.entries.length, nEntries);
  assert.equal(L.balance(1), 380000);
  assert.equal(L.balance(2), 120000);
});

test('leaving "reference" out and sending "reference": null give the same fingerprint', () => {
  const L = setup();
  post(L, '/deposits', { account_id: 1, amount: 1000, currency: 'KES' });
  const a = post(L, '/transfers', { from_account_id: 1, to_account_id: 2, amount: 100, currency: 'KES' }, 'k-null');
  const b = post(L, '/transfers', { from_account_id: 1, to_account_id: 2, amount: 100, currency: 'KES', reference: null }, 'k-null');
  assert.equal(a.status, 201);
  assert.equal(b.headers['Idempotent-Replayed'], 'true');
});

test('same key with a different body is rejected (amount, destination, endpoint)', () => {
  const L = setup();
  post(L, '/deposits', { account_id: 1, amount: 100000, currency: 'KES' });
  const body = { from_account_id: 1, to_account_id: 2, amount: 5000, currency: 'KES' };
  assert.equal(post(L, '/transfers', body, 'K1').status, 201);
  const n = L.entries.length;
  for (const [path, b] of [
    ['/transfers', { ...body, amount: 5001 }],
    ['/transfers', { ...body, to_account_id: 3 }],
    ['/deposits', { account_id: 2, amount: 5000, currency: 'KES' }],
  ]) {
    const r = post(L, path, b, 'K1');
    assert.equal(r.status, 422);
    assert.deepEqual(r.body, {
      error: {
        code: 'idempotency_key_reused',
        message: 'This Idempotency-Key was already used with a different request. Use a new key for a new payment.',
      },
    });
  }
  assert.equal(L.entries.length, n);
});

test('a failed payment does not use up its key', () => {
  const L = setup();
  const r1 = post(L, '/transfers', { from_account_id: 1, to_account_id: 2, amount: 5000, currency: 'KES' }, 'K2');
  assert.equal(r1.body.error.code, 'insufficient_funds');
  assert.equal(r1.body.error.message, 'Account 1 has 0 available but the transfer needs 5000 (amounts in minor units, e.g. cents).');
  post(L, '/deposits', { account_id: 1, amount: 5000, currency: 'KES' });
  const r2 = post(L, '/transfers', { from_account_id: 1, to_account_id: 2, amount: 5000, currency: 'KES' }, 'K2');
  assert.equal(r2.status, 201);
  assert.equal(r2.headers['Idempotent-Replayed'], undefined);
});

test('the funding account cannot be the source (or destination) of a transfer', () => {
  const L = setup();
  post(L, '/deposits', { account_id: 1, amount: 5000, currency: 'KES' });
  const funding = L.accounts.find((a) => a.name === FUNDING_ACCOUNT_NAME);
  assert.equal(funding.kind, 'system');
  assert.equal(funding.id, 4);
  const before = balances(L);
  const r = post(L, '/transfers', { from_account_id: funding.id, to_account_id: 2, amount: 100000000, currency: 'KES' });
  assert.equal(r.status, 422);
  assert.equal(r.body.error.code, 'system_account');
  assert.equal(r.body.error.message, 'Account 4 is an internal system account. Transfers can only move money between customer accounts.');
  const r2 = post(L, '/transfers', { from_account_id: 1, to_account_id: funding.id, amount: 100, currency: 'KES' });
  assert.equal(r2.body.error.code, 'system_account');
  const r3 = post(L, '/deposits', { account_id: funding.id, amount: 100, currency: 'KES' });
  assert.equal(r3.body.error.code, 'system_account');
  assert.deepEqual(balances(L), before);
  // Deposits are the one way in, and they leave the funding account negative on purpose.
  assert.equal(L.balance(funding.id), -5000);
});

test('20 payments against one balance: exactly the affordable number succeed', () => {
  const L = setup();
  post(L, '/deposits', { account_id: 3, amount: 300000, currency: 'KES' });
  const results = [];
  for (let i = 0; i < 20; i++) results.push(post(L, '/transfers', { from_account_id: 3, to_account_id: 1, amount: 70000, currency: 'KES' }));
  const ok = results.filter((r) => r.status === 201).length;
  assert.equal(ok, 4); // 4 x 700 = 2,800 of 3,000
  assert.equal(results.filter((r) => r.body.error?.code === 'insufficient_funds').length, 16);
  assert.equal(L.balance(3), 20000);
  checkInvariants(L);
});

test('cents arithmetic is exact', () => {
  assert.notEqual(0.1 + 0.2, 0.3); // why floats are not used for money
  assert.equal(kesToAmountField('0.10') + kesToAmountField('0.20'), kesToAmountField('0.30'));
  assert.equal(kesToAmountField('1,200.50'), 120050);
  assert.equal(kesToAmountField('0.01'), 1);
  assert.equal(kesToAmountField('5'), 500);
  assert.equal(kesToAmountField('12.345'), 1234.5);
  assert.equal(kesToAmountField(''), undefined);
  assert.equal(kesToAmountField('abc'), 'abc');
  assert.equal(formatKes(120050), 'KES 1,200.50');
  assert.equal(formatKes(-500000), '-KES 5,000.00');
  assert.equal(formatKes(1), 'KES 0.01');
  assert.equal(formatKes(1_000_000_000_000), 'KES 10,000,000,000.00');

  // 1,000 deposits of 10 cents and 1,000 transfers of 1 cent add up exactly.
  const L = setup();
  for (let i = 0; i < 1000; i++) post(L, '/deposits', { account_id: 1, amount: 10, currency: 'KES' });
  for (let i = 0; i < 1000; i++) post(L, '/transfers', { from_account_id: 1, to_account_id: 2, amount: 1, currency: 'KES' });
  assert.equal(L.balance(1), 9000);
  assert.equal(L.balance(2), 1000);
  assert.equal(formatKes(L.balance(1)), 'KES 90.00');
  checkInvariants(L);
});

test('validation errors use the real API messages', () => {
  const L = setup();
  const msg = (body, path = '/transfers') => post(L, path, body).body.error;
  const base = { from_account_id: 1, to_account_id: 2, amount: 100, currency: 'KES' };
  assert.deepEqual(msg({ ...base, amount: 10.5 }), { code: 'validation_error', message: 'amount: Input should be a valid integer' });
  assert.equal(msg({ ...base, amount: '100' }).message, 'amount: Input should be a valid integer');
  assert.equal(msg({ ...base, amount: true }).message, 'amount: Input should be a valid integer');
  assert.equal(msg({ ...base, amount: 0 }).message, 'amount: Input should be greater than 0');
  assert.equal(msg({ ...base, amount: 10 ** 13 }).message, 'amount: Input should be less than or equal to 1000000000000');
  assert.equal(msg({ ...base, currency: 'kes' }).message, "currency: String should match pattern '^[A-Z]{3}$'");
  assert.equal(msg({ ...base, from_account_id: 0 }).message, 'from_account_id: Input should be greater than or equal to 1');
  assert.equal(msg({ ...base, extra: 1 }).message, 'extra: Extra inputs are not permitted');
  assert.equal(msg({ amount: 100 }).message, 'from_account_id: Field required; to_account_id: Field required; currency: Field required');
  assert.equal(msg({ ...base, reference: 'line\nbreak' }).message, "reference: String should match pattern '^[^\\x00-\\x1f\\x7f]*$'");
  assert.equal(msg({ ...base, from_account_id: 2 }).code, 'same_account');
  assert.equal(msg({ ...base, to_account_id: 42 }).message, 'Account 42 does not exist.');
  assert.equal(msg({ ...base, currency: 'USD' }).message, 'Both accounts must hold USD. Account 1 holds KES, account 2 holds KES.');
  const noKey = L.request({ method: 'POST', path: '/transfers', headers: {}, body: base });
  assert.equal(noKey.status, 400);
  assert.equal(noKey.body.error.code, 'missing_idempotency_key');
  const longKey = post(L, '/transfers', base, 'x'.repeat(256));
  assert.equal(longKey.body.error.code, 'invalid_idempotency_key');
  assert.equal(L.request({ method: 'POST', path: '/accounts', body: { name: '   ', currency: 'KES' } }).body.error.message, 'name: String should have at least 1 character');
  assert.equal(L.entries.length, 0);
});

test('the checks above can fail: a hand-made one-sided entry is caught', () => {
  const L = setup();
  post(L, '/deposits', { account_id: 1, amount: 5000, currency: 'KES' });
  L.entries.push({ id: 999, transfer_id: L.transfers[0].id, account_id: 2, direction: 'credit', amount: 100, created_at: '' });
  assert.throws(() => checkInvariants(L), /debits .* != credits/);
  assert.equal(L.request({ method: 'GET', path: '/ledger/trial-balance' }).body.balanced, false);
});

test('request fingerprint is SHA-256 of the canonical JSON, like the Python code', () => {
  for (const s of ['', 'abc', 'x'.repeat(1000), 'Malipo ya kodi ✓']) {
    assert.equal(sha256Hex(s), createHash('sha256').update(s, 'utf8').digest('hex'));
  }
  // json.dumps({"endpoint": "POST /transfers", "body": {...}}, sort_keys=True, separators=(",", ":"))
  const canonical = '{"body":{"amount":100,"currency":"KES","from_account_id":1,"reference":null,"to_account_id":2},"endpoint":"POST /transfers"}';
  assert.equal(
    requestFingerprint('POST /transfers', { from_account_id: 1, to_account_id: 2, amount: 100, currency: 'KES', reference: null }),
    createHash('sha256').update(canonical).digest('hex')
  );
});

console.log(results.join('\n'));
if (test.summary) console.log('\n  random run outcomes:', JSON.stringify(test.summary));
console.log(`\n${passed} passed, ${results.length - passed} failed`);
