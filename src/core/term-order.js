// The order of terms (OPA's ast.Compare over terms, values and all): a set or object term holds each of its element
// or key terms once and runs through them in this order, whatever order the source wrote them in. Kinds come first
// (the scalars in compare() order, then variables, calls, refs, arrays, objects, sets, comprehensions), then the
// terms of one kind part by part.

import { compare, compareStrings } from './value.js';

const RANK = new Map(['Scalar', 'Var', 'Call', 'Ref', 'ArrayTerm', 'ObjectTerm', 'SetTerm', 'ArrayCompr', 'ObjectCompr',
  'SetCompr', 'Template'].map((kind, i) => [kind, i]));

// The name a ref or a call begins with, its parts after it.
const PARTS = {
  Call: (t) => [t.fn, ...t.args],
  Ref: (t) => [t.head, ...t.path],
  ArrayTerm: (t) => t.items,
  SetTerm: (t) => inOrder(t.items),
  ObjectTerm: (t) => entriesInOrder(t.entries).flat(),
};

function compareParts(a, b) {
  for (let i = 0; i < a.length && i < b.length; i += 1) {
    const c = compareTerms(a[i], b[i]);
    if (c !== 0) return c;
  }
  return Math.sign(a.length - b.length);
}

/** -1, 0 or 1 as the term `a` sorts before, with or after `b`; 0 when the two are the same term. */
export function compareTerms(a, b) {
  if (a === b) return 0;
  if (a.kind !== b.kind) return Math.sign(RANK.get(a.kind) - RANK.get(b.kind));
  if (a.kind === 'Scalar') return compare(a.value, b.value);
  if (a.kind === 'Var') return compareStrings(a.name, b.name);
  const parts = PARTS[a.kind];
  return parts === undefined ? compareStrings(a.text, b.text) : compareParts(parts(a), parts(b));
}

/** `items` in term order, the first of equal terms standing. */
export function inOrder(items) {
  const sorted = [...items].sort(compareTerms);
  return sorted.filter((item, i) => i === 0 || compareTerms(sorted[i - 1], item) !== 0);
}

/** The [key, value] `entries` in the order of their key terms: of equal keys the first key with the last value. */
export function entriesInOrder(entries) {
  const out = [];
  for (const [key, value] of [...entries].sort((a, b) => compareTerms(a[0], b[0]))) {
    if (out.length > 0 && compareTerms(out.at(-1)[0], key) === 0) out[out.length - 1] = [out.at(-1)[0], value];
    else out.push([key, value]);
  }
  return out;
}
