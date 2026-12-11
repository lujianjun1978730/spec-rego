// OPA's number arithmetic runs over Go's math/big.Float at 64-bit precision (ast.NumberToFloat parses with
// big.ParseFloat(text, 10, 64, big.ToNearestEven); each operation rounds its exact result to 64 mantissa bits,
// ties to even), and ast.FloatToNumber prints an integer-valued float as its integer digits and any other float
// as big.Float.Text('g', -1): the shortest decimal that rounds back to the same float, in exponent form when the
// decimal exponent is below -4 or at least 6, else in plain form. This module is that float: {sign, m, e} with
// value sign x m x 2^e, m a bigint of exactly 64 bits (0 for zero), plus the exact decimal rounding both ways.
// Exponents stay bigint, so the huge and tiny magnitudes big.Float carries (1e400, 1e-801) work unchanged; the
// 5^k factors decimal conversion needs are built truncated to 200 bits with a sticky bit, which decides every
// 64-bit rounding exactly (a dropped tail can only move a result across a rounding boundary at an exact tie,
// where the sticky bit is consulted).

import { decimalOf, num } from '../../core/number.js';

const TWO63 = 1n << 63n;
const TWO64 = 1n << 64n;

export const ZERO = Object.freeze({ sign: 0, m: 0n, e: 0n });

function bitlen(n) {
  return n === 0n ? 0 : n.toString(2).length;
}

// roundShift(p, s, sticky): [m, s'] with m = round(p / 2^s) to nearest even (sticky: p's true value is a hair
// above p), m in [2^63, 2^64) when p >= 2^63 and s = bitlen(p) - 64; s' is s, or s + 1 when rounding carried.
function roundShift(p, s, sticky) {
  if (s <= 0) return [p << BigInt(-s), s];
  const sb = BigInt(s);
  let m = p >> sb;
  const rem = p & ((1n << sb) - 1n);
  const half = 1n << (sb - 1n);
  if (rem > half || (rem === half && (sticky || (m & 1n) === 1n))) m += 1n;
  if (m === TWO64) return [m >> 1n, s + 1];
  return [m, s];
}

// mulTrunc(a, sa, sta, b, sb, stb): the product of a x 2^sa and b x 2^sb (sta/stb: a dropped nonzero tail below
// each), truncated to 200 bits: [top, shift, sticky] with value top x 2^shift plus a tail below 2^shift when
// sticky, top in [2^199, 2^200).
function mulTrunc(a, sa, sta, b, sb, stb) {
  let p = a * b;
  let shift = sa + sb;
  let sticky = sta || stb;
  const bl = bitlen(p);
  if (bl > 200) {
    const drop = BigInt(bl - 200);
    if ((p & ((1n << drop) - 1n)) !== 0n) sticky = true;
    p >>= drop;
    shift += drop;
  }
  return [p, shift, sticky];
}

// pow5(k): 5^k as [top, shift, sticky] (k >= 0), by binary exponentiation under mulTrunc.
function pow5(k) {
  let top = 1n;
  let shift = 0n;
  let sticky = false;
  let base = 5n;
  let baseShift = 0n;
  let baseSticky = false;
  let exp = k;
  while (exp > 0n) {
    if ((exp & 1n) === 1n) [top, shift, sticky] = mulTrunc(top, shift, sticky, base, baseShift, baseSticky);
    exp >>= 1n;
    if (exp > 0n) [base, baseShift, baseSticky] = mulTrunc(base, baseShift, baseSticky, base, baseShift, baseSticky);
  }
  const bl = bitlen(top);
  if (bl < 200) {
    top <<= BigInt(200 - bl);
    shift -= BigInt(200 - bl);
  }
  return [top, shift, sticky];
}

// floatOfDecimal(sign, digits, k): the prec-64 float nearest sign x digits x 10^k (digits a positive bigint).
function floatOfDecimal(sign, digits, k) {
  if (k >= 0n) {
    const [top, shift, sticky] = pow5(k);
    const p = digits * top;
    const [m, s] = roundShift(p, bitlen(p) - 64, sticky);
    return { sign, m, e: shift + k + BigInt(s) };
  }
  const [top, shift, sticky] = pow5(-k);
  const numr = digits << 300n;
  let s2 = bitlen(numr) - bitlen(top) - 64;
  for (;;) {
    const den = s2 >= 0 ? top << BigInt(s2) : top;
    const n = s2 >= 0 ? numr : numr << BigInt(-s2);
    const m0 = n / den;
    const rem = n % den;
    let m;
    if (m0 >= TWO64) {
      // The estimate landed a bit high: round (m0 + rem/den) / 2 once, at the final scale (a sticky tail
      // in the denominator makes an exact tie fall below half).
      const frac = (m0 & 1n) * den + rem;
      m = m0 >> 1n;
      if (frac > den || (frac === den && !sticky && (m & 1n) === 1n)) m += 1n;
      s2 += 1;
    } else {
      m = m0;
      const twice = rem * 2n;
      if (twice > den || (twice === den && !sticky && (m & 1n) === 1n)) m += 1n;
      if (m === TWO64) {
        m >>= 1n;
        s2 += 1;
      }
    }
    if (m >= TWO63) return { sign, m, e: k - shift - 300n + BigInt(s2) };
    s2 -= 1;
  }
}

/** The prec-64 float OPA's NumberToFloat reads `n` as. */
export function floatOf(n) {
  const d = decimalOf(n);
  if (d.sign === 0) return ZERO;
  return floatOfDecimal(d.sign, BigInt(d.digits), d.exp - BigInt(d.digits.length));
}

function neg(f) {
  return f.sign === 0 ? f : { sign: -f.sign, m: f.m, e: f.e };
}

/** a + b at prec 64. */
export function fadd(a, b) {
  if (a.sign === 0) return b;
  if (b.sign === 0) return a;
  const e = a.e < b.e ? a.e : b.e;
  const p = BigInt(a.sign) * (a.m << (a.e - e)) + BigInt(b.sign) * (b.m << (b.e - e));
  if (p === 0n) return ZERO;
  const sign = p < 0n ? -1 : 1;
  const mag = p < 0n ? -p : p;
  const [m, s] = roundShift(mag, bitlen(mag) - 64, false);
  return { sign, m, e: e + BigInt(s) };
}

/** a - b at prec 64. */
export function fsub(a, b) {
  return fadd(a, neg(b));
}

/** a * b at prec 64. */
export function fmul(a, b) {
  if (a.sign === 0 || b.sign === 0) return ZERO;
  const p = a.m * b.m;
  const [m, s] = roundShift(p, bitlen(p) - 64, false);
  return { sign: a.sign * b.sign, m, e: a.e + b.e + BigInt(s) };
}

/** a / b at prec 64 (b nonzero). */
export function fdiv(a, b) {
  if (a.sign === 0) return ZERO;
  const numr = a.m << 200n;
  const m0 = numr / b.m;
  const rem = numr % b.m;
  const s2 = bitlen(m0) - 64;
  const sb = BigInt(s2);
  let m = m0 >> sb;
  const frac = ((m0 & ((1n << sb) - 1n)) * b.m + rem) * 2n;
  const den = b.m << sb;
  if (frac > den || (frac === den && (m & 1n) === 1n)) m += 1n;
  let e = a.e - b.e - 200n + sb;
  if (m === TWO64) {
    m >>= 1n;
    e += 1n;
  }
  return { sign: a.sign * b.sign, m, e };
}

/** Whether `f` is integer-valued (big.Float.IsInt). */
export function fIsInt(f) {
  if (f.sign === 0 || f.e >= 0n) return true;
  const shift = -f.e;
  if (shift >= 64n) return false;
  return (f.m & ((1n << shift) - 1n)) === 0n;
}

/** `f` as a bigint (fIsInt(f) and f.e not absurd). */
export function fToInt(f) {
  if (f.sign === 0) return 0n;
  const v = f.e >= 0n ? f.m << f.e : f.m >> -f.e;
  return BigInt(f.sign) * v;
}

// exactDecimal(f): [digits, dp] with f = 0.digits x 10^dp exactly (digits no trailing zero), f nonzero.
function exactDecimal(f) {
  let digits;
  let dp;
  if (f.e >= 0n) {
    digits = (f.m << f.e).toString();
    dp = BigInt(digits.length);
  } else {
    digits = (f.m * 5n ** -f.e).toString();
    dp = BigInt(digits.length) + f.e;
  }
  return [digits.replace(/0+$/, ''), dp];
}

// cmpDecimal(C, k, m2, e2): sign of C x 10^k - m2 x 2^e2 (C, m2 positive bigints; k, e2 bigints).
function cmpDecimal(C, k, m2, e2) {
  let lhs = C;
  let rhs = m2;
  if (k >= 0n) lhs *= 5n ** k;
  else rhs *= 5n ** -k;
  const shift = k - e2;
  if (shift >= 0n) lhs <<= shift;
  else rhs <<= -shift;
  return lhs === rhs ? 0 : lhs < rhs ? -1 : 1;
}

// inInterval(C, k, f): whether C x 10^k lies in big.Float's shortest interval for f: (f - ulp/2, f + ulp/2)
// with ulp = 2^f.e (the symmetric interval Go's ftoa uses, inclusive exactly when the mantissa is even).
function inInterval(C, k, f) {
  const even = (f.m & 1n) === 0n;
  const lo = cmpDecimal(C, k, 2n * f.m - 1n, f.e - 1n);
  if (lo < 0 || (lo === 0 && !even)) return false;
  const hi = cmpDecimal(C, k, 2n * f.m + 1n, f.e - 1n);
  return hi < 0 || (hi === 0 && even);
}

// shortestDigits(f): [digits, dp], big.Float's shortest 'g' digits for f: the fewest digits whose value lies
// in f's interval, the closest such value, an even last digit winning a tie.
function shortestDigits(f) {
  const [exact, dp] = exactDecimal(f);
  const exactInt = BigInt(exact);
  const exactScale = dp - BigInt(exact.length);
  for (let d = 1; d <= 25; d += 1) {
    let keep;
    if (exact.length <= d) keep = exactInt * 10n ** BigInt(d - exact.length);
    else {
      keep = BigInt(exact.slice(0, d));
      const rest = exact.slice(d);
      const half = `5${'0'.repeat(rest.length - 1)}`;
      if (rest > half || (rest === half && (keep & 1n) === 1n)) keep += 1n;
    }
    const k = dp - BigInt(d);
    let best = null;
    for (const candInt of [keep - 1n, keep, keep + 1n]) {
      if (candInt <= 0n || !inInterval(candInt, k, f)) continue;
      const scale = exactScale < k ? exactScale : k;
      const diff = candInt * 10n ** (k - scale) - exactInt * 10n ** (exactScale - scale);
      const dist = diff < 0n ? -diff : diff;
      const even = (candInt & 1n) === 0n;
      if (best === null || dist < best.dist || (dist === best.dist && even && !best.even)) {
        best = { candInt, dist, even };
      }
    }
    if (best !== null) {
      let cand = best.candInt.toString();
      let cdp = dp;
      if (cand.length > d) {
        cand = '1';
        cdp = dp + 1n;
      }
      return [cand.replace(/0+$/, ''), cdp];
    }
  }
  return [exact, dp];
}

// formatF(digits, dp): big.Float.Text('f', -1) of 0.digits x 10^dp (unsigned; digits no trailing zero).
function formatF(digits, dp) {
  if (dp <= 0n) return `0.${'0'.repeat(Number(-dp))}${digits}`;
  const d = Number(dp);
  if (d >= digits.length) return digits + '0'.repeat(d - digits.length);
  return `${digits.slice(0, d)}.${digits.slice(d)}`;
}

// formatG(digits, dp): big.Float.Text('g', -1) of 0.digits x 10^dp (unsigned; digits no trailing zero).
function formatG(digits, dp) {
  const exp10 = dp - 1n;
  if (exp10 < -4n || exp10 >= 6n) {
    const mant = digits.length === 1 ? digits : `${digits[0]}.${digits.slice(1)}`;
    const sign = exp10 < 0n ? '-' : '+';
    const mag = (exp10 < 0n ? -exp10 : exp10).toString().padStart(2, '0');
    return `${mant}e${sign}${mag}`;
  }
  return formatF(digits, dp);
}

/** The RegoNumber OPA's FloatToNumber makes of `f`. */
export function numberOfFloat(f) {
  if (f.sign === 0) return num('0');
  const [digits, dp] = shortestDigits(f);
  const text = fIsInt(f) ? formatF(digits, dp) : formatG(digits, dp);
  return num(`${f.sign < 0 ? '-' : ''}${text}`);
}
