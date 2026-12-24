# Payments Ledger · live demo

The real API is also hosted: https://blessedmasai-payments-ledger-api.vercel.app/docs (send real requests to a real Postgres database).

An interactive, in-browser version of [payments-ledger](https://github.com/Bless4x/payments-ledger), a double-entry payments ledger API built with FastAPI and Postgres.

The visitor opens wallets, deposits money and sends payments, and watches the result as it happens: balances, the journal of debit and credit lines, a trial balance check, and the exact HTTP request and response for every action. A "Break it" section tries the things that go wrong in real payment apps: a double tap or network retry, overspending, 20 payments at once, reusing an idempotency key with a different amount, paying out of the funding account, a missing key, and half a cent.

> **Learning project with made-up people and money.** It runs in your browser and follows the same rules as the real API; the real API and its 83 tests are on GitHub. Nothing is sent to a server, and the data resets when you reload.

## How it relates to the real API

`src/ledger.js` is a JavaScript copy of the rules in the Python project:

| Real project | This demo |
|---|---|
| `app/schemas.py` (Pydantic validation) | `validate()`: same fields, limits and error messages |
| `app/main.py` (routes, `Idempotency-Key` header, error shape) | `Ledger.request()`: same routes, status codes and `{"error": {"code", "message"}}` body |
| `app/ledger.py` (double entry, idempotency, no overdrafts) | `postTransfer()`, `createTransfer()`, `createDeposit()`: same checks in the same order |
| `request_fingerprint()` (SHA-256 of canonical JSON) | `requestFingerprint()`: gives the same hash as the Python code |

What it cannot copy:

- **Real concurrency.** A browser tab runs one request at a time, which is the order Postgres row locks (`SELECT ... FOR UPDATE`) force anyway. The real proof is in the repo's `tests/test_overdraft.py` and `tests/test_idempotency.py`, which fire 10 to 50 requests at once from separate threads at a real server.
- **The database backstop.** In the real system Postgres re-checks every transfer at commit and blocks any update or delete of history.

## Where the numbers come from

There is no dataset. Every balance, total and status code on the page is computed live by `src/ledger.js` from the requests you make. The starting state comes from real requests too: three `POST /accounts` calls (Amina, Brian, Wanjiku) and three `POST /deposits` calls (KES 5,000, 1,500 and 3,000). The "83 tests" figure is the size of the real project's pytest suite.

## Run it

```bash
npm install
npm run dev       # development server
npm test          # rule checks (node scripts/rules.test.mjs)
npm run build     # production build in dist/
npm run preview   # serve the build
```

## Rule checks

`scripts/rules.test.mjs` runs with plain Node (no test framework). It checks:

- 500 random operations (good and bad deposits and transfers, replays, key reuse): after each one, no customer balance is negative, total debits equal total credits, all balances add up to zero, and every transfer has exactly one debit and one credit
- a replay returns an identical response with `Idempotent-Replayed: true` and moves no money
- the same key with a different amount, destination or endpoint is refused with `422 idempotency_key_reused`
- a failed payment does not use up its key
- the funding account cannot be the source or destination of a transfer
- 20 payments against one balance: exactly the affordable number succeed
- cents arithmetic is exact
- validation messages match the real API
- the checks can fail (a hand-made one-sided entry is caught)
- the SHA-256 fingerprint matches Node's `crypto`

## Parity check against the real API

`scripts/rules.test.mjs` only checks the browser ledger against the rules. To check it against the real Python code, `scripts/parity/` replays about 600 seeded requests (valid and invalid deposits and transfers, replays, reused keys, missing keys, bad ids, currencies and references, account and statement reads) through both and compares status code, `Idempotent-Replayed` header and JSON body (ignoring only ids and timestamps):

```bash
node scripts/parity/gen.mjs                                         # runs the browser ledger, saves scripts/parity/cases.json
python scripts/parity/check_against_real_api.py ../path/to/payments-ledger   # runs the real FastAPI app and compares
```

The second step needs the real repo's Python requirements and its Postgres `ledger_test` database (which it wipes, like the repo's own tests). Last run: 607 requests, 0 differences.

## Tech

Vite 5 and React 18, plain JavaScript and CSS. No backend.

## Credits

Built by [Blessed Masai](https://blessedmasai.inkristdesigns.tech).
