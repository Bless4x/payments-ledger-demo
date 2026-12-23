// An in-browser copy of the payments-ledger API's rules.
//
// The real project (github.com/Bless4x/payments-ledger) is FastAPI + Postgres.
// This file follows the same rules, in the same order, with the same status
// codes, error codes and messages:
//
//   app/schemas.py  -> validate()            (request shapes, 422 validation_error)
//   app/main.py     -> Ledger.request()      (routes, Idempotency-Key header)
//   app/ledger.py   -> postTransfer() etc.   (double entry, idempotency, no overdrafts)
//
// Money is always a whole number of minor units (cents): 1,250.50 KES is 125050.
// Nothing here is ever edited or deleted: transfers and entries are append-only.

import { sha256Hex } from './sha256.js';

export const FUNDING_ACCOUNT_NAME = 'Funding / Cash in';
export const MAX_AMOUNT = 1_000_000_000_000; // 10 billion in major units
export const BIGINT_MAX = 9223372036854775807n;
const NO_CONTROL_CHARS = /^[^\x00-\x1f\x7f]*$/;
const NO_CONTROL_CHARS_TEXT = '^[^\\x00-\\x1f\\x7f]*$';
const CURRENCY = /^[A-Z]{3}$/;

export class LedgerError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

function defaultUuid() {
  const c = globalThis.crypto;
  if (c && typeof c.randomUUID === 'function') return c.randomUUID();
  const b = new Uint8Array(16);
  if (c && typeof c.getRandomValues === 'function') c.getRandomValues(b);
  else for (let i = 0; i < 16; i++) b[i] = Math.floor(Math.random() * 256);
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const hex = Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export const newKey = () => defaultUuid();

// ---------------------------------------------------------------------------
// Request fingerprint: same as request_fingerprint() in app/ledger.py.
// Python's json.dumps(sort_keys=True, separators=(",", ":")) with ASCII-only
// output, then SHA-256.
// ---------------------------------------------------------------------------

function canonicalJson(value) {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value).replace(/[\u007f-\uffff]/g, (ch) => '\\u' + ch.charCodeAt(0).toString(16).padStart(4, '0'));
  }
  if (Array.isArray(value)) return '[' + value.map(canonicalJson).join(',') + ']';
  const keys = Object.keys(value).sort();
  return '{' + keys.map((k) => canonicalJson(k) + ':' + canonicalJson(value[k])).join(',') + '}';
}

export function requestFingerprint(endpoint, payload) {
  return sha256Hex(canonicalJson({ endpoint, body: payload }));
}

// ---------------------------------------------------------------------------
// Validation: mirrors the Pydantic models in app/schemas.py and the message
// format of handle_validation_error() in app/main.py ("field: message; ...").
// ---------------------------------------------------------------------------

const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const codePoints = (s) => [...s].length;

function checkStrictInt(v, { gt, ge, le }) {
  if (typeof v !== 'number' || !Number.isInteger(v)) return 'Input should be a valid integer';
  if (gt !== undefined && !(v > gt)) return `Input should be greater than ${gt}`;
  if (ge !== undefined && !(v >= ge)) return `Input should be greater than or equal to ${ge}`;
  if (le !== undefined && BigInt(v) > BigInt(le)) return `Input should be less than or equal to ${le}`;
  return null;
}

const FIELD_RULES = {
  amount(v) {
    return checkStrictInt(v, { gt: 0, le: MAX_AMOUNT });
  },
  accountId(v) {
    return checkStrictInt(v, { ge: 1, le: BIGINT_MAX });
  },
  currency(v) {
    if (typeof v !== 'string') return 'Input should be a valid string';
    if (!CURRENCY.test(v)) return "String should match pattern '^[A-Z]{3}$'";
    return null;
  },
  reference(v) {
    if (v === null) return null;
    if (typeof v !== 'string') return 'Input should be a valid string';
    if (codePoints(v) > 140) return 'String should have at most 140 characters';
    if (!NO_CONTROL_CHARS.test(v)) return `String should match pattern '${NO_CONTROL_CHARS_TEXT}'`;
    return null;
  },
  name(v) {
    if (typeof v !== 'string') return 'Input should be a valid string';
    const s = v.trim();
    if (codePoints(s) < 1) return 'String should have at least 1 character';
    if (codePoints(s) > 100) return 'String should have at most 100 characters';
    if (!NO_CONTROL_CHARS.test(s)) return `String should match pattern '${NO_CONTROL_CHARS_TEXT}'`;
    return null;
  },
};

// field name -> [rule, required?]
const MODELS = {
  AccountCreate: [
    ['name', 'name', true],
    ['currency', 'currency', true],
  ],
  TransferCreate: [
    ['from_account_id', 'accountId', true],
    ['to_account_id', 'accountId', true],
    ['amount', 'amount', true],
    ['currency', 'currency', true],
    ['reference', 'reference', false],
  ],
  DepositCreate: [
    ['account_id', 'accountId', true],
    ['amount', 'amount', true],
    ['currency', 'currency', true],
    ['reference', 'reference', false],
  ],
};

/** Returns { data } (the model_dump()) or throws a 422 validation_error. */
export function validate(modelName, body) {
  if (!isPlainObject(body)) {
    throw new LedgerError(422, 'validation_error', 'Input should be a valid dictionary or object to extract fields from');
  }
  const fields = MODELS[modelName];
  const problems = [];
  const data = {};
  for (const [field, rule, required] of fields) {
    if (!(field in body) || body[field] === undefined) {
      if (required) problems.push(`${field}: Field required`);
      else data[field] = null;
      continue;
    }
    const msg = FIELD_RULES[rule](body[field]);
    if (msg) problems.push(`${field}: ${msg}`);
    else data[field] = rule === 'name' ? body[field].trim() : body[field];
  }
  const known = new Set(fields.map((f) => f[0]));
  for (const key of Object.keys(body)) {
    if (!known.has(key)) problems.push(`${key}: Extra inputs are not permitted`);
  }
  if (problems.length) throw new LedgerError(422, 'validation_error', problems.join('; '));
  return data;
}

function requireKey(key) {
  if (key === undefined || key === null || !String(key).trim()) {
    throw new LedgerError(400, 'missing_idempotency_key', 'Send an Idempotency-Key header with every payment request.');
  }
  if (codePoints(String(key)) > 255) {
    throw new LedgerError(400, 'invalid_idempotency_key', 'Idempotency-Key must be 255 characters or fewer.');
  }
  return String(key);
}

function headerValue(headers, name) {
  const wanted = name.toLowerCase();
  for (const [k, v] of Object.entries(headers || {})) if (k.toLowerCase() === wanted) return v;
  return undefined;
}

function parsePathId(raw, name = 'account_id') {
  if (!/^[+-]?\d+$/.test(raw)) {
    throw new LedgerError(422, 'validation_error', `path.${name}: Input should be a valid integer, unable to parse string as an integer`);
  }
  const big = BigInt(raw);
  if (big < 1n) throw new LedgerError(422, 'validation_error', `path.${name}: Input should be greater than or equal to 1`);
  if (big > BIGINT_MAX) throw new LedgerError(422, 'validation_error', `path.${name}: Input should be less than or equal to ${BIGINT_MAX}`);
  return Number(big);
}

// ---------------------------------------------------------------------------
// The ledger itself
// ---------------------------------------------------------------------------

export class Ledger {
  constructor({ now = () => new Date(), uuid = defaultUuid } = {}) {
    this.now = now;
    this.uuid = uuid;
    this.accounts = []; // { id, name, currency, kind, allow_negative, created_at }
    this.transfers = []; // { id, idempotency_key, request_hash, from_account, to_account, amount, currency, reference, status, created_at }
    this.entries = []; // { id, transfer_id, account_id, direction, amount, created_at }
    this.nextAccountId = 1;
    this.nextEntryId = 1;
  }

  // ---- reading -------------------------------------------------------------

  account(id) {
    return this.accounts.find((a) => a.id === id) || null;
  }

  fundingAccount(currency = 'KES') {
    return this.accounts.find((a) => a.kind === 'system' && a.name === FUNDING_ACCOUNT_NAME && a.currency === currency) || null;
  }

  /** Balance = credits - debits, always computed from the entries. */
  balance(accountId) {
    let total = 0;
    for (const e of this.entries) {
      if (e.account_id === accountId) total += e.direction === 'credit' ? e.amount : -e.amount;
    }
    return total;
  }

  accountOut(a) {
    return {
      id: a.id,
      name: a.name,
      currency: a.currency,
      kind: a.kind,
      allow_negative: a.allow_negative,
      balance: this.balance(a.id),
      created_at: a.created_at,
    };
  }

  trialBalance() {
    const byCur = new Map();
    for (const e of this.entries) {
      const cur = this.account(e.account_id).currency;
      if (!byCur.has(cur)) byCur.set(cur, { currency: cur, total_debits: 0, total_credits: 0 });
      const row = byCur.get(cur);
      if (e.direction === 'debit') row.total_debits += e.amount;
      else row.total_credits += e.amount;
    }
    const by_currency = [...byCur.values()]
      .sort((a, b) => (a.currency < b.currency ? -1 : 1))
      .map((r) => ({ ...r, balanced: r.total_debits === r.total_credits }));
    const total_debits = by_currency.reduce((s, c) => s + c.total_debits, 0);
    const total_credits = by_currency.reduce((s, c) => s + c.total_credits, 0);
    return {
      total_debits,
      total_credits,
      balanced: total_debits === total_credits && by_currency.every((c) => c.balanced),
      by_currency,
    };
  }

  statement(accountId, limit = 100) {
    const a = this.account(accountId);
    if (!a) throw new LedgerError(404, 'account_not_found', `Account ${accountId} does not exist.`);
    let running = 0;
    const rows = [];
    for (const e of this.entries) {
      if (e.account_id !== accountId) continue;
      running += e.direction === 'credit' ? e.amount : -e.amount;
      const t = this.transfers.find((x) => x.id === e.transfer_id);
      rows.push({
        id: e.id,
        transfer_id: e.transfer_id,
        direction: e.direction,
        amount: e.amount,
        balance_after: running,
        counterparty_account_id: t.from_account === accountId ? t.to_account : t.from_account,
        reference: t.reference,
        created_at: e.created_at,
      });
    }
    return { account_id: accountId, currency: a.currency, balance: this.balance(accountId), entries: rows.reverse().slice(0, limit) };
  }

  static transferOut(t) {
    return {
      id: t.id,
      from_account_id: t.from_account,
      to_account_id: t.to_account,
      amount: t.amount,
      currency: t.currency,
      reference: t.reference,
      status: t.status,
      created_at: t.created_at,
    };
  }

  // ---- writing -------------------------------------------------------------

  createAccount(name, currency) {
    const a = {
      id: this.nextAccountId++,
      name,
      currency,
      kind: 'customer',
      allow_negative: false,
      created_at: this.now().toISOString(),
    };
    this.accounts.push(a);
    return this.accountOut(a);
  }

  findByKey(key) {
    return this.transfers.find((t) => t.idempotency_key === key) || null;
  }

  replay(existing, requestHash) {
    if (existing.request_hash !== requestHash) {
      throw new LedgerError(
        422,
        'idempotency_key_reused',
        'This Idempotency-Key was already used with a different request. Use a new key for a new payment.'
      );
    }
    return { transfer: Ledger.transferOut(existing), replayed: true };
  }

  /**
   * Same steps, in the same order, as post_transfer() in app/ledger.py.
   * Every check runs before anything is written, so a failure leaves no
   * trace: just like the real transaction rolling back. In particular a
   * failed payment does not use up its Idempotency-Key.
   */
  postTransfer({ idempotencyKey, requestHash, fromId, toId, amount, currency, reference, systemPayerAllowed = false }) {
    // 1. Seen this key before? Then answer from the stored result.
    const existing = this.findByKey(idempotencyKey);
    if (existing) return this.replay(existing, requestHash);

    // 2. Basic rules that do not need locks.
    if (amount <= 0) throw new LedgerError(422, 'invalid_amount', 'Amount must be a positive whole number of minor units.');
    if (fromId === toId) throw new LedgerError(422, 'same_account', 'Cannot transfer money to the same account.');

    // 3. "Lock" both accounts. The browser runs one request at a time, which
    //    is what SELECT ... FOR UPDATE forces Postgres to do for one account.
    for (const id of [fromId, toId]) {
      if (!this.account(id)) throw new LedgerError(404, 'account_not_found', `Account ${id} does not exist.`);
    }
    const source = this.account(fromId);
    const destination = this.account(toId);
    for (const acct of [source, destination]) {
      if (acct.kind !== 'customer' && !(acct === source && systemPayerAllowed)) {
        throw new LedgerError(
          422,
          'system_account',
          `Account ${acct.id} is an internal system account. Transfers can only move money between customer accounts.`
        );
      }
    }
    if (source.currency !== currency || destination.currency !== currency) {
      throw new LedgerError(
        422,
        'currency_mismatch',
        `Both accounts must hold ${currency}. Account ${source.id} holds ${source.currency}, account ${destination.id} holds ${destination.currency}.`
      );
    }

    // 5. No overdrafts (checked before the key is stored, because in the real
    //    API a failure here rolls the stored key back too).
    if (!source.allow_negative) {
      const balance = this.balance(fromId);
      if (balance < amount) {
        throw new LedgerError(
          422,
          'insufficient_funds',
          `Account ${fromId} has ${balance} available but the transfer needs ${amount} (amounts in minor units, e.g. cents).`
        );
      }
    }

    // 4 + 6. Claim the key and write one debit and one credit, same amount.
    const createdAt = this.now().toISOString();
    const t = {
      id: this.uuid(),
      idempotency_key: idempotencyKey,
      request_hash: requestHash,
      from_account: fromId,
      to_account: toId,
      amount,
      currency,
      reference,
      status: 'posted',
      created_at: createdAt,
    };
    this.transfers.push(t);
    this.entries.push(
      { id: this.nextEntryId++, transfer_id: t.id, account_id: fromId, direction: 'debit', amount, created_at: createdAt },
      { id: this.nextEntryId++, transfer_id: t.id, account_id: toId, direction: 'credit', amount, created_at: createdAt }
    );
    return { transfer: Ledger.transferOut(t), replayed: false };
  }

  createTransfer(key, body) {
    const requestHash = requestFingerprint('POST /transfers', body);
    return this.postTransfer({
      idempotencyKey: key,
      requestHash,
      fromId: body.from_account_id,
      toId: body.to_account_id,
      amount: body.amount,
      currency: body.currency,
      reference: body.reference ?? null,
    });
  }

  createDeposit(key, body) {
    const requestHash = requestFingerprint('POST /deposits', body);
    const existing = this.findByKey(key);
    if (existing) return this.replay(existing, requestHash);

    const account = this.account(body.account_id);
    if (!account) throw new LedgerError(404, 'account_not_found', `Account ${body.account_id} does not exist.`);
    if (account.kind !== 'customer') {
      throw new LedgerError(422, 'system_account', `Account ${account.id} is an internal system account. Deposit into a customer account.`);
    }
    if (account.currency !== body.currency) {
      throw new LedgerError(422, 'currency_mismatch', `Account ${account.id} holds ${account.currency}, not ${body.currency}.`);
    }

    // Find (or create once) the system account money is deposited from.
    let funding = this.fundingAccount(body.currency);
    if (!funding) {
      funding = {
        id: this.nextAccountId++,
        name: FUNDING_ACCOUNT_NAME,
        currency: body.currency,
        kind: 'system',
        allow_negative: true,
        created_at: this.now().toISOString(),
      };
      this.accounts.push(funding);
    }
    return this.postTransfer({
      idempotencyKey: key,
      requestHash,
      fromId: funding.id,
      toId: body.account_id,
      amount: body.amount,
      currency: body.currency,
      reference: body.reference === null || body.reference === undefined ? 'Deposit' : body.reference,
      systemPayerAllowed: true,
    });
  }

  // ---- HTTP-style front door (app/main.py) ---------------------------------

  /**
   * request({ method, path, headers, body }) -> { status, headers, body }
   * Never throws: every failure becomes the API's error shape
   * {"error": {"code": ..., "message": ...}}.
   */
  request({ method, path, headers = {}, body }) {
    try {
      return this.route(method.toUpperCase(), path, headers, body);
    } catch (err) {
      if (err instanceof LedgerError) {
        return { status: err.status, headers: {}, body: { error: { code: err.code, message: err.message } } };
      }
      return {
        status: 500,
        headers: {},
        body: {
          error: {
            code: 'internal_error',
            message: 'Something went wrong on our side. It is safe to retry a payment with the same Idempotency-Key.',
          },
        },
      };
    }
  }

  route(method, path, headers, body) {
    const posted = (result) => ({
      status: 201,
      headers: result.replayed ? { 'Idempotent-Replayed': 'true' } : {},
      body: result.transfer,
    });
    const ok = (b, status = 200) => ({ status, headers: {}, body: b });
    const notAllowed = () => {
      throw new LedgerError(405, 'method_not_allowed', 'Method Not Allowed');
    };
    const [pathname, query = ''] = path.split('?');
    let m;

    if (pathname === '/accounts') {
      if (method !== 'POST') notAllowed();
      const data = validate('AccountCreate', body);
      return ok(this.createAccount(data.name, data.currency), 201);
    }
    if ((m = pathname.match(/^\/accounts\/([^/]+)$/))) {
      if (method !== 'GET') notAllowed();
      const id = parsePathId(decodeURIComponent(m[1]));
      const a = this.account(id);
      if (!a) throw new LedgerError(404, 'account_not_found', `Account ${id} does not exist.`);
      return ok(this.accountOut(a));
    }
    if ((m = pathname.match(/^\/accounts\/([^/]+)\/entries$/))) {
      if (method !== 'GET') notAllowed();
      const id = parsePathId(decodeURIComponent(m[1]));
      const limitRaw = new URLSearchParams(query).get('limit');
      let limit = 100;
      if (limitRaw !== null) {
        if (!/^[+-]?\d+$/.test(limitRaw)) {
          throw new LedgerError(422, 'validation_error', 'query.limit: Input should be a valid integer, unable to parse string as an integer');
        }
        limit = Number(limitRaw);
        if (limit < 1) throw new LedgerError(422, 'validation_error', 'query.limit: Input should be greater than or equal to 1');
        if (limit > 1000) throw new LedgerError(422, 'validation_error', 'query.limit: Input should be less than or equal to 1000');
      }
      return ok(this.statement(id, limit));
    }
    if (pathname === '/transfers') {
      if (method !== 'POST') notAllowed();
      const data = validate('TransferCreate', body);
      const key = requireKey(headerValue(headers, 'Idempotency-Key'));
      return posted(this.createTransfer(key, data));
    }
    if ((m = pathname.match(/^\/transfers\/([^/]+)$/))) {
      if (method !== 'GET') notAllowed();
      const t = this.transfers.find((x) => x.id === m[1].toLowerCase());
      if (!t) {
        if (!/^[0-9a-f]{8}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{12}$/i.test(m[1])) {
          throw new LedgerError(422, 'validation_error', 'path.transfer_id: Input should be a valid UUID');
        }
        throw new LedgerError(404, 'transfer_not_found', `Transfer ${m[1]} does not exist.`);
      }
      return ok(Ledger.transferOut(t));
    }
    if (pathname === '/deposits') {
      if (method !== 'POST') notAllowed();
      const data = validate('DepositCreate', body);
      const key = requireKey(headerValue(headers, 'Idempotency-Key'));
      return posted(this.createDeposit(key, data));
    }
    if (pathname === '/ledger/trial-balance') {
      if (method !== 'GET') notAllowed();
      return ok(this.trialBalance());
    }
    if (pathname === '/health') {
      if (method !== 'GET') notAllowed();
      return ok({ status: 'ok', database: 'ok' });
    }
    throw new LedgerError(404, 'not_found', 'Not Found');
  }
}

export const createLedger = (opts) => new Ledger(opts);
