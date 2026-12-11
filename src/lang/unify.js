// L013-unify: unification `=` and destructuring (DESIGN.md "Evaluation" and "Where OPA v1.23.0 decides"). The
// special `eq` unifies its two terms; an ArrayTerm and an ObjectTerm match a known value as patterns, which is how
// `:=` destructures too. Either side may hold unbound variables: a side with none is evaluated and the other matched
// against each of its values; two arrays are unified element by element and two objects value by value over equal
// keys (an object's keys are never patterns), so `[x, 1] = [2, y]` binds both; and a pair whose two sides are both
// unbound waits until another pair has bound one, so `[x, y] = [y, 1]` binds both to 1.

import { evaluate, intercept, match } from '../core/eval.js';
import { defineMatch, defineSpecial } from '../core/registry.js';
import { matchAll } from '../core/rule-values.js';
import { compare, equal, isArray, isObject } from '../core/value.js';
import './unify/safety.js';

// Whether `term` is a pattern still open under `env`: an unbound variable, or an array or object holding one where a
// pattern may stand (an object's keys are not such a place).
function isOpen(term, env) {
  if (term.kind === 'Var') return !env.isBound(term.name);
  if (term.kind === 'ArrayTerm') return term.items.some((item) => isOpen(item, env));
  if (term.kind === 'ObjectTerm') return term.entries.some(([, value]) => isOpen(value, env));
  return false;
}

function* matchArray(term, value, env) {
  if (isArray(value) && value.length === term.items.length) yield* matchAll(term.items, value, 0, env);
}

// Every env under which the terms `terms` from the `i`-th on all have values, with those values: [keys, env].
function* evaluatedKeys(terms, i, env, keys) {
  if (i === terms.length) {
    yield [keys, env];
    return;
  }
  for (const [key, e] of evaluate(terms[i], env)) yield* evaluatedKeys(terms, i + 1, e, [...keys, key]);
}

// The entries of an object pattern as [key value, value term] pairs in the order of their keys, which is the order
// OPA unifies an object's values in (its keys are sorted), under every env that gives the keys values.
function* keyed(entries, env) {
  for (const [keys, e] of evaluatedKeys(entries.map((entry) => entry[0]), 0, env, [])) {
    yield [keys.map((key, i) => [key, entries[i][1]]).sort((x, y) => compare(x[0], y[0])), e];
  }
}

// Every env that matches the keyed entries `pairs` from the `i`-th on against the object `value`.
function* matchKeyed(pairs, value, i, env) {
  if (i === pairs.length) {
    yield env;
    return;
  }
  const found = value.get(pairs[i][0]);
  if (found !== undefined) for (const bound of match(pairs[i][1], found, env)) yield* matchKeyed(pairs, value, i + 1, bound);
}

function* matchObject(term, value, env) {
  if (!isObject(value) || value.size !== term.entries.length) return;
  for (const [pairs, e] of keyed(term.entries, env)) yield* matchKeyed(pairs, value, 0, e);
}

// The registry holds the matchers and the special; the core this leaf lands over destructures and unifies itself
// before it looks there, so they also stand in front of the core's own (core/eval.js intercept).
defineMatch('ArrayTerm', matchArray);
defineMatch('ObjectTerm', matchObject);
intercept('match', 'ArrayTerm', matchArray);
intercept('match', 'ObjectTerm', matchObject);

// The pairs of values two object patterns unify, [left value term, right value term] each, in the order of their
// keys, under every env that gives the keys values; nothing when their keys differ.
function* objectPairs(a, b, env) {
  if (a.entries.length !== b.entries.length) return;
  for (const [left, mid] of keyed(a.entries, env)) {
    for (const [right, e] of keyed(b.entries, mid)) {
      if (left.every((pair, i) => equal(pair[0], right[i][0]))) yield [left.map((pair, i) => [pair[1], right[i][1]]), e];
    }
  }
}

// The pairs one pair of patterns of the same shape breaks into, with the env they hold under; null when the pair is
// not two arrays or two objects.
function structural(a, b, env) {
  if (a.kind === 'ArrayTerm' && b.kind === 'ArrayTerm') {
    return a.items.length === b.items.length ? [[a.items.map((item, i) => [item, b.items[i]]), env]] : [];
  }
  if (a.kind === 'ObjectTerm' && b.kind === 'ObjectTerm') return objectPairs(a, b, env);
  return null;
}

// Every env that unifies each of `pairs`; `waiting` holds the pairs whose two sides were both open when met: one of
// them is taken up again as soon as a side of it is bound, as a variable bound to a variable follows it.
function* solve(pairs, waiting, env) {
  const ready = waiting.findIndex(([a, b]) => !isOpen(a, env) || !isOpen(b, env));
  if (ready !== -1) {
    yield* solve([waiting[ready], ...pairs], waiting.filter((_, i) => i !== ready), env);
    return;
  }
  if (pairs.length === 0) {
    if (waiting.length === 0) yield env;
    return;
  }
  const [[a, b], ...rest] = pairs;
  const openA = isOpen(a, env);
  const openB = isOpen(b, env);
  const parts = openA || openB ? structural(a, b, env) : null;
  if (parts !== null) {
    for (const [inner, e] of parts) yield* solve([...inner, ...rest], waiting, e);
  } else if (openA && openB) {
    yield* solve(rest, [...waiting, [a, b]], env);
  } else {
    const [known, pattern] = openA ? [b, a] : [a, b];
    for (const [value, e] of evaluate(known, env)) for (const bound of match(pattern, value, e)) yield* solve(rest, waiting, bound);
  }
}

const PARTS = { ArrayTerm: (term) => term.items, ObjectTerm: (term) => term.entries.flat(), SetTerm: (term) => term.items };
const PLAIN = new Set(['Scalar', 'Var']);

// The refs, calls and other terms to evaluate inside the pattern `term`, in order: OPA evaluates them before the
// unification, so that `x = [i, input.xs[i]]` binds `i` first. A side that is itself such a term stays whole, and
// so does a set inside a pattern, read when its pair is reached: `[x, {x}] = [1, {1}]` binds `x` first.
function dynamicParts(term, out) {
  for (const part of PARTS[term.kind]?.(term) ?? []) {
    if (Object.hasOwn(PARTS, part.kind)) dynamicParts(part, out);
    else if (!PLAIN.has(part.kind)) out.push(part);
  }
  return out;
}

// `term` with each of its dynamic parts replaced by the value `known` holds for it.
function plugged(term, known) {
  if (known.has(term)) return { kind: 'Scalar', text: term.text, value: known.get(term) };
  if (term.kind === 'ArrayTerm') return { ...term, items: term.items.map((item) => plugged(item, known)) };
  if (term.kind === 'ObjectTerm') return { ...term, entries: term.entries.map(([k, v]) => [plugged(k, known), plugged(v, known)]) };
  if (term.kind === 'SetTerm') return { ...term, items: term.items.map((item) => plugged(item, known)) };
  return term;
}

function* unifyPlugged(a, b, parts, i, env, known) {
  if (i === parts.length) {
    yield* solve([[plugged(a, known), plugged(b, known)]], [], env);
    return;
  }
  for (const [value, e] of evaluate(parts[i], env)) {
    known.set(parts[i], value);
    yield* unifyPlugged(a, b, parts, i + 1, e, known);
  }
}

/** The envs under which the terms `a` and `b` are equal. */
export function unifyTerms(a, b, env) {
  const parts = dynamicParts(b, dynamicParts(a, []));
  return parts.length === 0 ? solve([[a, b]], [], env) : unifyPlugged(a, b, parts, 0, env, new Map());
}

const eq = (call, env) => (call.args.length === 2 ? unifyTerms(call.args[0], call.args[1], env) : []);

defineSpecial('eq', eq);

const isEq = (term) => term.kind === 'Call' && term.target?.kind === 'builtin' && term.target.name === 'eq';

intercept('literal', 'Expr', (literal, env, next) => (isEq(literal.term) ? eq(literal.term, env) : next()));

intercept('node', 'Call', (call, env, next) => {
  if (!isEq(call)) return next();
  return (function* unified() {
    for (const e of eq(call, env)) yield [true, e];
  })();
});
