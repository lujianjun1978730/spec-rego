// L014-collections: Array, object and set terms: `[…]`, `{k: v}`, `{a, b}`, `set()`, any value as a key, their
// elements evaluated (DESIGN.md "Where OPA v1.23.0 decides": set and object terms evaluate in term order, so of
// equal elements the one that sorts first stands, and an object keeps the first key's spelling with the last value).

import { evaluate, intercept } from '../core/eval.js';
import { defineNode, defineSyntax, syntaxOf } from '../core/registry.js';
import { INFIX, TERM_POWER } from '../core/syntax.js';
import { arrayOf, compare, compareStrings, keyOf, objectOf, setOf } from '../core/value.js';

// OPA's order of terms: scalars by value, then variables by name, calls, refs by head and path, then the
// composite terms element by element; a set's or object's parts are taken in this order first. Equal terms
// keep their source order (the sort is stable), as OPA's do.
const RANK = {
  Scalar: 0, Var: 1, Call: 2, Ref: 3, ArrayTerm: 4, ObjectTerm: 5, SetTerm: 6,
  ArrayCompr: 7, ObjectCompr: 8, SetCompr: 9, Template: 10,
};

function compareTermLists(a, b) {
  const len = Math.min(a.length, b.length);
  for (let i = 0; i < len; i++) {
    const c = compareTerms(a[i], b[i]);
    if (c !== 0) return c;
  }
  return Math.sign(a.length - b.length);
}

function sortedTerms(terms) {
  return [...terms].sort(compareTerms);
}

function sortedEntries(entries) {
  return [...entries].sort((x, y) => compareTerms(x[0], y[0]));
}

function compareEntries(a, b) {
  const x = sortedEntries(a);
  const y = sortedEntries(b);
  const len = Math.min(x.length, y.length);
  for (let i = 0; i < len; i++) {
    const c = compareTerms(x[i][0], y[i][0]) || compareTerms(x[i][1], y[i][1]);
    if (c !== 0) return c;
  }
  return Math.sign(x.length - y.length);
}

function compareTerms(a, b) {
  if (a === b) return 0;
  const ra = RANK[a.kind] ?? 11;
  const rb = RANK[b.kind] ?? 11;
  if (ra !== rb) return ra < rb ? -1 : 1;
  switch (a.kind) {
    case 'Scalar': return compare(a.value, b.value);
    case 'Var': return compareStrings(a.name, b.name);
    case 'Call': return compareTerms(a.fn, b.fn) || compareTermLists(a.args, b.args);
    case 'Ref': return compareTerms(a.head, b.head) || compareTermLists(a.path, b.path);
    case 'ArrayTerm': return compareTermLists(a.items, b.items);
    case 'SetTerm': return compareTermLists(sortedTerms(a.items), sortedTerms(b.items));
    case 'ObjectTerm': return compareEntries(a.entries, b.entries);
    default: return compareStrings(a.text ?? '', b.text ?? '');
  }
}

// The values of a sequence of steps under `env`, each step an evaluator `env -> [value, env]` pairs: one
// result list per combination, indexed by step. A step that yields nothing yet is deferred until another
// step binds the variables it needs (OPA evaluates a term's refs before constructing it); when no pending
// step yields, the combination is undefined.
function* evalSteps(steps, env, pending, results) {
  if (pending.length === 0) {
    yield [results, env];
    return;
  }
  for (const idx of pending) {
    const it = steps[idx](env)[Symbol.iterator]();
    const first = it.next();
    if (first.done) continue;
    const rest = pending.filter((i) => i !== idx);
    function* pairs() {
      yield first.value;
      yield* it;
    }
    for (const [v, e] of pairs()) {
      const next = [...results];
      next[idx] = v;
      yield* evalSteps(steps, e, rest, next);
    }
    return;
  }
}

const stepsOf = (terms) => terms.map((t) => (env) => evaluate(t, env));

function* evalArrayTerm(node, env) {
  const steps = stepsOf(node.items);
  for (const [vals, e] of evalSteps(steps, env, steps.map((_, i) => i), [])) yield [arrayOf(vals), e];
}

function* evalSetTerm(node, env) {
  const steps = stepsOf(sortedTerms(node.items));
  for (const [vals, e] of evalSteps(steps, env, steps.map((_, i) => i), [])) yield [setOf(vals), e];
}

// The value of a term that needs no evaluation (a scalar, or a collection of such terms), or undefined when
// the term mentions a variable, a ref or a call. No Rego value is undefined, so it marks "not static".
function staticValue(term) {
  switch (term.kind) {
    case 'Scalar': return term.value;
    case 'ArrayTerm': {
      const vals = term.items.map(staticValue);
      return vals.includes(undefined) ? undefined : arrayOf(vals);
    }
    case 'SetTerm': {
      const vals = term.items.map(staticValue);
      return vals.includes(undefined) ? undefined : setOf(vals);
    }
    case 'ObjectTerm': {
      const pairs = [];
      for (const [k, v] of term.entries) {
        const kv = staticValue(k);
        const vv = staticValue(v);
        if (kv === undefined || vv === undefined) return undefined;
        pairs.push([kv, vv]);
      }
      return objectOf(pairs);
    }
    default: return undefined;
  }
}

// OPA builds an object term's entries into an object before evaluating anything, so of two entries whose
// keys are the same static value only one survives — the first key's spelling with the last entry's value —
// and the dropped entries' values are never evaluated (their refs bind nothing). Entries with non-static
// keys are all kept; equal keys among those are settled at construction, as before.
function dedupeStaticKeys(entries) {
  const out = [];
  const at = new Map();
  for (const [k, v] of entries) {
    const kv = staticValue(k);
    if (kv === undefined) {
      out.push([k, v]);
      continue;
    }
    const id = keyOf(kv);
    const idx = at.get(id);
    if (idx === undefined) {
      at.set(id, out.length);
      out.push([k, v]);
    } else {
      out[idx] = [out[idx][0], v];
    }
  }
  return out;
}

function* evalObjectTerm(node, env) {
  const steps = sortedEntries(dedupeStaticKeys(node.entries)).flatMap(([k, v]) => [(env) => evaluate(k, env), (env) => evaluate(v, env)]);
  for (const [flat, e] of evalSteps(steps, env, steps.map((_, i) => i), [])) {
    const pairs = [];
    for (let i = 0; i < flat.length; i += 2) pairs.push([flat[i], flat[i + 1]]);
    yield [objectOf(pairs), e];
  }
}

const node = (kind, p, tok, fields) => ({ kind, text: p.text(tok), ...fields });

function comprehension(p, kind, first, tok) {
  const fn = syntaxOf('comprehension', kind);
  if (fn === undefined) p.fail('comprehensions are not supported here');
  return fn(p, first, tok);
}

// The comma-separated rest of a collection whose first item is read: items up to `close`, a trailing comma
// allowed.
function readRest(p, close, first, readItem) {
  const items = [first];
  for (;;) {
    if (p.accept(close)) return items;
    p.expect(',');
    if (p.accept(close)) return items;
    items.push(readItem());
  }
}

// A collection's first item (or an object entry's value): a single operand followed by `|` opens a
// comprehension, as OPA reads it; an operand followed by an infix operator is read again as a whole term,
// infix operators included; any other operand already is the whole term.
function parseFirst(p) {
  const mark = p.mark();
  const operand = p.parseTerm(TERM_POWER);
  if (p.at('|')) return { term: operand, comprehension: true };
  const tok = p.peek();
  const infix = (tok.type === 'punct' || tok.type === 'keyword') && INFIX[tok.value] !== undefined;
  if (!infix) return { term: operand, comprehension: false };
  p.reset(mark);
  return { term: p.parseTerm(0), comprehension: false };
}

function parseArray(p, tok) {
  if (p.accept(']')) return node('ArrayTerm', p, tok, { items: [] });
  const first = parseFirst(p);
  if (first.comprehension) {
    p.accept('|');
    return comprehension(p, 'array', first.term, tok);
  }
  return node('ArrayTerm', p, tok, { items: readRest(p, ']', first.term, () => p.parseTerm(0)) });
}

function parseBrace(p, tok) {
  if (p.accept('}')) return node('ObjectTerm', p, tok, { entries: [] });
  const first = parseFirst(p);
  if (first.comprehension) {
    p.accept('|');
    return comprehension(p, 'set', first.term, tok);
  }
  if (p.accept(':')) {
    const value = parseFirst(p);
    if (value.comprehension) {
      p.accept('|');
      return comprehension(p, 'object', [first.term, value.term], tok);
    }
    const readEntry = () => {
      const k = p.parseTerm(0);
      p.expect(':');
      return [k, p.parseTerm(0)];
    };
    return node('ObjectTerm', p, tok, { entries: readRest(p, '}', [first.term, value.term], readEntry) });
  }
  return node('SetTerm', p, tok, { items: readRest(p, '}', first.term, () => p.parseTerm(0)) });
}

function parseSetCall(p, tok) {
  p.expect('(');
  p.expect(')');
  return node('SetTerm', p, tok, { items: [] });
}

defineSyntax('term', '[', parseArray);
defineSyntax('term', '{', parseBrace);
defineSyntax('term', 'set()', parseSetCall);
defineNode('ArrayTerm', evalArrayTerm);
defineNode('ObjectTerm', evalObjectTerm);
defineNode('SetTerm', evalSetTerm);
intercept('node', 'ArrayTerm', evalArrayTerm);
intercept('node', 'ObjectTerm', evalObjectTerm);
intercept('node', 'SetTerm', evalSetTerm);
