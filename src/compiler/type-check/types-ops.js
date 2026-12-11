// The compatibility operations of L035-type-check's type algebra: unifies (whether two types can describe
// one value), mergeTypes (how two rule types at one path join), the conversion of catalogue declaration
// types, and the constant-term helpers. The semantics follow OPA v1.23.0's v1/types/types.go and
// v1/ast/env.go (Apache-2.0, Copyright The OPA Authors); the code is this leaf's own.

import { arrayOf, objectOf, setOf } from '../../core/value.js';
import {
  A, B, N, NL, S, arraySelect, arrayType, isEmptyCollection, newAny, objectSelect, objectType, or, selectConst,
  setType, valuesOf,
} from './types.js';

const SCALARS = { null: NL, boolean: B, number: N, string: S };

function unifiesAny(any, b) {
  if (b !== null && b.kind === 'function') return false;
  return any.of.length === 0 || any.of.some((m) => unifies(m, b));
}

function unifiesArrays(a, b) {
  const statics = (x, y) => x.static.every((s, i) => unifies(s, arraySelect(y, i)));
  if (!statics(a, b) || !statics(b, a)) return false;
  return a.dynamic === null || b.dynamic === null || unifies(a.dynamic, b.dynamic);
}

function unifiesObjects(a, b) {
  const statics = (x, y) => x.static.every((p) => {
    const t = objectSelect(y, p.key);
    if (t === null) return x.dynamic !== null || y.dynamic !== null;
    return unifies(p.value, t);
  });
  if (!statics(a, b) || !statics(b, a)) return false;
  const da = a.dynamic === null ? null : a.dynamic.value;
  const db = b.dynamic === null ? null : b.dynamic.value;
  return da === null || db === null || unifies(da, db);
}

/** Whether types `a` and `b` are compatible (the checker's unifies): an `any` needs one member to fit. */
export function unifies(a, b) {
  if (a === null || b === null) return false;
  const anyA = a.kind === 'any';
  const anyB = b.kind === 'any';
  if (anyA && unifiesAny(a, b)) return true;
  if (anyB && unifiesAny(b, a)) return true;
  if (anyA || anyB) return false;
  if (a.kind !== b.kind) return false;
  switch (a.kind) {
    case 'array':
      return unifiesArrays(a, b);
    case 'object':
      return unifiesObjects(a, b);
    case 'set':
      return a.of === null || b.of === null || unifies(a.of, b.of);
    case 'function':
      return a.args.length === b.args.length && a.args.every((t, i) => unifies(t, b.args[i]));
    default:
      return true;
  }
}

function mergeObjectsNoStatic(a, b) {
  if (a.dynamic === null) return b;
  if (b.dynamic === null) return a;
  return objectType([], {
    key: or(a.dynamic.key, b.dynamic.key),
    value: mergeTypes(a.dynamic.value, b.dynamic.value),
  });
}

/**
 * The merge of two rule types at one path (OPA's mergeTypes): sets join their element types, objects without
 * static properties join their dynamic parts, everything else unions.
 */
export function mergeTypes(a, b) {
  if (a === null) return b;
  if (b === null) return a;
  if (a.kind === 'object' && b.kind === 'object' && a.static.length === 0 && b.static.length === 0) {
    return mergeObjectsNoStatic(a, b);
  }
  if (a.kind === 'object' && a.static.length === 0 && a.dynamic !== null && b.kind === 'any') {
    const member = b.of.find((m) => m.kind === 'object' && m.static.length === 0 && m.dynamic !== null);
    if (member !== undefined) {
      const merged = objectType([], {
        key: or(member.dynamic.key, a.dynamic.key),
        value: or(member.dynamic.value, a.dynamic.value),
      });
      return newAny(b.of.map((m) => (m === member ? merged : m)));
    }
  }
  if (a.kind === 'set' && b.kind === 'set') return setType(or(a.of, b.of));
  if (a.kind === 'any' && b.kind !== 'any') return mergeTypes(b, a);
  return or(a, b);
}

/** The internal type of a core catalogue type object (src/core/types.js). */
export function fromCore(t) {
  switch (t.kind) {
    case 'any':
      return t.of.length === 0 ? A : newAny(t.of.map(fromCore));
    case 'array':
      return arrayType(t.static === null ? [] : t.static.map(fromCore), t.dynamic === null ? null : fromCore(t.dynamic));
    case 'set':
      return setType(fromCore(t.of));
    case 'object': {
      const props = (t.static ?? []).map((f) => ({ key: f.key, value: fromCore(f.value) }));
      const dyn = t.dynamic === null ? null : { key: fromCore(t.dynamic.key), value: fromCore(t.dynamic.value) };
      return objectType(props, dyn);
    }
    default:
      return SCALARS[t.kind];
  }
}

/** Whether term `t` is a constant: a scalar, or a composite of constants. */
export function isConstantTerm(t) {
  switch (t.kind) {
    case 'Scalar':
      return true;
    case 'ArrayTerm':
    case 'SetTerm':
      return t.items.every(isConstantTerm);
    case 'ObjectTerm':
      return t.entries.every(([k, v]) => isConstantTerm(k) && isConstantTerm(v));
    default:
      return false;
  }
}

/** The Rego value of the constant term `t`. */
export function constValue(t) {
  switch (t.kind) {
    case 'Scalar':
      return t.value;
    case 'ArrayTerm':
      return arrayOf(t.items.map(constValue));
    case 'SetTerm':
      return setOf(t.items.map(constValue));
    case 'ObjectTerm':
      return objectOf(t.entries.map(([k, v]) => [constValue(k), constValue(v)]));
    default:
      return null;
  }
}

/** The type of selecting the ref segments `segs` (terms) from type `t` (OPA's selectRef). */
export function selectRef(t, segs) {
  let cur = t;
  for (const seg of segs) {
    if (cur === null) return null;
    if (seg.kind === 'Scalar') cur = selectConst(cur, seg.value);
    else if (seg.kind === 'Template' || seg.kind.endsWith('Compr')) return null;
    else cur = isEmptyCollection(cur) ? A : valuesOf(cur);
  }
  return cur;
}
