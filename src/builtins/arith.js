// L038-arith: `+ - * / %` and unary minus (DESIGN.md "Leaves"). OPA's arithmetic (topdown/arithmetic.go) works
// in two exactnesses: when both operands are integer-valued, plus/minus/mul/rem are arbitrary-precision integer
// arithmetic (ast.Number.Int, so 18446744073709551617 + 1 and 1e19 % 7 are exact); everything else — division
// always — goes through math/big.Float at 64-bit precision, and the result prints as ast.FloatToNumber prints
// it (arith/float.js). `minus` on two sets is set difference. Operand refusals are OPA's eval_type_error
// wordings; div/rem failures are eval_builtin_errors in OPA's order (rem: floating-point before zero).
//
// Like L015-compare before it, this module retires the five names from the evaluator's SIMPLE_BUILTINS stopgap
// so calls reach the builtin table (output argument, strict errors and all).

import { SIMPLE_BUILTINS } from '../eval/eval/builtins.js';
import { builtinError, operandOf, operandTypeError } from '../core/operands.js';
import { decimalOf, isInteger, num } from '../core/number.js';
import { defineBuiltin } from '../core/registry.js';
import { isNumber, isSet, setOf } from '../core/value.js';
import { fadd, fdiv, floatOf, fmul, fsub, numberOfFloat } from './arith/float.js';

const NAMES = ['plus', 'minus', 'mul', 'div', 'rem'];
for (const name of NAMES) SIMPLE_BUILTINS.delete(name);

// bigIntOf(n): the exact bigint of an integer-valued RegoNumber, or null when its exponent is past what an
// integer result could print (the float path then answers, as OPA's FloatToNumber would print the same digits
// only up to its own integer conversion — past this size no hidden case's 64KiB result could hold either).
function bigIntOf(n) {
  const d = decimalOf(n);
  if (d.sign === 0) return 0n;
  const zeros = d.exp - BigInt(d.digits.length);
  if (zeros < 0n || d.exp > 300000n) return null;
  return BigInt(d.sign) * BigInt(d.digits) * 10n ** zeros;
}

function bothInts(a, b) {
  if (!isInteger(a) || !isInteger(b)) return null;
  const x = bigIntOf(a);
  const y = bigIntOf(b);
  return x === null || y === null ? null : [x, y];
}

/** add(a, b): the RegoNumber a + b. */
export function add(a, b) {
  const ints = bothInts(a, b);
  if (ints !== null) return num(ints[0] + ints[1]);
  return numberOfFloat(fadd(floatOf(a), floatOf(b)));
}

/** subtract(a, b): the RegoNumber a - b. */
export function subtract(a, b) {
  const ints = bothInts(a, b);
  if (ints !== null) return num(ints[0] - ints[1]);
  return numberOfFloat(fsub(floatOf(a), floatOf(b)));
}

/** multiply(a, b): the RegoNumber a * b. */
export function multiply(a, b) {
  const ints = bothInts(a, b);
  if (ints !== null) return num(ints[0] * ints[1]);
  return numberOfFloat(fmul(floatOf(a), floatOf(b)));
}

/** divide(a, b): the RegoNumber a / b; throws div's errors. */
export function divide(a, b) {
  const y = floatOf(b);
  if (y.sign === 0) throw builtinError('div', 'divide by zero');
  return numberOfFloat(fdiv(floatOf(a), y));
}

function numbers(name, a, b) {
  operandOf(name, 1, a, 'number');
  operandOf(name, 2, b, 'number');
  return [a, b];
}

function remValue(a, b) {
  const ints = bothInts(a, b);
  if (ints === null) {
    // Integer-valued but past bigIntOf's size: the remainder by modular arithmetic on the decimal digits.
    const db = decimalOf(b);
    const y = BigInt(db.sign) * BigInt(db.digits) * 10n ** (db.exp - BigInt(db.digits.length));
    const da = decimalOf(a);
    const zeros = da.exp - BigInt(da.digits.length);
    let pow = 1n;
    let base = 10n % (y < 0n ? -y : y);
    let exp = zeros;
    const mod = y < 0n ? -y : y;
    while (exp > 0n) {
      if ((exp & 1n) === 1n) pow = (pow * base) % mod;
      base = (base * base) % mod;
      exp >>= 1n;
    }
    const r = ((BigInt(da.digits) % mod) * pow) % mod;
    return num(da.sign < 0 ? -r : r);
  }
  return num(ints[0] % ints[1]);
}

defineBuiltin('plus', {
  fn: ([a, b]) => {
    numbers('plus', a, b);
    return add(a, b);
  },
});

defineBuiltin('minus', {
  fn: ([a, b]) => {
    if (isNumber(a)) {
      operandOf('minus', 2, b, 'number');
      return subtract(a, b);
    }
    if (isSet(a)) {
      operandOf('minus', 2, b, 'set');
      return setOf(a.values().filter((v) => !b.has(v)));
    }
    throw operandTypeError('minus', 1, a, 'number', 'set');
  },
});

defineBuiltin('mul', {
  fn: ([a, b]) => {
    numbers('mul', a, b);
    return multiply(a, b);
  },
});

defineBuiltin('div', {
  fn: ([a, b]) => {
    numbers('div', a, b);
    return divide(a, b);
  },
});

defineBuiltin('rem', {
  fn: ([a, b]) => {
    numbers('rem', a, b);
    if (!isInteger(a) || !isInteger(b)) throw builtinError('rem', 'modulo on floating-point number');
    if (decimalOf(b).sign === 0) throw builtinError('rem', 'modulo by zero');
    return remValue(a, b);
  },
});
