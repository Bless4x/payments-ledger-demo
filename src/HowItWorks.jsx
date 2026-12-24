import React from 'react';
import { formatKes } from './money.js';
import { FUNDING_ACCOUNT_NAME } from './ledger.js';

const REPO = 'https://github.com/Bless4x/payments-ledger';

export default function HowItWorks({ customerTotal, fundingBalance }) {
  // Computed live in your browser, to show why money is never stored as a decimal.
  const floatSum = String(0.1 + 0.2);

  return (
    <section id="how" className="section" aria-labelledby="how-h">
      <div className="section-head">
        <h2 id="how-h">
          <span className="num">04</span> How it works
        </h2>
      </div>
      <p className="section-lede">
        No finance or coding background needed. Each idea below is something the demo above is doing right now.
      </p>

      <div className="how-grid">
        <article className="how">
          <h3>1. A ledger is a list that only grows</h3>
          <p>
            A <strong>ledger</strong> is the record of every movement of money. You never edit or delete a line. If something was wrong,
            you add a new line that undoes it (a <strong>reversal</strong>). That way the history can always be checked.
          </p>
        </article>

        <article className="how">
          <h3>2. Every payment is written twice</h3>
          <p>
            This is <strong>double entry</strong>. When Amina pays Brian 1,200 KES, the ledger writes two lines:
          </p>
          <ul>
            <li>
              a <strong>debit</strong> on Amina: money leaving her account;
            </li>
            <li>
              a <strong>credit</strong> on Brian: the same money arriving in his.
            </li>
          </ul>
          <p>
            Both lines carry the same amount, so money only moves. It is never created or lost by accident. Add up all debits and all
            credits (the <strong>trial balance</strong>) and the totals must match.
          </p>
        </article>

        <article className="how">
          <h3>3. A balance is worked out, not typed in</h3>
          <p>
            An account's balance is its credits minus its debits. There is no separate "balance" number that could drift out of step with
            the history. That is why the balances above update the moment a new line is written.
          </p>
        </article>

        <article className="how">
          <h3>4. Money is counted in cents</h3>
          <p>
            Computers store decimals like 0.1 slightly wrong. Your browser just worked out 0.1 + 0.2 and got{' '}
            <code className="inline">{floatSum}</code>. Tiny errors like that add up across millions of payments. So every amount is a whole
            number of <strong>cents</strong> (minor units): 1,200.50 KES is stored as <code className="inline">120050</code>. Try typing 0.005
            in the amount box to see the API refuse half a cent.
          </p>
        </article>

        <article className="how">
          <h3>5. Where outside money comes from</h3>
          <p>
            When someone tops up with M-Pesa, the money comes from outside the ledger. It is recorded as a transfer from a special{' '}
            <strong>system account</strong> called "{FUNDING_ACCOUNT_NAME}". That account is allowed to go negative: right now it shows{' '}
            {formatKes(fundingBalance)}, which means {formatKes(customerTotal)} of real money came in and sits in the wallets. Add every
            balance together and you get exactly zero.
          </p>
          <p>
            Because it can go negative, only deposits may use it. If an ordinary transfer could pay out of it, anyone could create money from
            nothing.
          </p>
        </article>

        <article className="how">
          <h3>6. Idempotency: the same request only counts once</h3>
          <p>
            Phones lose signal. When that happens, the app does not know whether the payment went through, so it sends it again. To make
            that safe, every payment carries an <strong>Idempotency-Key</strong>: a unique label made by the app, like a receipt number.
          </p>
          <ul>
            <li>Same key, same details: the ledger sends back the original answer, marked "Idempotent-Replayed: true", and moves no money.</li>
            <li>Same key, different details: refused. That is almost always a bug, and guessing would be dangerous.</li>
            <li>A payment that failed leaves no trace, so its key can be used again once the problem is fixed.</li>
          </ul>
          <p>
            To spot "different details", the ledger keeps a <strong>fingerprint</strong> of each request: a SHA-256 hash, which is a short
            code that changes completely if even one character of the request changes.
          </p>
        </article>

        <article className="how">
          <h3>7. No overdrafts, even under pressure</h3>
          <p>
            A customer's balance may never go below zero. Checking is easy when payments arrive one at a time. The hard part is when many
            arrive at the same instant: each could read the same old balance and all pass the check.
          </p>
          <p>
            The real API stops this with a <strong>row lock</strong>. Before checking the balance, it asks Postgres to reserve the payer's
            account (<code className="inline">SELECT ... FOR UPDATE</code>). Other payments from that account wait until the first one has
            finished. The lock and the payment happen inside one <strong>transaction</strong>: a group of steps that is saved all together
            or not at all.
          </p>
        </article>

        <article className="how">
          <h3>8. Talking to the API</h3>
          <p>
            An <strong>API</strong> is the front door other apps use. An app sends a <strong>request</strong> (for example{' '}
            <code className="inline">POST /transfers</code> with the details as JSON, a simple text format for data) and gets a{' '}
            <strong>response</strong> with a status code:
          </p>
          <ul className="codes">
            <li>
              <code className="inline">201</code> created: the payment was recorded (or replayed);
            </li>
            <li>
              <code className="inline">400</code> bad request: the Idempotency-Key is missing or too long;
            </li>
            <li>
              <code className="inline">404</code> not found: no such account;
            </li>
            <li>
              <code className="inline">422</code> understood but refused: not enough money, wrong currency, key reused, and so on.
            </li>
          </ul>
        </article>
      </div>

      <div className="card honest-card">
        <h3>What this demo is, and is not</h3>
        <ul>
          <li>
            The money rules on this page are a JavaScript copy of the Python service in the repo (<code className="inline">app/ledger.py</code>
            , <code className="inline">app/main.py</code>, <code className="inline">app/schemas.py</code>): same checks, same order, same
            error codes and messages. A test script runs 500 random operations against it and checks that no balance goes negative and that
            debits always equal credits. A second script sends about 600 requests, good and bad, to both this page and the real FastAPI
            app with Postgres, and compares every status code, header and error message: they match.
          </li>
          <li>
            The real system has a second line of defence this page does not: the Postgres database re-checks every transfer when it is
            saved, and refuses any edit or delete of history.
          </li>
          <li>
            True simultaneous requests cannot happen inside one browser tab. The real API's 83 tests run against a real Postgres database,
            including tests that fire 10, 20 and 50 requests at once from separate threads.
          </li>
          <li>All people and amounts are made up. This is a learning project, not a production payments system.</li>
        </ul>
        <a className="btn btn-dark" href={REPO} target="_blank" rel="noreferrer">
          Read the real code and tests
        </a>
      </div>
    </section>
  );
}
