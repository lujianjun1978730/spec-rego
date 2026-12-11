// L013-unify: Unification `=` and destructuring `:=` (DESIGN.md "Evaluation": a variable unifies with any term
// and binds; arrays and objects destructure pair by pair; a set's elements never bind; a mismatch of kinds is
// the `match error` type error, except under a base-data ref, where it is a plain failure). Expected outcomes
// are OPA v1.23.0's.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { rego } from '../src/index.js';

const input = '{"a":[1,2,3],"o":{"x":1,"y":2},"s":"hi"}';
const run = (query, extra = {}) => rego({ query, input, ...extra });
const bindings = (query, extra) => JSON.parse(run(query, extra)).map((row) => row.bindings ?? {});
const matchError = (query, extra) => assert.throws(
  () => run(query, extra),
  (error) => error.code === 'rego_type_error' && error.message === 'match error',
);

test('variables bind from either side, scalars compare', () => {
  assert.deepEqual(bindings('x = 1'), [{ x: 1 }]);
  assert.deepEqual(bindings('1 = x'), [{ x: 1 }]);
  assert.deepEqual(bindings('x = "a"'), [{ x: 'a' }]);
  assert.deepEqual(bindings('x = null'), [{ x: null }]);
  assert.equal(run('1 = 2'), '[]');
  assert.deepEqual(bindings('x = 1; x = 1'), [{ x: 1 }]);
  assert.equal(run('x = 1; x = 2'), '[]');
});

test('arrays destructure pair by pair, waiting pairs bind', () => {
  assert.deepEqual(bindings('[x, y] = [1, 2]'), [{ x: 1, y: 2 }]);
  assert.deepEqual(bindings('[x, [y, [z]]] = [1, [2, [3]]]'), [{ x: 1, y: 2, z: 3 }]);
  assert.deepEqual(bindings('[x, y] = [y, 1]'), [{ x: 1, y: 1 }]);
  assert.deepEqual(bindings('[x, y] = [[y], 1]'), [{ x: [1], y: 1 }]);
  assert.equal(run('[x, y] = [1, 2]; x = 9'), '[]');
  assert.deepEqual(bindings('[x, 1] = [1, y]'), [{ x: 1, y: 1 }]);
});

test('objects destructure by evaluated key, key sets exact', () => {
  assert.deepEqual(bindings('{"a": x, "b": y} = {"b": 2, "a": 1}'), [{ x: 1, y: 2 }]);
  assert.deepEqual(bindings('{"a": x, "b": 1} = {"a": 1, "b": y}'), [{ x: 1, y: 1 }]);
  assert.deepEqual(bindings('{[1, 2]: v} = {[1, 2]: 5}'), [{ v: 5 }]);
  assert.deepEqual(bindings('{1.0: a, 1: b} = {1: 5}'), [{ b: 5 }]);
  assert.deepEqual(bindings('k := "a"; {k: v} = {"a": 1}'), [{ k: 'a', v: 1 }]);
  assert.equal(run('[{k: v}, k] = [{"a": 1}, "a"]'), '[]');
});

test('sets compare by value and never bind their elements', () => {
  assert.deepEqual(bindings('{1, 2} = {2, 1}'), [{}]);
  assert.deepEqual(bindings('x = {1, 2}'), [{ x: [1, 2] }]);
  assert.equal(run('{x} = {1}'), '[]');
  assert.equal(run('set() = {1}'), '[]');
  assert.deepEqual(bindings('[x, y] = [{1}, {2}]'), [{ x: [1], y: [2] }]);
});

test('refs and calls evaluate, refs branch', () => {
  assert.deepEqual(bindings('[a, b] = input.a'), []);
  assert.deepEqual(bindings('input.o = {"x": x, "y": y}'), [{ x: 1, y: 2 }]);
  assert.deepEqual(bindings('input.a[i] = 2'), [{ i: 1 }]);
  assert.deepEqual(bindings('[count([1, 2]), x] = [2, 9]'), [{ x: 9 }]);
  assert.equal(run('input.zzz = x'), '[]');
  assert.deepEqual(bindings('input.a = input.a'), [{}]);
});

test('a mismatch of kinds is the match error', () => {
  matchError('1 = [1]');
  matchError('[1] = {"a": 1}');
  matchError('[] = [1]');
  matchError('[1] = ["a"]');
  matchError('{"a": 1} = {"b": 1}');
  matchError('1 = "a"');
  matchError('set() = set()');
  matchError('[set()] = [set()]');
  matchError('s := set(); s = set()');
  matchError('x := [1]; x = {"a": 1}');
  assert.equal(run('[1] = [2]'), '[]');
  assert.equal(run('{"a": 1} = {"a": 2}'), '[]');
});

test('empty sets compare equal from a known value', () => {
  assert.deepEqual(bindings('x := [set()]; x = [set()]'), [{ x: [[]] }]);
  assert.deepEqual(bindings('y := set(); z := set(); y = z'), [{ y: [], z: [] }]);
  assert.deepEqual(bindings('[set()] = [x]'), [{ x: [] }]);
  assert.deepEqual(bindings('s := set(); t := s; t = set()'), [{ s: [], t: [] }]);
});

test('a base-data ref mismatches as a plain failure, a rule ref errors', () => {
  assert.equal(run('input.a = 1'), '[]');
  assert.deepEqual(bindings('input[i] = [1]'), []);
  assert.equal(run('x := input.a; x = 1'), '[]');
  const modules = ['package test\n\np := {"a": 1}\n'];
  matchError('data.test.p = [1]', { modules });
  matchError('x := data.test.p; x = [1]', { modules });
  const setModules = ['package test\n\np := [set()]\n'];
  matchError('data.test.p = [set()]', { modules: setModules });
  matchError('data.test.p = [x]', { modules: setModules });
  assert.deepEqual(bindings('[data.test.p] = [[set()]]', { modules: setModules }), [{}]);
});

test('destructuring := matches without the match error', () => {
  assert.deepEqual(bindings('[x, y] := [1, 2]'), [{ x: 1, y: 2 }]);
  assert.deepEqual(bindings('{"a": [x, {"b": y}]} := {"a": [1, {"b": 2}]}'), [{ x: 1, y: 2 }]);
  assert.equal(run('[x] := [1, 2]'), '[]');
  assert.equal(run('{"a": x} := {"b": 1}'), '[]');
  matchError('[x] := [set()]; x = set()');
});

test('unification in rules, heads and function arguments', () => {
  const modules = ['package test\n\np := [x, y] if { [x, y] = [3, 4] }\n'];
  assert.deepEqual(bindings('data.test.p = [a, b]', { modules }), [{ a: 3, b: 4 }]);
  const fn = ['package test\n\nf([set()]) := 1\n'];
  assert.deepEqual(bindings('data.test.f([set()]) = x', { modules: fn }), [{ x: 1 }]);
  const partial = ['package test\n\np contains x if { [x, 2] = input }\n'];
  assert.deepEqual(bindings('data.test.p = x', { modules: partial, input: '[1,2]' }), [{ x: [1] }]);
});
