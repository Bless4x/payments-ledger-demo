import React, { useMemo, useRef, useState } from 'react';
import { createLedger, newKey, FUNDING_ACCOUNT_NAME, MAX_AMOUNT } from './ledger.js';
import { formatKes, groupDigits, kesToAmountField } from './money.js';
import { Exchange, Field, Money, StatusPill } from './components.jsx';
import HowItWorks from './HowItWorks.jsx';

const PORTFOLIO = 'https://blessedmasai.inkristdesigns.tech';
const REPO = 'https://github.com/Bless4x/payments-ledger';
const LIVE_API = 'https://blessedmasai-payments-ledger-api.vercel.app/docs';
const JSON_HEADERS = { 'Content-Type': 'application/json' };

const SEED_ACCOUNTS = ['Amina', 'Brian', 'Wanjiku'];
const SEED_DEPOSITS = [
  [1, 500000, 'M-Pesa top-up'],
  [2, 150000, 'Salary'],
  [3, 300000, 'M-Pesa top-up'],
];

const time = (d) => d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', second: '2-digit' });

/** One call into the ledger, kept for the log. */
function call(ledger, req, label) {
  const res = ledger.request(req);
  return { id: newKey(), at: new Date(), label, req, res };
}

function seed() {
  const ledger = createLedger();
  const log = [];
  for (const name of SEED_ACCOUNTS) {
    log.push(call(ledger, { method: 'POST', path: '/accounts', headers: JSON_HEADERS, body: { name, currency: 'KES' } }, 'Setup: open account'));
  }
  for (const [account_id, amount, reference] of SEED_DEPOSITS) {
    log.push(
      call(
        ledger,
        {
          method: 'POST',
          path: '/deposits',
          headers: { ...JSON_HEADERS, 'Idempotency-Key': newKey() },
          body: { account_id, amount, currency: 'KES', reference },
        },
        'Setup: deposit'
      )
    );
  }
  return { ledger, log: log.reverse() };
}

export default function App() {
  const initial = useMemo(seed, []);
  const ledgerRef = useRef(initial.ledger);
  const ledger = ledgerRef.current;
  const [version, setVersion] = useState(0);
  const [log, setLog] = useState(initial.log);
  const [latest, setLatest] = useState(null);
  const [announce, setAnnounce] = useState('');
  const [deltas, setDeltas] = useState({});

  const [openName, setOpenName] = useState('');
  const [dep, setDep] = useState({ accountId: '1', amount: '1,000', reference: 'M-Pesa top-up', key: newKey() });
  const [tx, setTx] = useState({ from: '1', to: '2', amount: '1,200', currency: 'KES', reference: 'Rent share', key: newKey() });
  const [lastTx, setLastTx] = useState(null);
  const [txNote, setTxNote] = useState('');
  const [breaks, setBreaks] = useState({});

  const accounts = ledger.accounts;
  const customers = accounts.filter((a) => a.kind === 'customer');
  const funding = ledger.fundingAccount('KES');
  const nameOf = (id) => {
    const a = ledger.account(id);
    return a ? a.name : `#${id}`;
  };

  /** Send requests in order, update everything on screen once, return the calls. */
  const run = (reqs, label) => {
    const before = Object.fromEntries(ledger.accounts.map((a) => [a.id, ledger.balance(a.id)]));
    const calls = reqs.map((r) => call(ledger, r, label));
    const change = {};
    for (const a of ledger.accounts) {
      const d = ledger.balance(a.id) - (before[a.id] ?? 0);
      if (d !== 0) change[a.id] = d;
    }
    setDeltas(change);
    setLog((l) => [...calls.slice().reverse(), ...l].slice(0, 80));
    const last = calls[calls.length - 1];
    setLatest(last);
    setVersion((v) => v + 1);
    return calls;
  };

  const say = (text) => setAnnounce(text);

  const describe = (c) => {
    const { req, res } = c;
    const replayed = res.headers['Idempotent-Replayed'] === 'true';
    if (res.status >= 400) return `Refused: ${res.status} ${res.body.error.code}. ${res.body.error.message}`;
    if (req.path === '/accounts') return `Opened account #${res.body.id} for ${res.body.name}.`;
    const t = res.body;
    if (replayed) {
      return `Replayed: this Idempotency-Key was already used for the same request, so the original answer (transfer ${t.id.slice(0, 8)}) came back and no money moved.`;
    }
    if (req.path === '/deposits') {
      return `Deposited ${formatKes(t.amount)} into ${nameOf(t.to_account_id)}. New balance ${formatKes(ledger.balance(t.to_account_id))}.`;
    }
    return `Posted: ${nameOf(t.from_account_id)} sent ${formatKes(t.amount)} to ${nameOf(t.to_account_id)}. ${nameOf(
      t.from_account_id
    )} now has ${formatKes(ledger.balance(t.from_account_id))}.`;
  };

  // ---- actions --------------------------------------------------------------

  const openAccount = (e) => {
    e.preventDefault();
    const [c] = run([{ method: 'POST', path: '/accounts', headers: JSON_HEADERS, body: { name: openName, currency: 'KES' } }], 'Open account');
    say(describe(c));
    if (c.res.status === 201) setOpenName('');
  };

  const deposit = (e) => {
    e.preventDefault();
    const body = { account_id: Number(dep.accountId), amount: kesToAmountField(dep.amount), currency: 'KES', reference: dep.reference || null };
    if (body.amount === undefined) delete body.amount;
    const [c] = run([{ method: 'POST', path: '/deposits', headers: { ...JSON_HEADERS, 'Idempotency-Key': dep.key }, body }], 'Deposit');
    say(describe(c));
    if (c.res.status === 201 && !c.res.headers['Idempotent-Replayed']) setDep((d) => ({ ...d, key: newKey() }));
  };

  const transferRequest = () => {
    const body = {
      from_account_id: Number(tx.from),
      to_account_id: Number(tx.to),
      amount: kesToAmountField(tx.amount),
      currency: tx.currency,
      reference: tx.reference || null,
    };
    if (body.amount === undefined) delete body.amount;
    const headers = { ...JSON_HEADERS };
    if (tx.key !== '') headers['Idempotency-Key'] = tx.key;
    return { method: 'POST', path: '/transfers', headers, body };
  };

  const sendMoney = (e) => {
    e.preventDefault();
    const req = transferRequest();
    const [c] = run([req], 'Send money');
    setLastTx(c);
    say(describe(c));
    const replayed = c.res.headers['Idempotent-Replayed'] === 'true';
    if (c.res.status === 201 && !replayed) {
      setTx((t) => ({ ...t, key: newKey() }));
      setTxNote('Posted. The form now has a fresh key for your next payment. To see what a retry does, use the button below.');
    } else if (replayed) {
      setTxNote('That key had already been used for this exact request, so the ledger replayed the original answer.');
    } else if (c.res.status === 400) {
      setTxNote('Refused before anything was checked: every payment needs a usable Idempotency-Key. Press "New key" to get one.');
    } else {
      setTxNote('Refused. A failed payment does not use up its key, so you can fix the problem and send again with the same key.');
    }
  };

  const retryLast = () => {
    if (!lastTx) return;
    const [c] = run([lastTx.req], 'Retry (same key)');
    const same = c.res.status === 201 && lastTx.res.status === 201 && c.res.body.id === lastTx.res.body.id;
    say(describe(c));
    setTxNote(
      same
        ? `Retry answered with the same transfer id (${c.res.body.id.slice(0, 8)}...) and the header Idempotent-Replayed: true. Balances did not change: charged once.`
        : c.res.status === 201
          ? 'The first attempt had failed, so this retry was treated as a new payment and went through once.'
          : 'The retry was refused too: a failed payment leaves nothing behind, so the same key gets the same checks again.'
    );
  };

  const reset = () => {
    const s = seed();
    ledgerRef.current = s.ledger;
    setLog(s.log);
    setLatest(null);
    setDeltas({});
    setLastTx(null);
    setTxNote('');
    setBreaks({});
    setDep({ accountId: '1', amount: '1,000', reference: 'M-Pesa top-up', key: newKey() });
    setTx({ from: '1', to: '2', amount: '1,200', currency: 'KES', reference: 'Rent share', key: newKey() });
    setVersion((v) => v + 1);
    say('Started over: Amina, Brian and Wanjiku are back to their opening balances.');
  };

  // ---- "break it" experiments ---------------------------------------------

  const richest = () => {
    const sorted = customers.slice().sort((a, b) => ledger.balance(b.id) - ledger.balance(a.id));
    return sorted[0];
  };
  const someoneElse = (id) => customers.find((a) => a.id !== id);

  const transferReq = (from, to, amount, reference, key = newKey()) => ({
    method: 'POST',
    path: '/transfers',
    headers: { ...JSON_HEADERS, 'Idempotency-Key': key },
    body: { from_account_id: from, to_account_id: to, amount, currency: 'KES', reference },
  });
  const depositReq = (to, amount, reference, key = newKey()) => ({
    method: 'POST',
    path: '/deposits',
    headers: { ...JSON_HEADERS, 'Idempotency-Key': key },
    body: { account_id: to, amount, currency: 'KES', reference },
  });

  const record = (id, outcome) => {
    setBreaks((b) => ({ ...b, [id]: outcome }));
    say(`${outcome.held ? 'Rule held' : 'Rule broke'}: ${outcome.text}`);
  };

  const breakRetry = () => {
    const payer = richest();
    const payee = payer && someoneElse(payer.id);
    if (!payer || !payee) return record('retry', { held: false, text: 'You need at least two customer accounts.' });
    const start = ledger.balance(payer.id);
    const key = newKey();
    const req =
      start >= 100
        ? transferReq(payer.id, payee.id, Math.min(25000, start), 'Double-tapped Send', key)
        : depositReq(payer.id, 25000, 'Double-tapped Top up', key);
    const [a, b] = run([req, req], 'Break it: double tap');
    const after = ledger.balance(payer.id);
    const held = a.res.status === 201 && b.res.status === 201 && a.res.body.id === b.res.body.id && b.res.headers['Idempotent-Replayed'] === 'true';
    record('retry', {
      held,
      text: held
        ? `Two identical requests with key ${key.slice(0, 8)}... gave one transfer (${a.res.body.id.slice(0, 8)}...). The second answer was the first one replayed. ${payer.name}: ${formatKes(start)} before, ${formatKes(after)} after both. Moved once.`
        : `Unexpected: first ${a.res.status}, second ${b.res.status}.`,
    });
  };

  const breakOverspend = () => {
    // Prefer Brian, but skip anyone so rich that "balance + 1,000" would pass the
    // API's 10 billion maximum (that would be a validation error, not an overspend).
    const candidates = [customers[1], ...customers].filter(Boolean);
    const payer = candidates.find((a) => ledger.balance(a.id) + 100000 <= MAX_AMOUNT) || null;
    const payee = payer && someoneElse(payer.id);
    if (!payer || !payee) return record('overspend', { held: false, text: 'You need at least two customer accounts, one holding less than KES 10 billion.' });
    const start = ledger.balance(payer.id);
    const [c] = run([transferReq(payer.id, payee.id, start + 100000, 'More than I have')], 'Break it: overspend');
    const held = c.res.status === 422 && c.res.body.error.code === 'insufficient_funds' && ledger.balance(payer.id) === start;
    record('overspend', {
      held,
      text: held
        ? `${payer.name} has ${formatKes(start)} and tried to send ${formatKes(start + 100000)}. Refused with 422 insufficient_funds. Balance still ${formatKes(start)}.`
        : `Unexpected: ${c.res.status}.`,
    });
  };

  const breakRace = () => {
    const payer = richest();
    const payee = payer && someoneElse(payer.id);
    if (!payer || !payee) return record('race', { held: false, text: 'You need at least two customer accounts.' });
    const start = ledger.balance(payer.id);
    // A multiple of KES 50, so about 4 are affordable; never above the API's per-payment maximum.
    const per = Math.min(MAX_AMOUNT, Math.max(5000, Math.floor(start / 4.5 / 5000) * 5000));
    const expected = Math.min(20, Math.floor(start / per));
    const reqs = Array.from({ length: 20 }, (_, i) => transferReq(payer.id, payee.id, per, `Payment ${i + 1} of 20`));
    const calls = run(reqs, 'Break it: 20 at once');
    const statuses = calls.map((c) => c.res.status);
    const ok = statuses.filter((s) => s === 201).length;
    const end = ledger.balance(payer.id);
    const held = ok === expected && end === start - ok * per && end >= 0;
    record('race', {
      held,
      statuses,
      codes: calls.map((c) => (c.res.status === 201 ? null : c.res.body.error.code)),
      per,
      start,
      end,
      expected,
      payer: payer.name,
      text: held
        ? `${payer.name} had ${formatKes(start)}. 20 payments of ${formatKes(per)} were fired. ${ok} went through (all that the balance could cover), ${20 - ok} were refused. Balance now ${formatKes(end)}, never below zero.`
        : `Unexpected: ${ok} succeeded, expected ${expected}.`,
    });
  };

  const breakReuse = () => {
    const payer = richest();
    const payee = payer && someoneElse(payer.id);
    if (!payer || !payee) return record('reuse', { held: false, text: 'You need at least two customer accounts.' });
    const key = newKey();
    const useTransfer = ledger.balance(payer.id) >= 10000;
    const first = useTransfer ? transferReq(payer.id, payee.id, 10000, 'Airtime', key) : depositReq(payer.id, 10000, 'Airtime', key);
    const second = JSON.parse(JSON.stringify(first));
    second.body.amount = 15000;
    const entriesBefore = ledger.entries.length;
    const [a, b] = run([first, second], 'Break it: reuse key');
    const held = a.res.status === 201 && b.res.status === 422 && b.res.body.error.code === 'idempotency_key_reused' && ledger.entries.length === entriesBefore + 2;
    record('reuse', {
      held,
      text: held
        ? `Key ${key.slice(0, 8)}... paid ${formatKes(10000)} first. The same key with ${formatKes(15000)} was refused: 422 idempotency_key_reused. Only the first payment exists.`
        : `Unexpected: first ${a.res.status}, second ${b.res.status}.`,
    });
  };

  const breakFunding = () => {
    const to = customers[0];
    if (!to) return record('funding', { held: false, text: 'Open a customer account first.' });
    const fromId = funding ? funding.id : accounts.length + 1;
    const total = () => customers.reduce((s, a) => s + ledger.balance(a.id), 0);
    const before = total();
    const [c] = run([transferReq(fromId, to.id, 100000000, 'Free money')], 'Break it: pay from Funding');
    const held = c.res.status === 422 && c.res.body.error.code === 'system_account' && total() === before;
    record('funding', {
      held,
      text: held
        ? `Tried to send ${formatKes(100000000)} from "${FUNDING_ACCOUNT_NAME}" (#${fromId}) to ${to.name}. Refused with 422 system_account. Customers still hold ${formatKes(before)} in total.`
        : `Result: ${c.res.status} ${c.res.body.error ? c.res.body.error.code : ''}.`,
    });
  };

  const breakNoKey = () => {
    const payer = richest();
    const payee = payer && someoneElse(payer.id);
    if (!payer || !payee) return record('nokey', { held: false, text: 'You need at least two customer accounts.' });
    const req = transferReq(payer.id, payee.id, 5000, 'No key');
    delete req.headers['Idempotency-Key'];
    const [c] = run([req], 'Break it: no key');
    const held = c.res.status === 400 && c.res.body.error.code === 'missing_idempotency_key';
    record('nokey', {
      held,
      text: held ? 'Refused with 400 missing_idempotency_key before anything was checked or written. Without a key, a retry could pay twice.' : `Unexpected: ${c.res.status}.`,
    });
  };

  const breakHalfCent = () => {
    const payer = richest();
    const payee = payer && someoneElse(payer.id);
    if (!payer || !payee) return record('half', { held: false, text: 'You need at least two customer accounts.' });
    const [c] = run([transferReq(payer.id, payee.id, 10.5, 'Ten and a half cents')], 'Break it: half a cent');
    const held = c.res.status === 422 && c.res.body.error.code === 'validation_error';
    record('half', {
      held,
      text: held ? `Sent "amount": 10.5. Refused with 422 validation_error: "${c.res.body.error.message}". Money is whole cents only.` : `Unexpected: ${c.res.status}.`,
    });
  };

  const BREAKS = [
    {
      id: 'retry',
      title: 'Double tap / network retry',
      life: 'You tap "Send" twice, or the signal drops and the app quietly sends the same payment again.',
      rule: 'Same Idempotency-Key and same details: answer with the original result. Do not pay twice.',
      button: 'Send the same payment twice',
      run: breakRetry,
    },
    {
      id: 'overspend',
      title: 'Overspend',
      life: 'Someone tries to send more than they have.',
      rule: 'A customer balance never goes below zero. Refuse with insufficient_funds and change nothing.',
      button: 'Send more than the balance',
      run: breakOverspend,
    },
    {
      id: 'reuse',
      title: 'Same key, different amount',
      life: 'A bug in the app reuses an old key for a new payment.',
      rule: 'Same key with different details is almost certainly a mistake: refuse it, never guess.',
      button: 'Reuse a key with a new amount',
      run: breakReuse,
    },
    {
      id: 'race',
      title: '20 payments at once',
      life: 'A buggy app, or a fraudster, fires many payments at the same moment, hoping they all see the old balance.',
      rule: 'Only as many payments as the money covers may succeed. The rest are refused.',
      button: 'Fire 20 payments',
      run: breakRace,
    },
    {
      id: 'funding',
      title: 'Pay out of the Funding account',
      life: `"${FUNDING_ACCOUNT_NAME}" is allowed to go negative, so paying from it would create money from nothing.`,
      rule: 'Only deposits may draw on a system account. Transfers between customers only.',
      button: 'Send 1,000,000 KES from Funding',
      run: breakFunding,
    },
    {
      id: 'nokey',
      title: 'Forget the Idempotency-Key',
      life: 'A developer forgets to add the key to a payment request.',
      rule: 'No key, no payment: without one, a retry cannot be recognised.',
      button: 'Send without a key',
      run: breakNoKey,
    },
    {
      id: 'half',
      title: 'Half a cent',
      life: 'An app does maths with decimals and ends up with a fraction of a cent.',
      rule: 'Amounts are whole numbers of cents. Anything else is refused at the door.',
      button: 'Send 10.5 cents',
      run: breakHalfCent,
    },
  ];

  // ---- derived numbers ----------------------------------------------------

  const tb = ledger.trialBalance();
  const sumAll = accounts.reduce((s, a) => s + ledger.balance(a.id), 0);
  const customerTotal = customers.reduce((s, a) => s + ledger.balance(a.id), 0);
  const transfersNewestFirst = ledger.transfers.slice().reverse();
  const txAmount = kesToAmountField(tx.amount);
  const depAmount = kesToAmountField(dep.amount);
  const centsHint = (v) =>
    v === undefined
      ? 'Left empty: the amount field will be missing from the request.'
      : typeof v === 'number' && Number.isInteger(v)
        ? `Sent as "amount": ${v} (cents).`
        : `Sent as "amount": ${JSON.stringify(v)}. That is not a whole number of cents, so expect a refusal.`;

  const accountOption = (a) => (
    <option key={a.id} value={a.id}>
      {a.kind === 'system' ? `${a.name} (#${a.id}, system)` : `${a.name} (#${a.id})`}
    </option>
  );

  return (
    <>
      <a className="skip-link" href="#main">
        Skip to the demo
      </a>
      <div className="demo-banner">
        Learning project with made-up people and money. It runs in your browser and follows the same rules as the real API; the real API
        and its 83 tests are{' '}
        <a href={REPO} target="_blank" rel="noreferrer">
          on GitHub
        </a>
        , and the real API is also{' '}
        <a href={LIVE_API} target="_blank" rel="noreferrer">
          running online
        </a>
        .
      </div>

      <header className="hero">
        <div className="container hero-inner">
          <p className="eyebrow">Fintech project · live demo</p>
          <h1>
            Payments Ledger <em>live</em>
          </h1>
          <p className="lede">
            Send money between three wallets and watch, as it happens, the rules a real payments system uses to make sure money is never
            lost, never created and never paid twice.
          </p>
          <div className="hero-actions">
            <a className="btn btn-primary" href={LIVE_API} target="_blank" rel="noreferrer">
              Try the real API
            </a>
            <a className="btn btn-ghost" href={REPO} target="_blank" rel="noreferrer">
              View the code on GitHub
            </a>
            <a className="btn btn-ghost" href={PORTFOLIO}>
              Back to portfolio
            </a>
          </div>
          <p className="honest">
            <strong>What this is:</strong> the real project is an API built with FastAPI (Python) and a Postgres database. This page is a
            simulation that runs in your browser and follows the same rules as the real API: same routes, same status codes, same error
            messages. Nothing is sent anywhere and the data resets when you reload. The real API and its 83 tests are on GitHub, and the real API also runs online: open its interactive docs and send real requests to a real Postgres database.
          </p>
          <nav className="jump" aria-label="On this page">
            <a href="#try">Try it</a>
            <a href="#break">Break it</a>
            <a href="#under">Under the hood</a>
            <a href="#how">How it works</a>
          </nav>
        </div>
      </header>

      <main id="main" className="container">
        <div className="live-status" role="status" aria-live="polite" aria-atomic="true">
          <span className="live-dot" aria-hidden="true" />
          <span>{announce || 'Ready. Amina, Brian and Wanjiku have topped up their wallets. Try sending some money.'}</span>
        </div>

        {/* ------------------------------------------------------------- try it */}
        <section id="try" className="section" aria-labelledby="try-h">
          <div className="section-head">
            <h2 id="try-h">
              <span className="num">01</span> Try it
            </h2>
            <button type="button" className="btn btn-small btn-ghost" onClick={reset}>
              Start over
            </button>
          </div>

          <div className="grid-3">
            {/* Accounts */}
            <div className="card">
              <h3>Accounts</h3>
              <p className="card-sub">Balances are worked out live from the journal: money in minus money out.</p>
              <ul className="accounts">
                {accounts.map((a) => {
                  const bal = ledger.balance(a.id);
                  const d = deltas[a.id];
                  return (
                    <li key={a.id} className={`acct ${a.kind === 'system' ? 'acct-system' : ''}`}>
                      <div className="acct-top">
                        <span className="acct-name">{a.name}</span>
                        <span className="acct-id">
                          #{a.id} · {a.kind === 'system' ? 'system' : 'wallet'}
                        </span>
                      </div>
                      <div className="acct-bal">
                        <Money cents={bal} />
                        {d !== undefined && (
                          <span key={`${a.id}-${version}`} className={`delta ${d > 0 ? 'delta-up' : 'delta-down'}`}>
                            {d > 0 ? '▲ +' : '▼ '}
                            {formatKes(d)}
                          </span>
                        )}
                      </div>
                      {a.kind === 'system' && (
                        <p className="acct-note">
                          Negative on purpose: it records the {formatKes(-bal)} of real money that came in from outside and now sits in the
                          wallets.
                        </p>
                      )}
                    </li>
                  );
                })}
              </ul>
              <div className="sumline">
                <span>All balances added together</span>
                <strong>
                  <Money cents={sumAll} /> {sumAll === 0 ? <span className="ok-text">✓ zero, as it must be</span> : <span className="bad-text">✕ not zero</span>}
                </strong>
              </div>

              <form className="inline-form" onSubmit={openAccount}>
                <Field id="open-name" label="Open a new wallet (name)">
                  <div className="row">
                    <input id="open-name" type="text" value={openName} onChange={(e) => setOpenName(e.target.value)} placeholder="e.g. Zawadi" />
                    <button type="submit" className="btn btn-small btn-dark">
                      Open account
                    </button>
                  </div>
                </Field>
                <p className="hint">Currency is KES. Leave the name blank to see the API refuse it.</p>
              </form>
            </div>

            {/* Send money + deposit */}
            <div className="card">
              <h3>Send money</h3>
              <form onSubmit={sendMoney} className="form">
                <div className="row-2">
                  <Field id="tx-from" label="From">
                    <select id="tx-from" value={tx.from} onChange={(e) => setTx({ ...tx, from: e.target.value })}>
                      {accounts.map(accountOption)}
                    </select>
                  </Field>
                  <Field id="tx-to" label="To">
                    <select id="tx-to" value={tx.to} onChange={(e) => setTx({ ...tx, to: e.target.value })}>
                      {accounts.map(accountOption)}
                    </select>
                  </Field>
                </div>
                <div className="row-2">
                  <Field id="tx-amount" label="Amount (KES)" hint={centsHint(txAmount)}>
                    <input
                      id="tx-amount"
                      inputMode="decimal"
                      value={tx.amount}
                      onChange={(e) => setTx({ ...tx, amount: e.target.value })}
                      aria-describedby="tx-amount-hint"
                    />
                  </Field>
                  <Field id="tx-cur" label="Currency">
                    <select id="tx-cur" value={tx.currency} onChange={(e) => setTx({ ...tx, currency: e.target.value })}>
                      <option value="KES">KES</option>
                      <option value="USD">USD (no USD wallets exist)</option>
                      <option value="kes">kes (lower case)</option>
                    </select>
                  </Field>
                </div>
                <Field id="tx-ref" label="Reference (optional)">
                  <input id="tx-ref" value={tx.reference} onChange={(e) => setTx({ ...tx, reference: e.target.value })} />
                </Field>
                <Field
                  id="tx-key"
                  label="Idempotency-Key"
                  hint="A unique label for this one payment. Made for you; edit it to experiment, or clear it to send none."
                >
                  <div className="row">
                    <input
                      id="tx-key"
                      className="mono"
                      value={tx.key}
                      onChange={(e) => setTx({ ...tx, key: e.target.value })}
                      aria-describedby="tx-key-hint"
                      spellCheck="false"
                    />
                    <button type="button" className="btn btn-small btn-ghost" onClick={() => setTx({ ...tx, key: newKey() })}>
                      New key
                    </button>
                  </div>
                </Field>
                <button type="submit" className="btn btn-primary btn-block">
                  Send money
                </button>
                <button type="button" className="btn btn-ghost btn-block" onClick={retryLast} disabled={!lastTx} aria-describedby="retry-hint">
                  Send again with the same key (simulate a retry)
                </button>
                <p className="hint" id="retry-hint">
                  {lastTx
                    ? `Resends your last request exactly, with key ${(lastTx.req.headers['Idempotency-Key'] || '(none)').slice(0, 13)}...`
                    : 'Available after you send a payment.'}
                </p>
                {txNote && <p className="note">{txNote}</p>}
              </form>

              <details className="deposit">
                <summary>Add money (a deposit)</summary>
                <form onSubmit={deposit} className="form">
                  <p className="hint">
                    Money arriving from outside, like an M-Pesa top-up. It is recorded as a transfer from "{FUNDING_ACCOUNT_NAME}", so it
                    follows the same rules.
                  </p>
                  <div className="row-2">
                    <Field id="dep-acct" label="Into">
                      <select id="dep-acct" value={dep.accountId} onChange={(e) => setDep({ ...dep, accountId: e.target.value })}>
                        {accounts.map(accountOption)}
                      </select>
                    </Field>
                    <Field id="dep-amount" label="Amount (KES)" hint={centsHint(depAmount)}>
                      <input
                        id="dep-amount"
                        inputMode="decimal"
                        value={dep.amount}
                        onChange={(e) => setDep({ ...dep, amount: e.target.value })}
                        aria-describedby="dep-amount-hint"
                      />
                    </Field>
                  </div>
                  <Field id="dep-ref" label="Reference (optional)">
                    <input id="dep-ref" value={dep.reference} onChange={(e) => setDep({ ...dep, reference: e.target.value })} />
                  </Field>
                  <Field id="dep-key" label="Idempotency-Key">
                    <input
                      id="dep-key"
                      className="mono"
                      value={dep.key}
                      onChange={(e) => setDep({ ...dep, key: e.target.value })}
                      spellCheck="false"
                    />
                  </Field>
                  <button type="submit" className="btn btn-dark btn-block">
                    Deposit
                  </button>
                </form>
              </details>
            </div>

            {/* Latest + trial balance */}
            <div className="stack">
              <div className="card">
                <h3>Trial balance</h3>
                <p className="card-sub">Every debit added up, every credit added up. In healthy books the two totals are equal.</p>
                <div className={`tb ${tb.balanced ? 'tb-ok' : 'tb-bad'}`}>
                  <div className="tb-row">
                    <span>Total debits (money out)</span>
                    <Money cents={tb.total_debits} />
                  </div>
                  <div className="tb-row">
                    <span>Total credits (money in)</span>
                    <Money cents={tb.total_credits} />
                  </div>
                  <div className="tb-verdict">
                    <span className="tb-icon" aria-hidden="true">
                      {tb.balanced ? '✓' : '✕'}
                    </span>
                    {tb.balanced ? 'Balanced: debits equal credits' : 'NOT balanced: the books are broken'}
                  </div>
                </div>
                <p className="hint">
                  {groupDigits(tb.total_debits)} cents each side, across {ledger.transfers.length} transfers and {ledger.entries.length}{' '}
                  entries. The check turns red with a ✕ if the two ever differ.
                </p>
              </div>

              <div className="card">
                <h3>Latest response</h3>
                {latest ? (
                  <>
                    <div className="latest-head">
                      <span className="mono small">
                        {latest.req.method} {latest.req.path}
                      </span>
                      <StatusPill status={latest.res.status} replayed={latest.res.headers['Idempotent-Replayed'] === 'true'} />
                    </div>
                    <p className="latest-text">{describe(latest)}</p>
                    <pre className="code code-small">{JSON.stringify(latest.res.body, null, 2)}</pre>
                  </>
                ) : (
                  <p className="muted">Send a payment and the API's answer appears here.</p>
                )}
              </div>
            </div>
          </div>
        </section>

        {/* ----------------------------------------------------------- break it */}
        <section id="break" className="section" aria-labelledby="break-h">
          <div className="section-head">
            <h2 id="break-h">
              <span className="num">02</span> Break it
            </h2>
          </div>
          <p className="section-lede">
            Each button does something that goes wrong in real payment apps every day. A real ledger has to survive all of them. Press one
            and watch the accounts, the journal and the trial balance.
          </p>
          <div className="breaks">
            {BREAKS.map((b) => {
              const out = breaks[b.id];
              return (
                <article key={b.id} className={`card break ${b.id === 'race' ? 'break-wide' : ''}`} aria-labelledby={`br-${b.id}`}>
                  <h3 id={`br-${b.id}`}>{b.title}</h3>
                  <p>
                    <span className="tag">Real life</span> {b.life}
                  </p>
                  <p>
                    <span className="tag tag-gold">The rule</span> {b.rule}
                  </p>
                  {b.id === 'race' && (
                    <div className="race-explain">
                      <p>
                        <strong>How the real system copes.</strong> In the real API, Postgres handles the 20 requests at the same moment on
                        different threads. Before checking the balance, each request runs <code>SELECT ... FOR UPDATE</code> on the
                        payer's account row. In plain English: it puts a "reserved, wait your turn" sign on that one account. Any other
                        payment from the same account waits in line until the first one has finished. So every balance check sees the
                        latest balance, never an old one.
                      </p>
                      <p>
                        <strong>Being honest about this page.</strong> A browser runs one thing at a time, so here the 20 payments are
                        processed one after another, which is the same order the lock forces. That shows the rule, not the race. The real
                        proof is <code>tests/test_overdraft.py</code> in the repo, which fires 20 requests from 20 threads at a real server
                        and Postgres database.
                      </p>
                    </div>
                  )}
                  <button type="button" className="btn btn-dark" onClick={b.run}>
                    {b.button}
                  </button>
                  {out && (
                    <div className={`outcome ${out.held ? 'outcome-ok' : 'outcome-bad'}`}>
                      <strong>
                        <span aria-hidden="true">{out.held ? '✓ ' : '✕ '}</span>
                        {out.held ? 'Rule held.' : 'Rule broke.'}
                      </strong>{' '}
                      {out.text}
                    </div>
                  )}
                  {b.id === 'race' && out && out.statuses && (
                    <>
                      <ol className="race-grid" aria-label="Result of each of the 20 payments">
                        {out.statuses.map((s, i) => (
                          <li key={i} className={`race-chip ${s === 201 ? 'chip-ok' : 'chip-bad'}`} style={{ animationDelay: `${i * 45}ms` }}>
                            <span className="chip-n">#{i + 1}</span>
                            <span className="chip-s">
                              {s === 201 ? '✓ 201' : `✕ ${s}`}
                            </span>
                            <span className="sr-only">{s === 201 ? 'paid' : `refused, ${(out.codes && out.codes[i]) || 'error'}`}</span>
                          </li>
                        ))}
                      </ol>
                      {out.start - 20 * out.per < 0 && (
                        <p className="hint">
                          Without the lock, all 20 could read the old balance of {formatKes(out.start)} at the same moment, all pass the
                          check, and {formatKes(20 * out.per)} would leave. {out.payer} would end at{' '}
                          <strong>{formatKes(out.start - 20 * out.per)}</strong>. That is the bug the lock prevents.
                        </p>
                      )}
                    </>
                  )}
                </article>
              );
            })}
          </div>
        </section>

        {/* ------------------------------------------------------ under the hood */}
        <section id="under" className="section" aria-labelledby="under-h">
          <div className="section-head">
            <h2 id="under-h">
              <span className="num">03</span> Under the hood
            </h2>
          </div>
          <div className="grid-2">
            <div className="card">
              <h3>Journal</h3>
              <p className="card-sub">
                Every transfer is written as two lines: a debit on the account the money leaves and a credit on the account it reaches.
                Lines are only ever added, never changed or deleted. Newest first.
              </p>
              <div className="scroll">
                {transfersNewestFirst.length === 0 && <p className="muted">No transfers yet.</p>}
                {transfersNewestFirst.map((t) => {
                  const lines = ledger.entries.filter((e) => e.transfer_id === t.id);
                  return (
                    <div key={t.id} className="jrnl">
                      <div className="jrnl-head">
                        <span className="strong">{t.reference || 'No reference'}</span>
                        <span className="mono small muted">transfer {t.id.slice(0, 8)}</span>
                      </div>
                      <table className="jrnl-table">
                        <caption className="sr-only">
                          Entries for transfer {t.id.slice(0, 8)}, {t.reference || 'no reference'}
                        </caption>
                        <thead>
                          <tr>
                            <th scope="col">Entry</th>
                            <th scope="col">Account</th>
                            <th scope="col" className="num-col">
                              Debit
                            </th>
                            <th scope="col" className="num-col">
                              Credit
                            </th>
                          </tr>
                        </thead>
                        <tbody>
                          {lines.map((e) => (
                            <tr key={e.id}>
                              <td className="mono">#{e.id}</td>
                              <td>{nameOf(e.account_id)}</td>
                              <td className="num-col">{e.direction === 'debit' ? formatKes(e.amount, { plain: true }) : ''}</td>
                              <td className="num-col">{e.direction === 'credit' ? formatKes(e.amount, { plain: true }) : ''}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  );
                })}
              </div>
            </div>

            <div className="card">
              <h3>Requests and responses</h3>
              <p className="card-sub">
                Exactly what an app would send to the real API and what it would get back. Routes, headers, status codes and error messages
                match the FastAPI code. Newest first.
              </p>
              <div className="scroll">
                {log.map((c) => (
                  <details key={c.id} className="logitem" open={c === log[0]}>
                    <summary>
                      <span className="mono small">{time(c.at)}</span>
                      <span className="log-label">{c.label}</span>
                      <span className="mono small">
                        {c.req.method} {c.req.path}
                      </span>
                      <StatusPill status={c.res.status} replayed={c.res.headers['Idempotent-Replayed'] === 'true'} />
                    </summary>
                    <Exchange req={c.req} res={c.res} />
                  </details>
                ))}
              </div>
            </div>
          </div>
        </section>

        <HowItWorks customerTotal={customerTotal} fundingBalance={funding ? ledger.balance(funding.id) : 0} />
      </main>

      <footer className="footer">
        <div className="container footer-inner">
          <span>Built by Blessed Masai</span>
          <span className="muted">
            <a href={REPO} target="_blank" rel="noreferrer">
              Code on GitHub
            </a>{' '}
            · <a href={PORTFOLIO}>Portfolio</a>
          </span>
        </div>
      </footer>
    </>
  );
}

