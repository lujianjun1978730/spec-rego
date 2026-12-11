// L014-collections: Array, object and set terms: `[…]`, `{k: v}`, `{a, b}`, `set()`, any value as a key, their
// elements evaluated. Its row is in DESIGN.md "Leaves".
//
// A composite takes a value for every way its elements take theirs, each element evaluated under what the ones before
// it bound; one undefined element makes it undefined. An array's elements run as written. A set's elements and an
// object's keys are terms of a set already, equal terms once, and run in term order (core/term-order.js), so of
// equal values the one whose term sorts first stands, and an object's later value.

import { evaluate, intercept } from '../core/eval.js';
import { ready } from '../core/iteration.js';
import { defineNode, defineSyntax } from '../core/registry.js';
import { entriesInOrder, inOrder } from '../core/term-order.js';
import { arrayOf, objectOf, setOf } from '../core/value.js';
import './collections/bodies.js';
import './collections/checks.js';
import { evalCall, evalRef, keepWritten } from './collections/keys.js';
import { parseArray, parseBraces, parseEmptySet } from './collections/parse.js';
import { showResults } from './collections/shown.js';

const results = (term, env) => evaluate(term, env)[Symbol.iterator]();

// Every [values, env] of `terms`, left to right: one open iterator a term, the last one's next result asked for first,
// in a loop, so that a literal of any length costs no stack.
function* valuesOf(terms, env) {
  if (terms.length === 0) {
    yield [[], env];
    return;
  }
  const values = [];
  const open = [results(terms[0], env)];
  while (open.length > 0) {
    const at = open.length - 1;
    const { done, value } = open[at].next();
    if (done) open.pop();
    else {
      values[at] = value[0];
      if (at === terms.length - 1) yield [values.slice(), value[1]];
      else open.push(results(terms[at + 1], value[1]));
    }
  }
}

function objectFrom(flat, terms) {
  const pairs = [];
  for (let i = 0; i < flat.length; i += 2) pairs.push([flat[i], flat[i + 1]]);
  const object = objectOf(pairs);
  keepWritten(object, terms, pairs);
  return object;
}

function setFrom(items, terms) {
  const set = setOf(items);
  keepWritten(set, terms, items.map((item) => [item, item]));
  return set;
}

// The evaluator of a kind of composite: `termsOf(node)` its elements in the order they run, `build(values, terms)`
// its value.
function composite(termsOf, build) {
  const known = new WeakMap();
  return function* evalComposite(node, env) {
    if (!known.has(node)) known.set(node, termsOf(node));
    const terms = known.get(node);
    for (const first of ready(terms, env, evaluate)) {
      for (const [values, e] of valuesOf(terms, first)) yield [build(values, terms), e];
    }
  };
}

defineSyntax('term', '[', parseArray);
defineSyntax('term', '{', parseBraces);
defineSyntax('term', 'set()', parseEmptySet);
const KINDS = {
  ArrayTerm: composite((node) => node.items, (values) => arrayOf(values)),
  ObjectTerm: composite((node) => entriesInOrder(node.entries).flat(), objectFrom),
  SetTerm: composite((node) => inOrder(node.items), setFrom),
};

// The evaluation core builds simple composites itself; this leaf's evaluators stand in front of it.
for (const [kind, run] of Object.entries(KINDS)) {
  defineNode(kind, run);
  intercept('node', kind, (node, env) => run(node, env));
}
intercept('node', 'Ref', evalRef);
intercept('node', 'Call', evalCall);
showResults();
