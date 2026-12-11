// L013-unify: one step of a unification pair (unify.js): a value against a value, a value against a term, a
// term against a term, and a variable against a composite term. A mismatch of kinds is OPA's `match error`
// type error, except under a base-data value or in `match` (destructuring), where it is a plain failure; two
// empty sets are that error when their pair is judged as terms, and compare equal from a known value.

import { CODES, regoError } from '../../core/errors.js';
import { evaluate } from '../../core/eval.js';
import { equal, isArray, isObject, isSet, keyOf, typeName } from '../../core/value.js';
import { bindOrigin, isVirtualRef } from './origins.js';

let freshCount = 0;
const fresh = () => ({ kind: 'Var', name: `$u${++freshCount}` });
export const valueSide = (value, origin = 'value') => ({ value, origin });
export const termSide = (term) => ({ term });

// A pair of sides to unify. `mode` is how OPA judges it: 'term' (two terms), 'value' (a known value against a
// term or value) or 'strict' (a top-of-`eq` ref's value); `top` marks the `eq`'s own pair.
export const pairOf = (a, b, mode, extra = {}) => ({ a, b, mode, top: false, ...extra });

export const matchError = () => regoError(CODES.type, 'match error');
export const isMatchError = (error) => error?.code === CODES.type && error?.message === 'match error';

// A mismatch of kinds: OPA's match error, unless this is `match` (destructuring), where it is no match.
export function mismatch(ctx) {
  if (!ctx.match) throw matchError();
}

function valueType(value) {
  return typeName(value);
}

function termType(term) {
  switch (term.kind) {
    case 'ArrayTerm': return 'array';
    case 'ObjectTerm': return 'object';
    case 'SetTerm': return 'set';
    case 'Scalar': return typeName(term.value);
    case 'Var': return 'var';
    case 'Ref': return 'ref';
    default: return 'call';
  }
}


// The branches of unifying a ref's values with the other side: each branch its outcomes, a branch whose
// unification mismatches marked. The group is judged in solve().
function refBranches(term, env, ctx, unifyValue) {
  const branches = [];
  for (const [v, e] of evaluate(term, env)) {
    try {
      const outcomes = [...unifyValue(v, e)];
      if (outcomes.length === 0) branches.push({ plainFail: true });
      for (const outcome of outcomes) branches.push(outcome);
    } catch (error) {
      if (!isMatchError(error)) throw error;
      branches.push({ matchErr: true });
    }
  }
  return { env, pairs: [], refBranches: branches, virtual: isVirtualRef(term, env) };
}

// The entries of an object term with their keys evaluated, of two entries with one key the last value term
// standing (the first key's spelling kept, as objectOf keeps it). A key that yields nothing ends the branch.
function* assignKeys(entries, env, index, acc) {
  if (index === entries.length) {
    yield { env, entries: acc };
    return;
  }
  const [keyTerm, valTerm] = entries[index];
  for (const [k, e] of evaluate(keyTerm, env)) {
    const id = keyOf(k);
    const at = acc.findIndex(([key]) => keyOf(key) === id);
    const next = at < 0 ? [...acc, [k, valTerm]] : acc.map((entry, i) => (i === at ? [entry[0], valTerm] : entry));
    yield* assignKeys(entries, e, index + 1, next);
  }
}

const buildPair = (name, kind, parts) => ({ build: { name, kind, parts } });

// A variable against a composite term: bind it to the composite of fresh variables unified with the elements.
function* varVsComposite(name, term, env) {
  if (term.kind === 'ArrayTerm' || term.kind === 'SetTerm') {
    const vars = term.items.map(() => fresh());
    const pairs = term.items.map((item, i) => pairOf(termSide(vars[i]), termSide(item), 'term'));
    pairs.push(buildPair(name, term.kind, vars.map((v) => v.name)));
    yield { env, pairs };
    return;
  }
  for (const { env: e, entries } of assignKeys(term.entries, env, 0, [])) {
    const vars = entries.map(() => fresh());
    const pairs = entries.map(([, valTerm], i) => pairOf(termSide(vars[i]), termSide(valTerm), 'term'));
    pairs.push(buildPair(name, 'ObjectTerm', entries.map(([k], i) => [k, vars[i].name])));
    yield { env: e, pairs };
  }
}

export function* varVsTerm(name, term, env) {
  if (term.kind === 'ArrayTerm' || term.kind === 'ObjectTerm' || term.kind === 'SetTerm') {
    yield* varVsComposite(name, term, env);
    return;
  }
  const origin = term.kind === 'Ref' ? (isVirtualRef(term, env) ? 'value' : 'base') : 'value';
  for (const [v, e] of evaluate(term, env)) yield { env: bindOrigin(e, name, v, origin), pairs: [] };
}

// Two sets unified: sizes apart is no match; two empty sets are the match error unless the pair is judged
// against a known value, where they compare equal.
function* setVsSet(a, b, mode, env, ctx) {
  if (a.size !== b.size) return;
  if (a.size === 0 && mode !== 'value') mismatch(ctx);
  if (equal(a, b)) yield { env, pairs: [] };
}

export function* valueVsValue(a, b, mode, env, ctx, originA = 'value', originB = 'value') {
  const childMode = mode === 'strict' ? 'strict' : 'value';
  const type = valueType(a);
  const base = originA === 'base' || originB === 'base';
  if (type !== valueType(b)) {
    if (!base) mismatch(ctx);
    return;
  }
  if (type === 'array') {
    if (a.length !== b.length) {
      if (!base) mismatch(ctx);
      return;
    }
    yield { env, pairs: a.map((v, i) => pairOf(valueSide(v, originA), valueSide(b[i], originB), childMode)) };
    return;
  }
  if (type === 'object') {
    if (a.size !== b.size || ![...a.keys()].every((k) => b.has(k))) {
      if (!base) mismatch(ctx);
      return;
    }
    yield { env, pairs: [...a.keys()].map((k) => pairOf(valueSide(a.get(k), originA), valueSide(b.get(k), originB), childMode)) };
    return;
  }
  if (type === 'set') {
    yield* setVsSet(a, b, base ? 'value' : mode, env, ctx);
    return;
  }
  if (equal(a, b)) yield { env, pairs: [] };
}

function* valueVsSetTerm(value, term, mode, env, ctx, origin) {
  if (!isSet(value)) {
    if (origin !== 'base') mismatch(ctx);
    return;
  }
  const setMode = mode === 'strict' ? 'strict' : origin === 'term' ? 'term' : 'value';
  for (const [v, e] of evaluate(term, env)) yield* setVsSet(value, v, setMode, e, ctx);
}

function* valueVsObjectTerm(value, term, childMode, env, ctx, origin) {
  if (!isObject(value)) {
    if (origin !== 'base') mismatch(ctx);
    return;
  }
  for (const { env: e, entries } of assignKeys(term.entries, env, 0, [])) {
    if (entries.length !== value.size || !entries.every(([k]) => value.has(k))) {
      if (origin !== 'base') mismatch(ctx);
      continue;
    }
    yield { env: e, pairs: entries.map(([k, valTerm]) => pairOf(valueSide(value.get(k), origin), termSide(valTerm), childMode)) };
  }
}

export function* valueVsTerm(value, term, mode, env, ctx, origin = 'value') {
  const childMode = mode === 'strict' ? 'strict' : 'value';
  if (term.kind === 'SetTerm') {
    yield* valueVsSetTerm(value, term, mode, env, ctx, origin);
    return;
  }
  if (term.kind === 'ArrayTerm') {
    if (!isArray(value) || value.length !== term.items.length) {
      if (origin !== 'base') mismatch(ctx);
      return;
    }
    yield { env, pairs: term.items.map((item, i) => pairOf(valueSide(value[i], origin), termSide(item), childMode)) };
    return;
  }
  if (term.kind === 'ObjectTerm') {
    yield* valueVsObjectTerm(value, term, childMode, env, ctx, origin);
    return;
  }
  if (term.kind === 'Ref') {
    const refOrigin = isVirtualRef(term, env) ? 'value' : 'base';
    yield refBranches(term, env, ctx, (v, e) => valueVsValue(value, v, childMode, e, ctx, origin, refOrigin));
    return;
  }
  for (const [v, e] of evaluate(term, env)) yield* valueVsValue(value, v, childMode, e, ctx, origin, 'value');
}

function* objectVsObject(a, b, env, ctx) {
  for (const left of assignKeys(a.entries, env, 0, [])) {
    for (const right of assignKeys(b.entries, left.env, 0, [])) {
      const byKey = new Map(right.entries.map(([k, valTerm]) => [keyOf(k), valTerm]));
      if (left.entries.length !== right.entries.length || !left.entries.every(([k]) => byKey.has(keyOf(k)))) {
        mismatch(ctx);
        continue;
      }
      yield { env: right.env, pairs: left.entries.map(([k, valTerm]) => pairOf(termSide(valTerm), termSide(byKey.get(keyOf(k))), 'term')) };
    }
  }
}

export function* termVsTerm(a, b, pair, env, ctx) {
  const typeA = termType(a);
  const typeB = termType(b);
  if (typeA === 'array' && typeB === 'array') {
    if (a.items.length !== b.items.length) {
      mismatch(ctx);
      return;
    }
    yield { env, pairs: a.items.map((item, i) => pairOf(termSide(item), termSide(b.items[i]), 'term')) };
    return;
  }
  if (typeA === 'object' && typeB === 'object') {
    yield* objectVsObject(a, b, env, ctx);
    return;
  }
  if (typeA === 'set' && typeB === 'set') {
    for (const [va, ea] of evaluate(a, env)) {
      for (const [vb, eb] of evaluate(b, ea)) yield* setVsSet(va, vb, 'term', eb, ctx);
    }
    return;
  }
  const evaluable = (type) => type === 'ref' || type === 'call';
  if (!evaluable(typeA) && !evaluable(typeB)) {
    mismatch(ctx);
    return;
  }
  const side = evaluable(typeA) ? a : b;
  const other = side === a ? b : a;
  const mode = pair.top && side.kind === 'Ref' ? 'strict' : 'value';
  if (side.kind === 'Ref') {
    const refOrigin = isVirtualRef(side, env) ? 'value' : 'base';
    yield refBranches(side, env, ctx, (v, e) => valueVsTerm(v, other, mode, e, ctx, refOrigin));
    return;
  }
  for (const [v, e] of evaluate(side, env)) yield* valueVsTerm(v, other, mode, e, ctx);
}

