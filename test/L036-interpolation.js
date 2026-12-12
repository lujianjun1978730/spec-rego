// L036-interpolation: template strings `$"…{expr}…"` and `` $`…` `` (DESIGN.md "Leaves"). Expected
// outcomes are OPA v1.23.0's.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { rego } from '../src/index.js';

const run = (query, extra = {}) => JSON.parse(rego({ query, ...extra })).map((row) => row.bindings ?? {});

test('literal text, escapes and the raw form', () => {
  assert.deepEqual(run('x = $""'), [{ x: '' }]);
  assert.deepEqual(run('x = $"foo bar"'), [{ x: 'foo bar' }]);
  assert.deepEqual(run('x = $"\\t\\n\\""'), [{ x: '\t\n"' }]);
  assert.deepEqual(run('x = $"\\{42} \\{{42}"'), [{ x: '{42} {42' }]);
  assert.deepEqual(run('x = $`foo\nbar`'), [{ x: 'foo\nbar' }]);
  assert.deepEqual(run('x = $`\\{42} \\\\`'), [{ x: '{42} \\\\' }]);
  assert.deepEqual(run('x = $"a}b ${1}"'), [{ x: 'a}b $1' }]);
});

test('values render as text, strings as themselves', () => {
  assert.deepEqual(
    run('x = $"{42}, {13.37}, {true}, {"foo"}, {null}"'),
    [{ x: '42, 13.37, true, foo, null' }],
  );
  assert.deepEqual(
    run('x = $"{[]}, {[1, "a"]}, {set()}, {{42}}, {{}}, {{"a": "b"}}"'),
    [{ x: '[], [1, "a"], set(), {42}, {}, {"a": "b"}' }],
  );
  assert.deepEqual(run('x = $"{1 + 2} {count([1, 2])} {1 < 2} {1 in [1]}"'), [{ x: '3 2 true true' }]);
});

test('undefined parts render as <undefined>, the template stays defined', () => {
  assert.deepEqual(run('x = $"{input.x}, {data.y}"'), [{ x: '<undefined>, <undefined>' }]);
  assert.deepEqual(run('x = $"{1 / 0}"'), [{ x: '<undefined>' }]);
  assert.deepEqual(
    run('x = $"{$"{data.a}"} {$"{$"{data.b}"} baz"}"', { data: '{"b": "bar"}' }),
    [{ x: '<undefined> bar baz' }],
  );
});

test('variables, refs and nesting', () => {
  assert.deepEqual(run('a = "foo"; x = $"<{a} {input.b}>"', { input: '{"b": "bar"}' }), [{ a: 'foo', x: '<foo bar>' }]);
  assert.deepEqual(run('x = $"{$"{$"{42}"}"}"'), [{ x: '42' }]);
  assert.deepEqual(run('x = $"user_{input.id}"', { input: '{"id": 1}' }), [{ x: 'user_1' }]);
});

test('a template in a function argument matches by its anchors', () => {
  const modules = ['package test\np := f("foo bar")\nf($"foo {x}") := x if { x = "bar" }\n'];
  assert.deepEqual(run('data.test.p = x', { modules }), [{ x: 'bar' }]);
});

test('refused expression forms carry OPA messages', () => {
  const refused = [
    ['x = $"{}"', 'empty template-string expression'],
    ['x = $"{1 = 1}"', "unexpected unification ('=') in template-string expression"],
    ['x = $"{y := 3}"', "unexpected assignment (':=') in template-string expression"],
    ['x = $"{not input.x}"', "unexpected negation ('not') in template-string expression"],
    ['x = $"{some x in [1]}"', "unexpected 'some' in template-string expression"],
    ['x = $"\\q"', 'illegal escape sequence'],
    ['x = $"unterminated', 'non-terminated string'],
  ];
  for (const [query, message] of refused) {
    assert.throws(() => rego({ query }), (err) => {
      assert.deepEqual([err.name, err.code, err.message], ['RegoError', 'rego_parse_error', message]);
      return true;
    }, query);
  }
});
