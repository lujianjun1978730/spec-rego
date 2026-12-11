// L038-arith: `+ - * / %`, set difference, and the text a computed number prints as (DESIGN.md "Leaves").
// Expected outcomes are OPA v1.23.0's: integer-valued operands take exact integer arithmetic, everything else
// (division always) takes math/big.Float at 64-bit precision, printed as ast.FloatToNumber prints it.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { rego } from '../src/index.js';

const run = (query, extra = {}) => rego({ query, ...extra });
const x = (query, extra) => JSON.parse(run(query, extra))[0]?.bindings?.x;

function builtinError(query, code, message, extra = {}) {
  assert.throws(() => run(query, { strict: true, ...extra }), (err) => {
    assert.deepEqual([err.name, err.code, err.message], ['RegoError', code, message]);
    return true;
  });
}

test('integer arithmetic is exact at any size', () => {
  assert.equal(x('x := 1+2'), 3);
  assert.equal(x('x := 2-5'), -3);
  assert.equal(run('x := 123456789012345678901234567890+1'),
    '[{"bindings":{"x":123456789012345678901234567891},"expressions":[{"text":"x := 123456789012345678901234567890+1","value":true}]}]');
  assert.equal(run('x := 18446744073709551616+1'),
    '[{"bindings":{"x":18446744073709551617},"expressions":[{"text":"x := 18446744073709551616+1","value":true}]}]');
  assert.equal(run('x := 1e30+1'),
    '[{"bindings":{"x":1000000000000000000000000000001},"expressions":[{"text":"x := 1e30+1","value":true}]}]');
  assert.equal(run('x := 123456789*987654321'),
    '[{"bindings":{"x":121932631112635269},"expressions":[{"text":"x := 123456789*987654321","value":true}]}]');
  assert.equal(x('x := 1.0+1'), 2);
  assert.equal(x('x := 1e2*3'), 300);
  assert.equal(run('x := 340282366920938463463374607431768211456+1'),
    '[{"bindings":{"x":340282366920938463463374607431768211457},"expressions":[{"text":"x := 340282366920938463463374607431768211456+1","value":true}]}]');
});

test('float arithmetic is big.Float at 64-bit precision', () => {
  assert.equal(run('x := 1/3'), '[{"bindings":{"x":0.33333333333333333334},"expressions":[{"text":"x := 1/3","value":true}]}]');
  assert.equal(run('x := 0.1+0.2'), '[{"bindings":{"x":0.3},"expressions":[{"text":"x := 0.1+0.2","value":true}]}]');
  assert.equal(run('x := 1.1*3'), '[{"bindings":{"x":3.3000000000000000002},"expressions":[{"text":"x := 1.1*3","value":true}]}]');
  assert.equal(run('x := 2/3'), '[{"bindings":{"x":0.6666666666666666667},"expressions":[{"text":"x := 2/3","value":true}]}]');
  assert.equal(run('x := 1/7'), '[{"bindings":{"x":0.14285714285714285714},"expressions":[{"text":"x := 1/7","value":true}]}]');
  assert.equal(run('x := 123456789012345678901234567890+0.5'),
    '[{"bindings":{"x":123456789012345678900000000000},"expressions":[{"text":"x := 123456789012345678901234567890+0.5","value":true}]}]');
  assert.equal(run('x := 1e100/3'),
    '[{"bindings":{"x":3333333333333333333300000000000000000000000000000000000000000000000000000000000000000000000000000000},"expressions":[{"text":"x := 1e100/3","value":true}]}]');
  assert.equal(x('x := 2.5*4'), 10);
  assert.equal(x('x := 0.5+0.5'), 1);
});

test('a computed number prints as FloatToNumber prints it', () => {
  assert.equal(run('x := 1234567.5+0'), '[{"bindings":{"x":1.2345675e+06},"expressions":[{"text":"x := 1234567.5+0","value":true}]}]');
  assert.equal(run('x := 123456.5+0'), '[{"bindings":{"x":123456.5},"expressions":[{"text":"x := 123456.5+0","value":true}]}]');
  assert.equal(run('x := 0.00001+0'), '[{"bindings":{"x":1e-05},"expressions":[{"text":"x := 0.00001+0","value":true}]}]');
  assert.equal(run('x := 0.0001+0'), '[{"bindings":{"x":0.0001},"expressions":[{"text":"x := 0.0001+0","value":true}]}]');
  assert.equal(run('x := 1e21*1'), '[{"bindings":{"x":1000000000000000000000},"expressions":[{"text":"x := 1e21*1","value":true}]}]');
  assert.equal(run('x := 1e-10*1e-10'), '[{"bindings":{"x":1e-20},"expressions":[{"text":"x := 1e-10*1e-10","value":true}]}]');
  assert.equal(run('x := -1*0'), '[{"bindings":{"x":0},"expressions":[{"text":"x := -1*0","value":true}]}]');
});

test('rem is truncated integer remainder', () => {
  assert.equal(x('x := 5%3'), 2);
  assert.equal(x('x := -5%3'), -2);
  assert.equal(x('x := 5%-3'), 2);
  assert.equal(x('x := 5.0%3'), 2);
  assert.equal(x('x := 18446744073709551617%3'), 2);
  assert.equal(x('x := 1e19%7'), 3);
  assert.equal(x('x := 0%5'), 0);
});

test('minus on sets is set difference', () => {
  assert.equal(run('x := {1,2,3}-{2}'), '[{"bindings":{"x":[1,3]},"expressions":[{"text":"x := {1,2,3}-{2}","value":true}]}]');
  assert.equal(run('x := {1,2}-{3,4}'), '[{"bindings":{"x":[1,2]},"expressions":[{"text":"x := {1,2}-{3,4}","value":true}]}]');
  assert.equal(run('x := {1.0,2}-{1}'), '[{"bindings":{"x":[2]},"expressions":[{"text":"x := {1.0,2}-{1}","value":true}]}]');
});

test('div and rem failures are builtin errors, undefined when not strict', () => {
  builtinError('x := 1/0', 'eval_builtin_error', 'div: divide by zero');
  builtinError('x := 0/0', 'eval_builtin_error', 'div: divide by zero');
  builtinError('x := 5%0', 'eval_builtin_error', 'rem: modulo by zero');
  builtinError('x := 5%0.0', 'eval_builtin_error', 'rem: modulo by zero');
  builtinError('x := 5.5%2', 'eval_builtin_error', 'rem: modulo on floating-point number');
  builtinError('x := 5.5%0', 'eval_builtin_error', 'rem: modulo on floating-point number');
  assert.equal(run('x := 1/0'), '[]');
  assert.equal(run('x := 5%0'), '[]');
});

test('wrong operand types are eval_type_errors in OPA wording', () => {
  builtinError('x := input.a+1', 'eval_type_error', 'plus: operand 1 must be number but got string', { input: '{"a":"s"}' });
  builtinError('x := 1+input.a', 'eval_type_error', 'plus: operand 2 must be number but got boolean', { input: '{"a":true}' });
  builtinError('x := input.a*input.b', 'eval_type_error', 'mul: operand 1 must be number but got array', { input: '{"a":[1],"b":2}' });
  builtinError('x := input.a/input.b', 'eval_type_error', 'div: operand 2 must be number but got null', { input: '{"a":1,"b":null}' });
  builtinError('x := input.a%input.b', 'eval_type_error', 'rem: operand 1 must be number but got object', { input: '{"a":{},"b":2}' });
  builtinError('x := input.a-input.b', 'eval_type_error', 'minus: operand 1 must be one of {number, set} but got string', { input: '{"a":"s","b":2}' });
  builtinError('x := input.a-input.b', 'eval_type_error', 'minus: operand 2 must be number but got array', { input: '{"a":1,"b":[1]}' });
  builtinError('x := {1,2}-input.b', 'eval_type_error', 'minus: operand 2 must be set but got number', { input: '{"b":5}' });
  builtinError('x := input.b-{1}', 'eval_type_error', 'minus: operand 2 must be number but got set', { input: '{"b":5}' });
});

test('the builtins answer through the output argument too', () => {
  assert.equal(run('plus(1,2,x)'), '[{"bindings":{"x":3},"expressions":[{"text":"plus(1,2,x)","value":true}]}]');
  assert.equal(run('div(1,4,x)'), '[{"bindings":{"x":0.25},"expressions":[{"text":"div(1,4,x)","value":true}]}]');
  assert.equal(run('minus({1,2},{2},x)'), '[{"bindings":{"x":[1]},"expressions":[{"text":"minus({1,2},{2},x)","value":true}]}]');
  assert.equal(run('x := 1+2*3'), '[{"bindings":{"x":7},"expressions":[{"text":"x := 1+2*3","value":true}]}]');
});

test('division prints as OPA big.Float text, not as a double', () => {
  assert.equal(run('x := 1/3'), '[{\"bindings\":{\"x\":0.33333333333333333334},\"expressions\":[{\"text\":\"x := 1/3\",\"value\":true}]}]');
  assert.equal(run('x := 2/3'), '[{\"bindings\":{\"x\":0.6666666666666666667},\"expressions\":[{\"text\":\"x := 2/3\",\"value\":true}]}]');
  assert.equal(run('x := 10/3'), '[{\"bindings\":{\"x\":3.3333333333333333333},\"expressions\":[{\"text\":\"x := 10/3\",\"value\":true}]}]');
  assert.equal(run('x := 1e100/3'), '[{\"bindings\":{\"x\":3333333333333333333300000000000000000000000000000000000000000000000000000000000000000000000000000000},\"expressions\":[{\"text\":\"x := 1e100/3\",\"value\":true}]}]');
});

test('set difference over refs and nested sets', () => {
  assert.equal(run('x := {1,2,3,4}-{1,3}'), '[{\"bindings\":{\"x\":[2,4]},\"expressions\":[{\"text\":\"x := {1,2,3,4}-{1,3}\",\"value\":true}]}]');
  assert.equal(run('x := {{1,2},{3}}-{{3}}'), '[{\"bindings\":{\"x\":[[1,2]]},\"expressions\":[{\"text\":\"x := {{1,2},{3}}-{{3}}\",\"value\":true}]}]');
  assert.equal(run('x := input.a-{2}', { input: '{"a":[1,2,3]}' }), '[]');
});
