// L012-assign: `:=` in bodies and queries (DESIGN.md "Compile stages", "Where OPA v1.23.0 decides"). Expected
// outcomes are OPA v1.23.0's; a composite left side needs the unification leaf and is tested there.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { rego } from '../src/index.js';

const input = '{"a":[1,2],"s":"x","f":false}';
const run = (query, extra = {}) => rego({ query, input, ...extra });

function compileError(query, message, modules = []) {
  assert.throws(() => rego({ query, modules, input }), (err) => {
    assert.deepEqual([err.name, err.code, err.message], ['RegoError', 'rego_compile_error', message]);
    return true;
  });
}

test('a declared local is bound and shown by its source name', () => {
  assert.equal(run('x := 1'), '[{"bindings":{"x":1},"expressions":[{"text":"x := 1","value":true}]}]');
  assert.equal(run('x := input.s; y := x'), '[{"bindings":{"x":"x","y":"x"},"expressions":[{"text":"x := input.s","value":true},{"text":"y := x","value":true}]}]');
  assert.equal(run('x := 1.50'), '[{"bindings":{"x":1.50},"expressions":[{"text":"x := 1.50","value":true}]}]');
  assert.equal(run('some_name := null'), '[{"bindings":{"some_name":null},"expressions":[{"text":"some_name := null","value":true}]}]');
});

test('an assignment is true even of false, and undefined of an undefined value', () => {
  assert.equal(run('x := false'), '[{"bindings":{"x":false},"expressions":[{"text":"x := false","value":true}]}]');
  assert.equal(run('x := input.f; 1'), '[{"bindings":{"x":false},"expressions":[{"text":"x := input.f","value":true},{"text":"1","value":1}]}]');
  assert.equal(run('x := input.zzz'), '[]');
  assert.equal(run('x := 1; y := input.zzz'), '[]');
});

test('every value of the right side is a row', () => {
  assert.equal(
    run('x := input.a[i]'),
    '[{"bindings":{"i":0,"x":1},"expressions":[{"text":"x := input.a[i]","value":true}]},{"bindings":{"i":1,"x":2},"expressions":[{"text":"x := input.a[i]","value":true}]}]',
  );
  assert.equal(run('x := input.a[_]; x'), '[{"bindings":{"x":1},"expressions":[{"text":"x := input.a[_]","value":true},{"text":"x","value":1}]},{"bindings":{"x":2},"expressions":[{"text":"x := input.a[_]","value":true},{"text":"x","value":2}]}]');
});

test('the local is used after it is declared', () => {
  assert.equal(run('i := 1; input.a[i]'), '[{"bindings":{"i":1},"expressions":[{"text":"i := 1","value":true},{"text":"input.a[i]","value":2}]}]');
  assert.equal(run('k := "s"; input[k]'), '[{"bindings":{"k":"s"},"expressions":[{"text":"k := \\"s\\"","value":true},{"text":"input[k]","value":"x"}]}]');
  assert.equal(run('x := false; x'), '[]');
  assert.equal(run('_ := 1'), '[{"expressions":[{"text":"_ := 1","value":true}]}]');
});

test('a query may declare input and data', () => {
  assert.equal(run('input := 1; input'), '[{"bindings":{"input":1},"expressions":[{"text":"input := 1","value":true},{"text":"input","value":1}]}]');
  assert.equal(run('data := "d"; data'), '[{"bindings":{"data":"d"},"expressions":[{"text":"data := \\"d\\"","value":true},{"text":"data","value":"d"}]}]');
  assert.equal(run('x := input.s; input := 2; input'), '[{"bindings":{"input":2,"x":"x"},"expressions":[{"text":"x := input.s","value":true},{"text":"input := 2","value":true},{"text":"input","value":2}]}]');
  assert.equal(run('input := 1; input.a'), '[]');
});

test('a module\'s rule may not', () => {
  compileError('1', 'variables must not shadow input (use a different variable name)', ['package t\np if { input := 1 }']);
  compileError('1', 'variables must not shadow data (use a different variable name)', ['package t\np := x if { x := 1; data := 2 }']);
  // OPA looks for it in an earlier stage than the other errors of an assignment, wherever it stands.
  compileError('1', 'variables must not shadow input (use a different variable name)', ['package t\np if { 1 := 1; input := 2 }']);
  compileError('1', 'cannot assign to number', ['package t\np if { 1 := 1; x := 2 }']);
});

test('what cannot be assigned to', () => {
  compileError('1 := 1', 'cannot assign to number');
  compileError('"a" := 1', 'cannot assign to string');
  compileError('true := 1', 'cannot assign to boolean');
  compileError('null := 1', 'cannot assign to null');
  compileError('input.a := 1', 'cannot assign to ref');
  compileError('x.y := 1', 'cannot assign to ref');
  compileError('f(1) := 1', 'cannot assign to call');
  compileError('x := 1; 2 := x', 'cannot assign to number');
  compileError('x + 1 := 2', 'cannot assign to call');
});

test('a local shadows a function of its name', () => {
  const typeError = (query, message) => assert.throws(() => rego({ query, input }), (err) => err.code === 'rego_type_error' && err.message === message, query);
  typeError('count := 1; count(input.a)', 'undefined function count');
  typeError('data := 1; data.t.f(2)', 'undefined function data.t.f');
  compileError('count := 1; x := count(input.a)', 'called function count shadowed');
  compileError('object := 1; x := object.get(input, "s", 0)', 'called function object.get shadowed');
});

test('a negated assignment cannot be compiled', () => {
  // `not` is another leaf's: until it lands its stub answers.
  let thrown = null;
  try {
    rego({ query: 'x := 1; not y := x' });
  } catch (err) {
    thrown = err;
  }
  if (thrown?.code === 'spec_rego_not_implemented') return;
  assert.deepEqual([thrown?.code, thrown?.message], ['rego_compile_error', 'cannot assign vars inside negated expression']);
});

test('in a rule body: the head sees the local, and a rule name is shadowed', () => {
  const modules = ['package t\nx := "rule"\np := x if { x := 1 }\nq := x if { true }\nr := y if { y := x }\nf(a) := b if { b := a }'];
  const value = (query) => JSON.parse(rego({ modules, query }))[0].expressions[0].value;
  assert.equal(value('data.t.p'), 1);
  assert.equal(value('data.t.q'), 'rule');
  assert.equal(value('data.t.r'), 'rule');
  assert.equal(value('data.t.f(7)'), 7);
});

test('declarations in one body are apart, and shown by their source names', () => {
  assert.equal(run('x := 1; y := x'), '[{"bindings":{"x":1,"y":1},"expressions":[{"text":"x := 1","value":true},{"text":"y := x","value":true}]}]');
  assert.equal(run('[a, b] := [1, 2]; c := [b, a]'), '[{"bindings":{"a":1,"b":2,"c":[2,1]},"expressions":[{"text":"[a, b] := [1, 2]","value":true},{"text":"c := [b, a]","value":true}]}]');
});
