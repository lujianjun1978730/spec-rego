// L013-unify over a compile that checks safety itself (the core this leaf lands over does, inside its modules
// stage). That check does not follow a unification of two patterns, `[1, x, 3] = [y, 2, 3]`: it calls `x` and `y`
// unsafe, where OPA binds both. The leaf spells such a unification as the pairs it comes down to (`x = 2; y = 1`),
// which is how OPA's own safety check reads one (core/respell.js); when the check refuses a program, it is asked
// again over the respelled program, and the checks its refusal cut short (call types, refs) run in its place. The
// leaf hands core the compile's checks for that, which core cannot import itself.

import * as calls from '../../compiler/modules/calls.js';
import * as refs from '../../compiler/modules/refs.js';
import * as safety from '../../compiler/modules/safety.js';
import { provideChecks, spelling } from '../../core/respell.js';
import { isNumber, keyOf } from '../../core/value.js';

const PATTERNS = new Set(['ArrayTerm', 'ObjectTerm']);
const isEq = (term) => term.kind === 'Call' && term.target?.kind === 'builtin' && term.target.name === 'eq' && term.args.length === 2;
const isSplit = (item) => item?.kind === 'Expr' && item.negated === false && isEq(item.term) && item.term.args.every((arg) => PATTERNS.has(arg.kind));
const scalarKeys = (term) => term.entries.every(([key]) => key.kind === 'Scalar');

// The pairs of terms the unification of `a` and `b` comes down to: two arrays of one length pair their items, two
// objects of the same constant keys their values, anything else is a pair itself.
function pairsOf(a, b, out) {
  if (a.kind === 'ArrayTerm' && b.kind === 'ArrayTerm' && a.items.length === b.items.length) {
    a.items.forEach((item, i) => pairsOf(item, b.items[i], out));
  } else if (a.kind === 'ObjectTerm' && b.kind === 'ObjectTerm' && a.entries.length === b.entries.length && scalarKeys(a) && scalarKeys(b)) {
    const right = new Map(b.entries.map(([key, value]) => [keyOf(key.value), value]));
    if (!a.entries.every(([key]) => right.has(keyOf(key.value)))) out.push([a, b]);
    else for (const [key, value] of a.entries) pairsOf(value, right.get(keyOf(key.value)), out);
  } else out.push([a, b]);
  return out;
}

// The names of the variables in `term`.
function namesIn(term, out = new Set()) {
  if (Array.isArray(term)) term.forEach((item) => namesIn(item, out));
  else if (term?.kind === 'Var') out.add(term.name);
  else if (term !== null && typeof term === 'object' && !isNumber(term)) Object.values(term).forEach((value) => namesIn(value, out));
  return out;
}

// The pairs in an order a check that reads once from the top can follow: a pair with a side whose variables are all
// known comes first and makes the other side's known.
function inOrder(pairs) {
  const known = new Set();
  const out = [];
  const rest = [...pairs];
  while (rest.length > 0) {
    const ready = rest.findIndex((pair) => pair.some((side) => [...namesIn(side)].every((name) => known.has(name))));
    const [pair] = rest.splice(ready === -1 ? 0 : ready, 1);
    pair.forEach((side) => namesIn(side, known));
    out.push(pair);
  }
  return out;
}

// The literal `literal`, a unification of two patterns, as one literal for each pair it comes down to.
function split(literal) {
  const [a, b] = literal.term.args;
  return inOrder(pairsOf(a, b, [])).map((pair) => ({ ...literal, term: { ...literal.term, args: pair } }));
}

// Rewrites, in place and at any depth under `value`, each body that holds a unification of two patterns.
function spell(value) {
  if (value === null || typeof value !== 'object' || isNumber(value)) return;
  for (const [field, inner] of Object.entries(value)) {
    if (Array.isArray(inner) && inner.some(isSplit)) value[field] = inner.flatMap((item) => (isSplit(item) ? split(item) : [item]));
    spell(value[field]);
  }
}

spelling(spell);
provideChecks(safety.checkUnsafe, (modules, tree, query, errors) => calls.checkCalls(modules, tree, query, errors, 'kinds'), refs.checkRefs);
