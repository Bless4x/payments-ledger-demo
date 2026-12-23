import React from 'react';
import { formatKes } from './money.js';

export const STATUS_TEXT = {
  200: 'OK',
  201: 'Created',
  400: 'Bad Request',
  404: 'Not Found',
  405: 'Method Not Allowed',
  422: 'Unprocessable Entity',
  500: 'Internal Server Error',
};

export function StatusPill({ status, replayed }) {
  const ok = status < 300;
  return (
    <span className={`pill ${ok ? 'pill-ok' : 'pill-bad'}`}>
      <span aria-hidden="true">{ok ? '✓' : '✕'}</span> {status} {STATUS_TEXT[status] || ''}
      {replayed && <span className="pill-tag">replayed</span>}
    </span>
  );
}

export function Money({ cents, signed = false }) {
  const text = formatKes(cents);
  const cls = cents < 0 ? 'money neg' : 'money';
  return <span className={cls}>{signed && cents > 0 ? `+${text}` : text}</span>;
}

export const json = (v) => JSON.stringify(v, null, 2);

/** The request and response of one call, written out like an HTTP exchange. */
export function Exchange({ req, res }) {
  const reqHeaders = Object.entries(req.headers || {});
  const resHeaders = Object.entries(res.headers || {});
  return (
    <div className="exchange">
      <div className="exchange-half">
        <div className="exchange-label">Request</div>
        <pre className="code">
          <span className="code-strong">
            {req.method} {req.path}
          </span>
          {reqHeaders.map(([k, v]) => (
            <span key={k}>
              {'\n'}
              <span className="code-key">{k}:</span> {v === '' ? '(empty)' : v}
            </span>
          ))}
          {req.body !== undefined && `\n\n${json(req.body)}`}
        </pre>
      </div>
      <div className="exchange-half">
        <div className="exchange-label">Response</div>
        <pre className="code">
          <span className="code-strong">
            HTTP {res.status} {STATUS_TEXT[res.status] || ''}
          </span>
          {resHeaders.map(([k, v]) => (
            <span key={k}>
              {'\n'}
              <span className="code-key code-hl">{k}:</span> <span className="code-hl">{v}</span>
            </span>
          ))}
          {`\n\n${json(res.body)}`}
        </pre>
      </div>
    </div>
  );
}

export function Field({ id, label, hint, children }) {
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      {children}
      {hint && (
        <div className="hint" id={`${id}-hint`}>
          {hint}
        </div>
      )}
    </div>
  );
}
