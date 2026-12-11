// L013-unify: unification `=` and destructuring `:=` (DESIGN.md "Evaluation", "Where OPA v1.23.0 decides"). Expected
// outcomes are OPA v1.23.0's.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { rego } from '../src/index.js';
import { Context, Env } from '../src/core/env.js';
import { parseQuery } from '../src/parser/parser.js';
import { unifyTerms } from '../src/lang/unify.js';

const input = '{"a":[1,[2,3],{"k":"v","n":null}],"s":"x","o":{"p":1,"q":[true,false]}}';
const data = '{"xs":[1,2,3],"ys":[3,2]}';
const run = (query) => rego({ query, input, data });
const bindings = (query) => JSON.parse(run(query)).map((row) => JSON.stringify(row.bindings ?? {}));

function compileError(query, message) {
  assert.throws(() => rego({ query, input }), (err) => {
    assert.deepEqual([err.name, err.code, err.message], ['RegoError', 'rego_compile_error', message]);
    return true;
  });
}

test('a variable on either side', () => {
  assert.equal(run('x = 1'), '[{"bindings":{"x":1},"expressions":[{"text":"x = 1","value":true}]}]');
  assert.deepEqual(bindings('1 = x'), ['{"x":1}']);
  assert.deepEqual(bindings('x = input.s'), ['{"x":"x"}']);
  assert.deepEqual(bindings('input.o.p = x'), ['{"x":1}']);
  assert.deepEqual(bindings('x = input.zzz'), []);
  assert.deepEqual(bindings('x = false'), ['{"x":false}']);
  assert.deepEqual(bindings('x = 1; x = 1'), ['{"x":1}']);
  assert.deepEqual(bindings('x = 1; x = 2'), []);
  assert.deepEqual(bindings('x = 1; y = x'), ['{"x":1,"y":1}']);
});

test('no variable: plain equality by value', () => {
  assert.deepEqual(bindings('1 = 1.0'), ['{}']);
  assert.deepEqual(bindings('1 = 2'), []);
  assert.deepEqual(bindings('"a" = "a"; null = null; [1, {"a": {2, 3}}] = [1, {"a": {3, 2}}]'), ['{}']);
  assert.deepEqual(bindings('input.a[0] = data.xs[0]'), ['{}']);
  assert.deepEqual(bindings('{1, 2} = {2, 1, 1}'), ['{}']);
  assert.deepEqual(bindings('{"a": 1} = {"a": 1, "b": 2}'), []);
  assert.deepEqual(bindings('[1, 2] = [1, 2, 3]'), []);
});

test('arrays as patterns', () => {
  assert.deepEqual(bindings('[x, y] = [1, 2]'), ['{"x":1,"y":2}']);
  assert.deepEqual(bindings('[x, [y, z], w] = input.a'), ['{"w":{"k":"v","n":null},"x":1,"y":2,"z":3}']);
  assert.deepEqual(bindings('input.a = [x, _, _]'), ['{"x":1}']);
  assert.deepEqual(bindings('[x, x] = [1, 1]'), ['{"x":1}']);
  assert.deepEqual(bindings('[x, x] = [1, 2]'), []);
  assert.deepEqual(bindings('[x, 2] = [1, 2]'), ['{"x":1}']);
  assert.deepEqual(bindings('[x, 3] = [1, 2]'), []);
  assert.deepEqual(bindings('[x] = [1, 2]'), []);
  assert.deepEqual(bindings('[x, y] = input.s'), []);
  assert.deepEqual(bindings('[] = []'), ['{}']);
});

test('objects as patterns: values bind, keys are looked up', () => {
  assert.deepEqual(bindings('{"k": x, "n": y} = input.a[2]'), ['{"x":"v","y":null}']);
  assert.deepEqual(bindings('{"p": 1, "q": [x, y]} = input.o'), ['{"x":true,"y":false}']);
  assert.deepEqual(bindings('{"k": x} = input.a[2]'), []);
  assert.deepEqual(bindings('{"k": x, "zzz": y} = input.a[2]'), []);
  assert.deepEqual(bindings('{input.s: v} = {"x": 7}'), ['{"v":7}']);
  assert.deepEqual(bindings('{"a": x, "b": 2} = {"b": y, "a": 1}'), ['{"x":1,"y":2}']);
});

test('variables on both sides, and a variable bound to a variable', () => {
  assert.deepEqual(bindings('[x, 1] = [2, y]'), ['{"x":2,"y":1}']);
  assert.deepEqual(bindings('[x, y] = [y, 1]'), ['{"x":1,"y":1}']);
  assert.deepEqual(bindings('[x, y, z] = [y, z, 3]'), ['{"x":3,"y":3,"z":3}']);
  assert.deepEqual(bindings('[x, [y]] = [[y], [2]]'), ['{"x":[2],"y":2}']);
  assert.deepEqual(bindings('[x, [y]] = [[y], 2]'), []);
  assert.deepEqual(bindings('{"a": x, "b": y} = {"a": y, "b": "v"}'), ['{"x":"v","y":"v"}']);
});

test('a set inside a pattern is read when its place is reached', () => {
  assert.deepEqual(bindings('[x, {x}] = [1, {1}]'), ['{"x":1}']);
  assert.deepEqual(bindings('{"a": x, "b": {x, 2}} = {"a": 1, "b": {2, 1}}'), ['{"x":1}']);
  assert.deepEqual(bindings('[{x}, x] = [{1}, 1]'), []);
});

test("an object's values are unified in the order of its keys, as OPA sorts them", () => {
  assert.deepEqual(bindings('{"b": x, "a": {x}} = {"b": 1, "a": {1}}'), []);
  assert.deepEqual(bindings('{"a": x, "b": {x}} = {"a": 1, "b": {1}}'), ['{"x":1}']);
  assert.deepEqual(bindings('{"b": {x}, "a": x} = {"a": 1, "b": {1}}'), ['{"x":1}']);
  assert.deepEqual(bindings('{2: x, 1: y} = {1: "p", 2: "q"}'), ['{"x":"q","y":"p"}']);
});

test('a variable bound to a variable takes its spelling', () => {
  assert.equal(rego({ query: '[x, y, x] = [y, 1.0, 1]' }), '[{"bindings":{"x":1.0,"y":1.0},"expressions":[{"text":"[x, y, x] = [y, 1.0, 1]","value":true}]}]');
});

test('refs with variables on either side iterate', () => {
  assert.deepEqual(bindings('x = data.xs[i]'), ['{"i":0,"x":1}', '{"i":1,"x":2}', '{"i":2,"x":3}']);
  assert.deepEqual(bindings('data.xs[i] = data.ys[j]'), ['{"i":1,"j":1}', '{"i":2,"j":0}']);
  assert.deepEqual(bindings('data.xs[i] = 2'), ['{"i":1}']);
  assert.deepEqual(bindings('[i, x] = [1, data.xs[i]]'), ['{"i":1,"x":2}']);
  assert.deepEqual(bindings('[data.xs[i], 3] = [2, data.ys[j]]'), ['{"i":1,"j":0}']);
});

test('`:=` destructures the same patterns', () => {
  assert.equal(run('[x, y] := [1, 2]'), '[{"bindings":{"x":1,"y":2},"expressions":[{"text":"[x, y] := [1, 2]","value":true}]}]');
  assert.deepEqual(bindings('[x, [y, _], {"k": z, "n": _}] := input.a'), ['{"x":1,"y":2,"z":"v"}']);
  assert.deepEqual(bindings('{"p": a, "q": [b, c]} := input.o'), ['{"a":1,"b":true,"c":false}']);
  assert.deepEqual(bindings('[x, y] := [1]'), []);
  assert.deepEqual(bindings('[input, x] := [1, 2]; input'), ['{"input":1,"x":2}']);
  assert.deepEqual(bindings('[x, y] := input.s'), []);
});

test('a `:=` pattern holding a constant', () => {
  compileError('[x, 1] := [2, 1]', 'cannot assign to number');
  compileError('[x, "a", 1] := [2, "a", 1]', 'cannot assign to string');
  compileError('{"a": x, "b": true} := {"a": 1, "b": true}', 'cannot assign to boolean');
  compileError('{"b": 1, "a": "s"} := {"a": "s", "b": 1}', 'cannot assign to string');
  compileError('[x, input.s] := [1, "x"]', 'cannot assign to ref');
  compileError('{1, x} := {1, 2}', 'cannot assign to set');
});

test('unifyTerms', () => {
  const ctx = new Context({ program: { modules: [], query: [], tree: null }, data: null, input: undefined });
  const [a, b] = parseQuery('[x, 2]; [1, y]').map((literal) => literal.term);
  const envs = [...unifyTerms(a, b, Env.of(ctx))];
  assert.equal(envs.length, 1);
  assert.deepEqual([envs[0].lookup('x').text, envs[0].lookup('y').text], ['1', '2']);
});
