// L035-type-check: the type checker (DESIGN.md "Compile stages"). Calls are checked against the catalogue's
// declarations and the rules' inferred types; undefined functions, arity, match errors and undefined refs
// are reported the way OPA v1.23.0 reports them.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { rego } from '../src/index.js';

const run = (modules, query, extra = {}) => rego({ modules, query, ...extra });
const M = (body) => [`package test\n${body}`];
const bound = (text, value) =>
  `[{"bindings":{"x":${value}},"expressions":[{"text":${JSON.stringify(text)},"value":true}]}]`;
const typeError = (modules, query, message, extra = {}) => assert.throws(
  () => run(modules, query, extra),
  (err) => err.code === 'rego_type_error' && err.message === message,
);

test('builtin arguments are checked against the declaration', () => {
  typeError([], 'x := count(1)', 'count: invalid argument(s)');
  typeError([], 'x := 1 + "a"', 'plus: invalid argument(s)');
  typeError([], 'x := count(count([1]))', 'count: invalid argument(s)');
  typeError([], 'x := sum([1, "a"])', 'sum: invalid argument(s)');
  typeError(M('p := 1 if { x := 1; count(x) }'), 'x := data.test.p', 'count: invalid argument(s)');
  assert.equal(run([], 'x := count("ab")'), bound('x := count("ab")', '2'));
  assert.equal(run([], 'x := count(input.x)', { input: '{"x":[1,2]}' }), bound('x := count(input.x)', '2'));
});

test('tuples and static object shapes in declarations', () => {
  typeError([], 'x := time.date([1, 2])', 'time.date: invalid argument(s)');
  typeError([], 'x := json.patch({}, [{"op": 1, "path": "/a"}])', 'json.patch: invalid argument(s)');
  typeError([], 'x := object.keys([1])', 'object.keys: invalid argument(s)');
  typeError([], 'x := array.concat([1], "a")', 'array.concat: invalid argument(s)');
});

test('a union needs one member to fit', () => {
  const mixed = M('p contains 1\np contains "a"\nq := sum(p)');
  assert.throws(() => run(mixed, 'x := data.test.q'), (err) => err.code === 'spec_rego_not_implemented');
  const strings = M('p contains "a"\nq := sum(p)');
  typeError(strings, 'x := data.test.q', 'sum: invalid argument(s)');
  const union = M('p := 1 if { input.x }\np := "s" if { not input.x }\nq := count(p)');
  assert.equal(run(union, 'x := data.test.q'), bound('x := data.test.q', '1'));
});

test('the output argument is typed against the result', () => {
  typeError([], 'count([1], "a")', 'count: invalid argument(s)');
  typeError([], 'count([1], y); count(y)', 'count: invalid argument(s)');
  typeError([], 'x := count([1, 2], y)', 'count: arity mismatch');
  assert.equal(run([], 'count([1, 2], x)'), bound('count([1, 2], x)', '2'));
});

test('undefined functions and arity', () => {
  typeError([], 'x := foo(1)', 'undefined function foo');
  typeError([], 'x := data.test.foo(1)', 'undefined function data.test.foo');
  typeError([], 'x := object.foo(1)', 'undefined function object.foo');
  typeError([], 'x := input.f(1)', 'undefined function input.f');
  typeError([], 'x := count([1], 2, 3)', 'count: arity mismatch');
  typeError(M('f(x) := x\np := f(1, 2, 3)'), 'x := data.test.p', 'function data.test.f has arity 1, got 3 arguments');
  typeError(M('f(x, y) := x\np := f(1)'), 'x := data.test.p', 'function data.test.f has arity 2, got 1 argument');
  typeError(M('f(x) := x'), 'x := data.test.f(1, 2)', 'data.test.f: arity mismatch');
  typeError(M('p := 1'), 'x := data.test.p(1)', 'function data.test.p has arity 0, got 1 argument');
  typeError(M('f(x) := 1\nf(x, y) := 2'), 'x := data.test.f(1)', 'conflicting rules data.test.f found');
  typeError(M('p := 1'), 'x := data.test[k](1)', 'undefined function data.test[k]');
});

test('a declared local shadows a call, an eq-bound variable does not', () => {
  assert.throws(
    () => run([], 'count := 1; x := count(input.a)'),
    (err) => err.code === 'rego_compile_error' && err.message === 'called function count shadowed',
  );
  typeError([], 'count := 1; count(input.a)', 'undefined function count');
  typeError([], 'x = 1; x(2)', 'undefined function x');
});

test('function argument and result types are inferred', () => {
  typeError(M('f(x) := x + 1\np := f("a")'), 'x := data.test.p', 'data.test.f: invalid argument(s)');
  assert.equal(run(M('f(x) := x + 1\np := f(2)'), 'x := data.test.p'), bound('x := data.test.p', '3'));
  assert.equal(run(M('f(x) := x\np := count(f(1))'), 'x := data.test.p'), '[]');
  assert.equal(run(M('f(x) := [x]\np := count(f(1))'), 'x := data.test.p'), bound('x := data.test.p', '1'));
  typeError(M('f([a, b]) := a + b\np := f([1, "s"])'), 'x := data.test.p', 'data.test.f: invalid argument(s)');
  typeError(M('f({"k": v}) := v\np := f({"k": 1, "j": 2})'), 'x := data.test.p', 'data.test.f: invalid argument(s)');
  assert.equal(
    run(M('f(x) := 1 if { x > 0 }\nf(x) := "s" if { x <= 0 }\np := count(f(-1))'), 'x := data.test.p'),
    bound('x := data.test.p', '1'),
  );
});

test('rule result types flow into refs', () => {
  typeError(M('p := {"q": 1}\nr := count(p.q)'), 'x := data.test.r', 'count: invalid argument(s)');
  typeError(M('p := {"q": 1}\nr := p.zzz'), 'x := data.test.r', 'undefined ref: data.test.p.zzz');
  typeError(M('p := 1\nq := count(p)'), 'x := data.test.q', 'count: invalid argument(s)');
  assert.equal(run(M('p := [1, 2]\nq := count(p)'), 'x := data.test.q'), bound('x := data.test.q', '2'));
  typeError(M('p[k] := 1 if { k := "a" }\nq := count(p.a)'), 'x := data.test.q', 'count: invalid argument(s)');
  assert.equal(run(M('p[k] := 1 if { k := "a" }\nq := p.b'), 'x := data.test.q'), '[]');
});

test('a default value joins the rule type', () => {
  const mods = M('default p := "s"\np := 1 if { input.x }\nq := count(p)');
  assert.equal(run(mods, 'x := data.test.q'), bound('x := data.test.q', '1'));
  const fn = M('default f(x) := 1\np if { f(2) == 1 }');
  assert.equal(run(fn, 'x := data.test.p'), bound('x := data.test.p', 'true'));
});

test('match errors', () => {
  typeError([], '1 = "a"', 'match error');
  typeError([], 'x = 1; x = "a"', 'match error');
  typeError([], '[1] = ["a"]', 'match error');
  typeError([], '[1, 2] = [1, 2, 3]', 'match error');
  typeError([], '{"a": 1} = {"a": 1, "b": 2}', 'match error');
  assert.equal(run([], '1 = 2'), '[]');
  assert.equal(run([], '[x, 3] = [1, 2]'), '[]');
  assert.equal(run([], '[x, y] = [y, 1]'), '[{"bindings":{"x":1,"y":1},"expressions":[{"text":"[x, y] = [y, 1]","value":true}]}]');
});

test('shape-mismatched patterns leave variables unsafe', () => {
  const unsafe = (query, message) => assert.throws(
    () => run([], query),
    (err) => err.code === 'rego_unsafe_var_error' && err.message === message,
  );
  unsafe('[x] = [1, 2]', 'var x is unsafe');
  unsafe('[x, y] := [1]', 'var x is unsafe');
  unsafe('{x} = {1}; y := count(x)', 'var x is unsafe');
  unsafe('x = [y]', 'var x is unsafe');
});

test('undefined refs', () => {
  typeError([], 'x := [1]; y := x[1.0]', 'undefined ref: x[1.0]');
  typeError([], 'x := [1]; y := x["a"]', 'undefined ref: x.a');
  typeError([], 'x := {"a": 1}; y := x.b', 'undefined ref: x.b');
  typeError([], 'x := 1; y := x.z', 'undefined ref: x.z');
  typeError([], 'x := []; y := x[0]', 'undefined ref: x[0]');
  typeError(M('p := 1\nq := data[1]'), 'x := data.test.q', 'undefined ref: data[1]');
  assert.equal(run(M('q := data[1]'), 'x := data.test.q'), '[]');
  assert.equal(run([], 'x := [1, 2]; y := x[1]'), '[{"bindings":{"x":[1,2],"y":2},"expressions":[{"text":"x := [1, 2]","value":true},{"text":"y := x[1]","value":true}]}]');
});

test('a function used as a reference', () => {
  typeError(M('f(x) := x\np := f'), 'x := data.test.p', 'function data.test.f used as reference, not called');
  assert.throws(
    () => run([], 'x := count'),
    (err) => err.code === 'rego_unsafe_var_error' && err.message === 'var count is unsafe',
  );
});

test('member operands are typed by the collection', () => {
  typeError([], '"a" in [1, 2]', 'match error');
  typeError([], 'some x in [1, 2]; y := count(x)', 'count: invalid argument(s)');
  typeError([], 'some k, v in {"a": 1}; y := k + 1', 'plus: invalid argument(s)');
  assert.equal(run([], 'x := 1 in 2'), bound('x := 1 in 2', 'false'));
});

test('every bodies do not carry types across literals', () => {
  assert.equal(run(M('p := 1 if { every v in ["a"] { v + 1 } }'), 'x := data.test.p'), '[]');
  assert.equal(run(M('p := 1 if { every v in [1] { count(v + 1) } }'), 'x := data.test.p'), '[]');
});

test('composite term types', () => {
  typeError([], 'x := {"a": [1]}; z := count(x.a[0])', 'count: invalid argument(s)');
  assert.deepEqual(JSON.parse(run([], 'x := {"a": [[1]]}; z := count(x.a[0])'))[0].bindings, { x: { a: [[1]] }, z: 1 });
  typeError([], 'x := {1, "a"}; z := x[1] + "s"', 'plus: invalid argument(s)');
});

test('errors are reported in rule order, head before body', () => {
  assert.throws(
    () => run(M('p := count(1) if { x := 1 + "a" }'), 'x := data.test.p'),
    (err) => err.code === 'rego_type_error' && err.message === 'count: invalid argument(s)',
  );
  assert.throws(
    () => run(M('q := count(1)\np := 1 + "a"'), 'x := data.test.p'),
    (err) => err.code === 'rego_type_error' && err.message === 'count: invalid argument(s)',
  );
});

test('a rule with a type error does not poison its readers', () => {
  assert.throws(
    () => run(M('p := count(1)\nq := count(p)'), 'x := data.test.q'),
    (err) => err.code === 'rego_type_error' && err.message === 'count: invalid argument(s)'
      && err.errors.length === 1,
  );
});

test('two modules see each other\'s types', () => {
  const mods = ['package a\np := 1', 'package b\nq := count(data.a.p)'];
  typeError(mods, 'x := data.b.q', 'count: invalid argument(s)');
});
