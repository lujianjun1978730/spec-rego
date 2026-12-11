// Unification for L035-type-check: unify1 checks a term against an expected type and infers variable types
// into the environment, unify2 checks two terms against each other (the checker's eq and assign). The
// semantics follow OPA v1.23.0's v1/ast/check.go (Apache-2.0, Copyright The OPA Authors); the code is this
// leaf's own. The environment `env` answers varType(name) (a type or null), setVar(name, type), termType(term)
// (the term's type, checking it), and `isolated` (an `every` body, where a call's result types nothing).

import { entriesInOrder } from '../../core/term-order.js';
import { keyOf } from '../../core/value.js';
import { A, isNilType, or, scalarType, selectConst, valuesOf } from './types.js';
import { constValue, isConstantTerm, unifies } from './types-ops.js';
import { termText } from './text.js';

function unify1Array(env, term, tpe, union) {
  if (term.items.length !== tpe.static.length && tpe.dynamic === null) return false;
  return term.items.every((item, i) => unify1(env, item, i < tpe.static.length ? tpe.static[i] : tpe.dynamic, union));
}

function unify1Object(env, term, tpe, union) {
  if (term.entries.length !== tpe.static.length && (tpe.dynamic === null || tpe.dynamic.value === null)) {
    return false;
  }
  for (const [k, v] of entriesInOrder(term.entries)) {
    if (isConstantTerm(k)) {
      const child = selectConst(tpe, constValue(k));
      if (child === null || !unify1(env, v, child, union)) return false;
    } else {
      unify1(env, v, A, union);
    }
  }
  return true;
}

function unify1Composite(env, term, tpe, union) {
  if (tpe !== null && tpe.kind === 'any') {
    if (tpe.of.length === 0) {
      const parts = term.kind === 'ObjectTerm' ? term.entries.flat() : term.items;
      for (const part of parts) unify1(env, part, A, true);
      return true;
    }
    let ok = false;
    for (const m of tpe.of) ok = unify1(env, term, m, true) || ok;
    return ok;
  }
  if (term.kind === 'ArrayTerm') return tpe !== null && tpe.kind === 'array' && unify1Array(env, term, tpe, union);
  if (term.kind === 'ObjectTerm') return tpe !== null && tpe.kind === 'object' && unify1Object(env, term, tpe, union);
  if (tpe === null || tpe.kind !== 'set') return false;
  return term.items.every((item) => unify1(env, item, valuesOf(tpe), union));
}

function unify1Var(env, term, tpe, union) {
  if (!union) {
    const exist = env.varType(term.name);
    if (exist !== null) return unifies(exist, tpe);
    if (tpe !== null) env.setVar(term.name, tpe);
    return true;
  }
  env.setVar(term.name, or(env.varType(term.name), tpe));
  return true;
}

/**
 * Whether `term` can have type `tpe`, inferring variable types into `env` as it goes. With `union`, a
 * variable's inferred type unions with the type it already has instead of being checked against it.
 */
export function unify1(env, term, tpe, union) {
  switch (term.kind) {
    case 'ArrayTerm':
    case 'ObjectTerm':
    case 'SetTerm':
      return unify1Composite(env, term, tpe, union);
    case 'Var':
      return unify1Var(env, term, tpe, union);
    case 'Scalar':
      return unifies(scalarType(term.value), tpe);
    case 'Template':
      return unifies({ kind: 'string' }, tpe);
    default: {
      const have = env.termType(term);
      if (have === null && env.isolated) return true;
      return unifies(have, tpe);
    }
  }
}

function unify2Array(env, a, b) {
  if (b.kind === 'ArrayTerm') {
    if (a.items.length !== b.items.length) return false;
    return a.items.every((item, i) => unify2(env, item, env.termType(item), b.items[i], env.termType(b.items[i])));
  }
  if (b.kind === 'Var') return unify1(env, a, A, false) && unify1(env, b, env.termType(a), false);
  return false;
}

function keyId(k) {
  if (isConstantTerm(k)) return `c:${keyOf(constValue(k))}`;
  return k.kind === 'Var' ? `v:${k.name}` : `t:${termText(k)}`;
}

function unify2Object(env, a, b) {
  if (b.kind === 'ObjectTerm') {
    if (a.entries.length !== b.entries.length) return false;
    const bByKey = new Map(b.entries.map(([k, v]) => [keyId(k), v]));
    if (bByKey.size !== b.entries.length) return false;
    return a.entries.every(([k, v]) => {
      const bv = bByKey.get(keyId(k));
      return bv !== undefined && unify2(env, v, env.termType(v), bv, env.termType(bv));
    });
  }
  if (b.kind === 'Var') return unify1(env, a, A, false) && unify1(env, b, env.termType(a), false);
  return false;
}

/**
 * Whether terms `a` and `b`, of types `typeA` and `typeB`, can be equal, inferring variable types into
 * `env`. A side whose type is unknown or holds an unknown part is unified against the other side's type; two
 * typed sides must unify; two untyped sides are matched structurally.
 */
function unify2Structural(env, a, typeA, b, typeB) {
  if (a.kind === 'ArrayTerm') return unify2Array(env, a, b);
  if (a.kind === 'ObjectTerm') return unify2Object(env, a, b);
  if (a.kind === 'Var') {
    if (b.kind === 'Var') return unify1(env, a, A, false) && unify1(env, b, env.varType(a.name), false);
    if (b.kind === 'ArrayTerm') return unify2Array(env, b, a);
    if (b.kind === 'ObjectTerm') return unify2Object(env, b, a);
    if (b.kind === 'Ref') return unify1(env, a, A, false);
  }
  if (a.kind === 'Ref' && b.kind === 'Var') return unify1(env, b, A, false);
  if (a.kind === 'Var' && typeA === null && typeB !== null) return unify1(env, a, typeB, false);
  if (b.kind === 'Var' && typeB === null && typeA !== null) return unify1(env, b, typeA, false);
  return false;
}

/**
 * Whether terms `a` and `b`, of types `typeA` and `typeB`, can be equal, inferring variable types into
 * `env`. A side whose type is unknown or holds an unknown part is unified against the other side's type; two
 * typed sides must unify; two untyped sides are matched structurally.
 */
export function unify2(env, a, typeA, b, typeB) {
  const nilA = isNilType(typeA);
  const nilB = isNilType(typeB);
  if (nilA && !nilB) return unify1(env, a, typeB, false);
  if (nilB && !nilA) return unify1(env, b, typeA, false);
  if (!nilA && !nilB) return unifies(typeA, typeB);
  return unify2Structural(env, a, typeA, b, typeB);
}

/**
 * Whether `term` can occur where a value of type `tpe` is expected (an `in` operand): a typed term must
 * unify with `tpe`, and the term is then unified against it to infer its variables.
 */
export function memberOperand(env, term, tpe) {
  if (tpe === null || isNilType(tpe)) return true;
  const have = env.termType(term);
  if (have !== null && !isNilType(have) && !unifies(have, tpe)) return false;
  return unify1(env, term, tpe, false);
}
