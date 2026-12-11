# L038-arith

Arithmetic: `+ - * / %` and unary minus, exact over arbitrary-precision numbers, set difference, the text of a
result (DESIGN.md "Leaves").

OPA's arithmetic (topdown/arithmetic.go) works in two exactnesses. When both operands are integer-valued,
plus/minus/mul/rem are arbitrary-precision integer arithmetic (`ast.Number.Int` decides, so `1.0`, `1e19` and
`18446744073709551617` all take the integer path). Everything else — division always — goes through
`math/big.Float` at 64-bit precision: operands are read by `ast.NumberToFloat` (`big.ParseFloat` at prec 64,
ties to even) and each operation rounds its exact result to 64 mantissa bits. `src/builtins/arith/float.js`
is that float (a 64-bit mantissa and a bigint exponent, exact decimal rounding both ways, the 5^k factors of
decimal conversion built truncated to 200 bits with a sticky bit). A result prints as `ast.FloatToNumber`
prints it: an integer-valued float as its shortest digits in plain form (`1e100/3` is
`33333333333333333333000…0`, twenty 3s and eighty 0s), any other float as `Text('g', -1)` — the shortest
decimal that rounds back to the same float, exponent form below 1e-4 and from 1e6 up.

`minus` on two sets is set difference. Operand refusals are OPA's `eval_type_error` wordings (`minus` operand
1 is `one of {number, set}`; operand 2 must match operand 1's kind). `div` by zero is `div: divide by zero`;
`rem` refuses a floating-point operand (`rem: modulo on floating-point number`) before a zero divisor
(`rem: modulo by zero`), and its remainder is truncated (the dividend's sign).

The module retires the five names from the evaluator's `SIMPLE_BUILTINS` stopgap, as L015-compare did, so
calls take the builtin-table path with its output argument and strict-error handling. It exports
`add`/`subtract`/`multiply`/`divide` for the leaves that build on arithmetic (rounding, sum/product, sprintf).
