// Step 1 of the parity check: build ~600 seeded requests (good and bad),
// run them through the in-browser ledger, and save requests + responses.
// Step 2 (check_against_real_api.py) replays them against the real FastAPI app.
//   node scripts/parity/gen.mjs
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createLedger } from '../../src/ledger.js';
const OUT = fileURLToPath(new URL('./cases.json', import.meta.url));
let s = 12345;
const rand = () => { s = (s * 1103515245 + 12345) % 2147483648; return s / 2147483648; };
const pick = (a) => a[Math.floor(rand() * a.length)];
const reqs = [];
for (const name of ['Amina', 'Brian', 'Wanjiku', '  Otieno  ']) reqs.push({ method: 'POST', path: '/accounts', body: { name, currency: 'KES' } });
reqs.push({ method: 'POST', path: '/accounts', body: { name: 'Dollar', currency: 'USD' } });
reqs.push({ method: 'POST', path: '/accounts', body: { name: '', currency: 'kes' } });
reqs.push({ method: 'POST', path: '/accounts', body: { name: 'x'.repeat(101), currency: 'KES', extra: 1 } });
const keys = [];
const amounts = [100, 5000, 70000, 500000, 0, -5, 10.5, '100', true, null, 1e12, 1e12 + 1, 123456];
const ids = [1, 2, 3, 4, 5, 6, 7, 99, 0, '1'];
const curs = ['KES', 'KES', 'KES', 'USD', 'kes', 'KESX', 5];
const refs = [undefined, undefined, null, 'Rent', 'line\nbreak', 'r'.repeat(141), 'Malipo ✓'];
for (let i = 0; i < 600; i++) {
  const r = rand();
  let k = rand() < 0.2 && keys.length ? pick(keys) : `k-${i}`;
  if (rand() < 0.03) k = undefined; else if (rand() < 0.02) k = '   '; else if (rand() < 0.01) k = 'z'.repeat(256);
  const headers = k === undefined ? {} : { 'Idempotency-Key': k };
  keys.push(k ?? 'k-x');
  let body;
  if (r < 0.35) {
    body = { account_id: rand() < 0.85 ? pick([1, 2, 3, 4, 5]) : pick(ids), amount: rand() < 0.85 ? pick([5000, 70000, 500000, 123456]) : pick(amounts), currency: rand() < 0.85 ? 'KES' : pick(curs) };
    const ref = pick(refs); if (ref !== undefined) body.reference = ref;
    if (rand() < 0.02) body.foo = 'bar';
    reqs.push({ method: 'POST', path: '/deposits', headers, body });
  } else if (r < 0.9) {
    body = { from_account_id: rand() < 0.85 ? pick([1, 2, 3, 4]) : pick(ids), to_account_id: rand() < 0.85 ? pick([1, 2, 3, 4]) : pick(ids), amount: rand() < 0.85 ? pick([100, 5000, 70000, 123456]) : pick(amounts), currency: rand() < 0.9 ? 'KES' : pick(curs) };
    const ref = pick(refs); if (ref !== undefined) body.reference = ref;
    if (rand() < 0.03) delete body.amount;
    reqs.push({ method: 'POST', path: '/transfers', headers, body });
  } else {
    reqs.push({ method: 'GET', path: pick(['/accounts/1', '/accounts/3', '/accounts/99', '/accounts/0', '/accounts/abc', '/accounts/2/entries?limit=3', '/ledger/trial-balance']) });
  }
}
const L = createLedger();
const out = reqs.map((q) => {
  const res = L.request(q);
  return { req: q, res };
});
writeFileSync(OUT, JSON.stringify(out));
console.log('cases', out.length);
