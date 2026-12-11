// L019-virtual-docs: virtual documents (DESIGN.md "Rules and documents"). A ref that stops above rules reads a
// package as an object of its children's documents; a variable in a ref ranges over the rule tree's keys, nested
// packages and base keys included; a segment read from another document chooses the rule a ref names.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { rego } from '../src/index.js';

const run = (modules, query, extra = {}) => rego({ modules, query, ...extra });
const rows = (text) => JSON.parse(text).map((row) => row.bindings);
const bound = (text, bindings) =>
  `[{"bindings":${bindings},"expressions":[{"text":${JSON.stringify(text)},"value":true}]}]`;

test('a ref that stops above rules reads the package as an object', () => {
  const modules = ['package test\np := 1\nq := 2', 'package test.sub\nr := 3'];
  assert.equal(run(modules, 'data.test = x'), bound('data.test = x', '{"x":{"p":1,"q":2,"sub":{"r":3}}}'));
  assert.equal(run(modules, 'data.test.sub = x'), bound('data.test.sub = x', '{"x":{"r":3}}'));
  assert.equal(run(['package test\n'], 'data.test = x'), bound('data.test = x', '{"x":{}}'));
});

test('an undefined rule and a function are no part of the extent', () => {
  const modules = ['package test\np := 1 if { false }\nf(x) := x\nq := 2'];
  assert.equal(run(modules, 'data.test = x'), bound('data.test = x', '{"x":{"q":2}}'));
  assert.throws(
    () => run(modules, 'data.test.f = x'),
    (err) => err.code === 'rego_type_error' && err.message === 'function data.test.f used as reference, not called',
  );
  assert.deepEqual(rows(run(modules, 'data.test[k] = x')), [{ k: 'q', x: 2 }]);
});

test('a variable ranges over packages, nested packages and rules', () => {
  const modules = ['package a\np := 1', 'package b.c\nq := 2'];
  assert.deepEqual(rows(run(modules, 'data[k] = x')), [
    { k: 'a', x: { p: 1 } },
    { k: 'b', x: { c: { q: 2 } } },
  ]);
  assert.deepEqual(rows(run(modules, 'data[k][j] = x')), [
    { j: 'c', k: 'b', x: { q: 2 } },
    { j: 'p', k: 'a', x: 1 },
  ]);
  const nested = ['package test\np := 1', 'package test.sub\nq := 2'];
  assert.deepEqual(rows(run(nested, 'data.test[k] = x')), [
    { k: 'p', x: 1 },
    { k: 'sub', x: { q: 2 } },
  ]);
  assert.deepEqual(rows(run(nested, 'data.test[k][j] = x')), [{ j: 'q', k: 'sub', x: 2 }]);
});

test('a variable ranges over the base keys and the virtual keys of one node', () => {
  const modules = ['package test\np := 1'];
  const extra = { data: '{"test":{"z":9},"other":5}' };
  assert.deepEqual(rows(run(modules, 'data.test[k] = x', extra)), [
    { k: 'p', x: 1 },
    { k: 'z', x: 9 },
  ]);
  assert.deepEqual(rows(run(modules, 'data[k] = x', extra)), [
    { k: 'other', x: 5 },
    { k: 'test', x: { p: 1, z: 9 } },
  ]);
});

test('the base document merges under the extent at every depth', () => {
  const modules = ['package a.b\np := 1'];
  const extra = { data: '{"a":{"b":{"base":1},"other":2}}' };
  assert.equal(run(modules, 'data.a = x', extra), bound('data.a = x', '{"x":{"b":{"base":1,"p":1},"other":2}}'));
  assert.deepEqual(rows(run(modules, 'data.a[k][j] = x', extra)), [
    { j: 'base', k: 'b', x: 1 },
    { j: 'p', k: 'b', x: 1 },
  ]);
});

test('a segment read from another document chooses the rule', () => {
  const modules = ['package test\np := 1\nq := 2', 'package cfg\nk := "q"'];
  assert.equal(run(modules, 'data.test[data.cfg.k] = x'), bound('data.test[data.cfg.k] = x', '{"x":2}'));
  assert.equal(
    run(modules, 'data.test[input.k] = x', { input: '{"k":"p"}' }),
    bound('data.test[input.k] = x', '{"x":1}'),
  );
  const multi = ['package test\np := 1\nq := 2', 'package cfg\nk contains "p"\nk contains "q"'];
  assert.deepEqual(rows(run(multi, 'data.test[data.cfg.k[_]] = x')), [{ x: 1 }, { x: 2 }]);
});

test('a conflicting rule raises only when the walk reaches it', () => {
  const modules = ['package test\np := 1\np := 2\nq := 3'];
  assert.equal(run(modules, 'data.test.q = x'), bound('data.test.q = x', '{"x":3}'));
  const conflict = (err) => err.code === 'eval_conflict_error'
    && err.message.startsWith('rule data.test.p produced conflicting values');
  assert.throws(() => run(modules, 'data.test = x'), conflict);
  assert.throws(() => run(modules, 'data.test[k] = x'), conflict);
});

test('an object rule answers one key by lookup and every key by its value', () => {
  const modules = ['package test\np[k] := 1 if { k := "a" }\np[k] := 2 if { k := "a" }\np[k] := 3 if { k := "b" }'];
  assert.equal(run(modules, 'data.test.p.b = x'), bound('data.test.p.b = x', '{"x":3}'));
  const conflict = (err) => err.code === 'eval_conflict_error' && err.message === 'object keys must be unique';
  assert.throws(() => run(modules, 'data.test.p = x'), conflict);
  assert.throws(() => run(modules, 'data.test.p[k] = x'), conflict);
  const withChild = ['package test\np[k] := 1 if { k := "a" }\np.q := 5'];
  assert.equal(run(withChild, 'data.test.p = x'), bound('data.test.p = x', '{"x":{"a":1,"q":5}}'));
  assert.deepEqual(rows(run(withChild, 'data.test.p[k] = x')), [
    { k: 'a', x: 1 },
    { k: 'q', x: 5 },
  ]);
});

test('set and complete values are walked into, undefined refs stay undefined', () => {
  const modules = ['package test\np contains 1\np contains 2\nq := {"n": 5}'];
  assert.deepEqual(rows(run(modules, 'data.test.p[k] = x')), [
    { k: 1, x: 1 },
    { k: 2, x: 2 },
  ]);
  assert.equal(run(modules, 'data.test.q[k] = x'), bound('data.test.q[k] = x', '{"k":"n","x":5}'));
  assert.equal(run(modules, 'data.test.nope = x'), '[]');
  assert.equal(run(modules, 'data.nope.deeper = x'), '[]');
  assert.equal(run(modules, 'data.test.q.n.deeper = x'), '[]');
});

test('a with replacement shadows the rules at and below the replaced ref', () => {
  const modules = ['package generated\nq["a"] := 1\nq["b"] := 2\np[x] := y if { data.generated.q[x] = y with data.generated.q as {"a": 3, "c": 4} }'];
  assert.equal(run(modules, 'data.generated.p = x'), bound('data.generated.p = x', '{"x":{"a":3,"c":4}}'));
  const plain = ['package generated\nq["a"] := 1\nq["b"] := 2'];
  assert.deepEqual(rows(run(plain, 'data.generated.q[x] = y with data.generated.q as {"a": 3, "c": 4}')), [
    { x: 'a', y: 3 },
    { x: 'c', y: 4 },
  ]);
  assert.equal(
    run(plain, 'data.generated.q.b = y with data.generated.q as {"a": 3, "c": 4}'),
    '[]',
  );
  assert.equal(
    run(plain, 'data.generated = x with data.generated as {"z": 9}'),
    bound('data.generated = x with data.generated as {"z": 9}', '{"x":{"z":9}}'),
  );
  assert.equal(
    run(plain, 'data.generated.q = x with data.generated.q.a as 99'),
    bound('data.generated.q = x with data.generated.q.a as 99', '{"x":{"a":99,"b":2}}'),
  );
  assert.deepEqual(rows(run(plain, 'data.generated.q[x] = y', { data: '{"generated":{"q":{"c":4}}}' })), [
    { x: 'a', y: 1 },
    { x: 'b', y: 2 },
    { x: 'c', y: 4 },
  ]);
});

test('rules read virtual documents of their own and other packages', () => {
  const modules = [
    'package test\np := data.test.q + 1\nq := 10\nr := data.other',
    'package other\ns := data.test.p',
  ];
  assert.equal(run(modules, 'data.test.r = x'), bound('data.test.r = x', '{"x":{"s":11}}'));
  assert.deepEqual(rows(run(modules, 'data[k].q = x')), [{ k: 'test', x: 10 }]);
});
