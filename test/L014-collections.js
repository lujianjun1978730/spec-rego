// L014-collections: Array, object and set terms (DESIGN.md "Where OPA v1.23.0 decides": set and object
// terms evaluate in term order, so of equal elements the one that sorts first stands, and an object keeps
// the first key's spelling with the last value). Expected outcomes are OPA v1.23.0's.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { rego } from '../src/index.js';

const input = '{"a":[5,6,7],"o":{"x":1,"y":2},"s":"hi","n":1.0,"p":[1],"b":true}';
const run = (query, extra = {}) => rego({ query, input, ...extra });
const value = (query, extra) => JSON.parse(run(query, extra))[0]?.expressions.at(-1).value;

test('array terms build arrays, elements evaluated in place', () => {
  assert.deepEqual(value('[1, 2, 3]'), [1, 2, 3]);
  assert.deepEqual(value('[]'), []);
  assert.deepEqual(value('[1, [2, [3]], "x", true, null]'), [1, [2, [3]], 'x', true, null]);
  assert.deepEqual(value('[1, 2,]'), [1, 2]);
  assert.deepEqual(value('[input.a[0], input.s]'), [5, 'hi']);
  assert.deepEqual(value('[1,2][0]'), 1);
  assert.equal(run('[input.zzz]'), '[]');
  assert.equal(run('[1, input.zzz, 2]'), '[]');
});

test('array elements bind variables by iteration and by later refs', () => {
  assert.equal(
    run('x := [input.a[i], i]'),
    '[{"bindings":{"i":0,"x":[5,0]},"expressions":[{"text":"x := [input.a[i], i]","value":true}]},'
    + '{"bindings":{"i":1,"x":[6,1]},"expressions":[{"text":"x := [input.a[i], i]","value":true}]},'
    + '{"bindings":{"i":2,"x":[7,2]},"expressions":[{"text":"x := [input.a[i], i]","value":true}]}]',
  );
  assert.equal(
    run('x := [k, input.o[k]]'),
    '[{"bindings":{"k":"x","x":["x",1]},"expressions":[{"text":"x := [k, input.o[k]]","value":true}]},'
    + '{"bindings":{"k":"y","x":["y",2]},"expressions":[{"text":"x := [k, input.o[k]]","value":true}]}]',
  );
});

test('set terms dedupe by value in compare order, first spelling standing', () => {
  assert.deepEqual(value('{3, 1, 2}'), [1, 2, 3]);
  assert.deepEqual(value('set()'), []);
  assert.deepEqual(value('{1, 1, 2}'), [1, 2]);
  assert.equal(run('{1.0, 1}'), '[{"expressions":[{"text":"{1.0, 1}","value":[1.0]}]}]');
  assert.equal(run('{1, 1.0}'), '[{"expressions":[{"text":"{1, 1.0}","value":[1]}]}]');
  assert.equal(run('x := 1; {x, 1.0}'), '[{"bindings":{"x":1},"expressions":[{"text":"x := 1","value":true},{"text":"{x, 1.0}","value":[1.0]}]}]');
  assert.deepEqual(value('{{1,2},{2,3}}'), [[1, 2], [2, 3]]);
  assert.deepEqual(value('{[1,2],[3]}'), [[1, 2], [3]]);
  assert.deepEqual(value('{1, "a", true, null, [1], {"k":1}, {2}}'), [null, true, 1, 'a', [1], { k: 1 }, [2]]);
  assert.equal(run('{input.zzz}'), '[]');
  assert.equal(run('{1,2}[2]'), '[{"expressions":[{"text":"{1,2}[2]","value":2}]}]');
  assert.equal(run('{1,2}[3]'), '[]');
});

test('object terms take any value as a key, first spelling with the last value', () => {
  assert.deepEqual(value('{"a": 1, "b": 2}'), { a: 1, b: 2 });
  assert.deepEqual(value('{}'), {});
  assert.deepEqual(value('{1: 2, {3: 4}: 5}'), { 1: 2, '{"3":4}': 5 });
  assert.equal(run('{1.0: "a", 1: "b"}'), '[{"expressions":[{"text":"{1.0: \\"a\\", 1: \\"b\\"}","value":{"1.0":"b"}}]}]');
  assert.equal(run('{1: "b", 1.0: "a"}'), '[{"expressions":[{"text":"{1: \\"b\\", 1.0: \\"a\\"}","value":{"1":"a"}}]}]');
  assert.deepEqual(value('{"a": 1, "a": 2}'), { a: 2 });
  assert.deepEqual(value('{true: 1, false: 2, null: 3}'), { false: 2, true: 1, null: 3 });
  assert.equal(run('x := 1; {x: "v", 1.0: "w"}'), '[{"bindings":{"x":1},"expressions":[{"text":"x := 1","value":true},{"text":"{x: \\"v\\", 1.0: \\"w\\"}","value":{"1.0":"v"}}]}]');
  assert.equal(run('{input.zzz: 1}'), '[]');
  assert.equal(run('{"a": input.zzz}'), '[]');
});

test('of two entries with the same static key only the last value is evaluated', () => {
  // OPA settles equal static keys before evaluation: the dropped value's refs bind nothing.
  assert.equal(
    run('x := {1: input.a[i], 1: input.a[j]}'),
    '[{"bindings":{"j":0,"x":{"1":5}},"expressions":[{"text":"x := {1: input.a[i], 1: input.a[j]}","value":true}]},'
    + '{"bindings":{"j":1,"x":{"1":6}},"expressions":[{"text":"x := {1: input.a[i], 1: input.a[j]}","value":true}]},'
    + '{"bindings":{"j":2,"x":{"1":7}},"expressions":[{"text":"x := {1: input.a[i], 1: input.a[j]}","value":true}]}]',
  );
  assert.equal(
    run('x := {[1,2]: input.a[i], [1.0,2]: input.a[j]}'),
    '[{"bindings":{"j":0,"x":{"[1,2]":5}},"expressions":[{"text":"x := {[1,2]: input.a[i], [1.0,2]: input.a[j]}","value":true}]},'
    + '{"bindings":{"j":1,"x":{"[1,2]":6}},"expressions":[{"text":"x := {[1,2]: input.a[i], [1.0,2]: input.a[j]}","value":true}]},'
    + '{"bindings":{"j":2,"x":{"[1,2]":7}},"expressions":[{"text":"x := {[1,2]: input.a[i], [1.0,2]: input.a[j]}","value":true}]}]',
  );
  assert.equal(run('{1: input.zzz, 1: 2}'), '[{"expressions":[{"text":"{1: input.zzz, 1: 2}","value":{"1":2}}]}]');
  assert.equal(run('{1: 2, 1: input.zzz}'), '[]');
  assert.equal(
    run('x := {1.0: input.a[i], 1: 9}'),
    '[{"bindings":{"x":{"1.0":9}},"expressions":[{"text":"x := {1.0: input.a[i], 1: 9}","value":true}]}]',
  );
});

test('object keys bind through refs in the same term', () => {
  assert.equal(
    run('x := {k: input.o[k]}'),
    '[{"bindings":{"k":"x","x":{"x":1}},"expressions":[{"text":"x := {k: input.o[k]}","value":true}]},'
    + '{"bindings":{"k":"y","x":{"y":2}},"expressions":[{"text":"x := {k: input.o[k]}","value":true}]}]',
  );
  assert.equal(
    run('x := {input.o[k]: k}'),
    '[{"bindings":{"k":"x","x":{"1":"x"}},"expressions":[{"text":"x := {input.o[k]: k}","value":true}]},'
    + '{"bindings":{"k":"y","x":{"2":"y"}},"expressions":[{"text":"x := {input.o[k]: k}","value":true}]}]',
  );
});

test('collections in rules and rule heads', () => {
  assert.equal(
    run('data.test.p', { modules: ['package test\np := {"a": [1, 2]}\n'] }),
    '[{"expressions":[{"text":"data.test.p","value":{"a":[1,2]}}]}]',
  );
  assert.equal(
    run('data.test.p', { modules: ['package test\np := {x: {x1: 1}, y: {y1: 2}} if {\n x = "a"\n y = "b"\n x1 = "a1"\n y1 = "b1"\n}\n'] }),
    '[{"expressions":[{"text":"data.test.p","value":{"a":{"a1":1},"b":{"b1":2}}}]}]',
  );
  assert.equal(
    run('data.test.p', { modules: ['package test\np contains [1, 2] if { true }\np contains {"a": 1} if { true }\n'] }),
    '[{"expressions":[{"text":"data.test.p","value":[[1,2],{"a":1}]}]}]',
  );
  assert.equal(
    run('data.test.p', { modules: ['package test\np[[1, 2]] := "x"\n'] }),
    '[{"expressions":[{"text":"data.test.p","value":{"[1,2]":"x"}}]}]',
  );
});

test('malformed collections are parse errors', () => {
  for (const bad of ['{1:2, 3}', '{1, 2:3}', '[1 2]', '{,}', '[1,,2]', '{1:}', '[1,2', '{1,2', '{"a" 1}', '{:1}']) {
    assert.throws(() => run(bad), (err) => err.code === 'rego_parse_error', bad);
  }
  // set(1) is a call of an undefined function, a type error as in OPA, not a parse error.
  assert.throws(() => run('set(1)'), (err) => err.code === 'rego_type_error');
});

test('a first element that is one operand hands | to comprehensions, infix terms do not', () => {
  // Comprehensions are L026-L028: until they land, the handoff reaches their stub and the parse fails,
  // exactly as on the head; an infix first element never hands off and fails at the assign token.
  assert.throws(() => run('[x | x := 1]'), (err) => err.code === 'rego_parse_error');
  assert.throws(() => run('[x + 1 | x := 1]'), (err) => err.code === 'rego_parse_error');
  assert.throws(() => run('{k: v | k := "a"; v := 1}'), (err) => err.code === 'rego_parse_error');
});
