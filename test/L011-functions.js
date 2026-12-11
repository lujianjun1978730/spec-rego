// L011-functions: functions (DESIGN.md "Rules and documents"). Several definitions, arguments matched as
// patterns, the output argument, the conflict error, the default behind a call that gives nothing.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { rego } from '../src/index.js';

const run = (modules, query, extra = {}) => rego({ modules, query, ...extra });
const bound = (text, value) =>
  `[{"bindings":{"x":${value}},"expressions":[{"text":${JSON.stringify(text)},"value":true}]}]`;

test('every definition is tried, its arguments matched as patterns', () => {
  const modules = ['package test\nf(1) := "one"\nf(x) := "other" if { x > 1 }'];
  assert.equal(run(modules, 'x := data.test.f(1)'), bound('x := data.test.f(1)', '"one"'));
  assert.equal(run(modules, 'x := data.test.f(2)'), bound('x := data.test.f(2)', '"other"'));
  assert.equal(run(modules, 'x := data.test.f(0)'), '[]');
  const patterns = ['package test\nf([a, b]) := a + b\nf({"k": v}) := v'];
  assert.equal(run(patterns, 'x := data.test.f([3, 4])'), bound('x := data.test.f([3, 4])', '7'));
  assert.equal(run(patterns, 'x := data.test.f({"k": 9})'), bound('x := data.test.f({"k": 9})', '9'));
});

test('definitions that disagree are the conflict error, agreeing ones keep the first spelling', () => {
  const clash = ['package test\nf(x) := 1 if { x == 1 }\nf(x) := 2 if { x == 1 }'];
  assert.throws(
    () => run(clash, 'x := data.test.f(1)'),
    (err) => err.code === 'eval_conflict_error'
      && err.message.startsWith('function data.test.f produced conflicting values for the same inputs'),
  );
  const agree = ['package test\nf(x) := 1.0 if { x == 1 }\nf(x) := 1 if { x == 1 }'];
  assert.equal(run(agree, 'x := data.test.f(1)'), bound('x := data.test.f(1)', '1.0'));
  const rows = ['package test\nf(x) := y if { y := input.a[i]; y > x }'];
  assert.throws(
    () => run(rows, 'x := data.test.f(0)', { input: '{"a":[1,2]}' }),
    (err) => err.code === 'eval_conflict_error',
  );
});

test('a boolean function, the output argument, and the default', () => {
  const bool = ['package test\nf(x) if { x > 0 }'];
  assert.equal(
    run(bool, 'data.test.f(1)'),
    '[{"expressions":[{"text":"data.test.f(1)","value":true}]}]',
  );
  assert.equal(run(bool, 'x := data.test.f(-1)'), '[]');
  const inc = ['package test\nf(x) := x + 1'];
  assert.equal(
    run(inc, 'data.test.f(1, y)'),
    '[{"bindings":{"y":2},"expressions":[{"text":"data.test.f(1, y)","value":true}]}]',
  );
  assert.equal(run(inc, 'data.test.f(1, 3)'), '[]');
  const defaulted = ['package test\ndefault f(x) := 0\nf(1) := 1'];
  assert.equal(run(defaulted, 'x := data.test.f(2)'), bound('x := data.test.f(2)', '0'));
  assert.equal(run(defaulted, 'x := data.test.f(1)'), bound('x := data.test.f(1)', '1'));
});

test('a function calling another, and arguments that iterate', () => {
  const modules = ['package test\ng(x) := x * 2\nf(x) := data.test.g(x) + 1'];
  assert.equal(run(modules, 'x := data.test.f(20)'), bound('x := data.test.f(20)', '41'));
  assert.equal(
    run(modules, 'x := data.test.f(input.a[i])', { input: '{"a":[1,2]}' }),
    '[{"bindings":{"i":0,"x":3},"expressions":[{"text":"x := data.test.f(input.a[i])","value":true}]},'
      + '{"bindings":{"i":1,"x":5},"expressions":[{"text":"x := data.test.f(input.a[i])","value":true}]}]',
  );
});
