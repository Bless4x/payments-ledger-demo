// Money helpers. Everything is whole cents (integers); no floating point
// arithmetic touches an amount.

/** 120050 -> "KES 1,200.50", -500000 -> "-KES 5,000.00" */
export function formatKes(cents, { currency = 'KES', plain = false } = {}) {
  if (typeof cents !== 'number' || !Number.isInteger(cents)) return String(cents);
  const neg = cents < 0;
  const abs = Math.abs(cents);
  const whole = Math.floor(abs / 100);
  const frac = String(abs % 100).padStart(2, '0');
  const grouped = String(whole).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  const text = plain ? `${grouped}.${frac}` : `${currency} ${grouped}.${frac}`;
  return neg ? `-${text}` : text;
}

/** Groups digits: 620000 -> "620,000" */
export function groupDigits(n) {
  const s = String(Math.abs(n)).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return n < 0 ? `-${s}` : s;
}

/**
 * Turns what a person typed ("1,200.50") into the JSON value a client app
 * would send as "amount". Exact string maths, never floats:
 *   "1200.50" -> 120050
 *   "12.345"  -> 1234.5   (not a whole number of cents: the API will refuse it)
 *   "abc"     -> "abc"    (not a number: the API will refuse it)
 *   ""        -> undefined (field left out: the API says it is required)
 */
export function kesToAmountField(input) {
  const s = String(input ?? '').trim().replace(/,/g, '');
  if (s === '') return undefined;
  const m = s.match(/^(-?)(\d*)(?:\.(\d*))?$/);
  if (!m || (m[2] === '' && (m[3] === undefined || m[3] === ''))) return s;
  const sign = m[1] === '-' ? -1 : 1;
  const whole = m[2] === '' ? '0' : m[2];
  const frac = m[3] || '';
  if (frac.length <= 2) {
    const cents = Number(whole) * 100 + Number(frac.padEnd(2, '0'));
    return sign * cents;
  }
  // More than two decimals: shift the decimal point two places as text.
  const shifted = `${whole}${frac.slice(0, 2)}.${frac.slice(2)}`;
  return sign * Number(shifted);
}
