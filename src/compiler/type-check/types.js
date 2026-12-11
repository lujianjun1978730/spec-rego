// The type algebra of L035-type-check (DESIGN.md "Compile stages"): the types the checker infers and the
// operations OPA v1.23.0's type checker (v1/types/types.go, v1/ast/check.go) defines on them: Or, Compare,
// Contains, Keys, Values, Select, Nil, and the checker's unifies and mergeTypes. The semantics follow Open
// Policy Agent v1.23.0 (Apache-2.0, Copyright The OPA Authors); the code here is this leaf's own.
//
// A type is {kind} with: 'any' and `of` (the union's members, sorted and deduped; [] is every value); 'null',
// 'boolean', 'number', 'string'; 'array' and `static` (a type per leading element) and `dynamic` (a type or
// null); 'set' and `of` (a type or null: the empty set); 'object' and `static` ([{key, value}] with key a Rego
// value, sorted by compare()) and `dynamic` ({key, value} or null); 'function' and `args` and `result` (a type
// or null). The unknown type is JS null, never a type object. Types are immutable: every operation answers a
// fresh type or one of its inputs.

import { compare, isArray, isObject, isSet, keyOf, typeName } from '../../core/value.js';

export const A = Object.freeze({ kind: 'any', of: Object.freeze([]) });
export const NL = Object.freeze({ kind: 'null' });
export const B = Object.freeze({ kind: 'boolean' });
export const N = Object.freeze({ kind: 'number' });
export const S = Object.freeze({ kind: 'string' });

const SCALARS = { null: NL, boolean: B, number: N, string: S };
const ORDER = { null: 0, boolean: 1, number: 2, string: 3, array: 4, object: 5, set: 6, any: 7, function: 8 };

/** The scalar type of the Rego value `v` (a scalar), by its type name. */
export const scalarType = (v) => SCALARS[typeName(v)];

/** An array type of the leading element types `static` and the rest `dynamic` (a type or null). */
export const arrayType = (staticTypes, dynamic) => ({ kind: 'array', static: staticTypes, dynamic });

/** A set type of elements of type `of` (null for the empty set). */
export const setType = (of) => ({ kind: 'set', of });

/** An object type of the static properties `static` ([{key, value}], sorted here) and `dynamic` (or null). */
export function objectType(staticProps, dynamic) {
  const sorted = [...staticProps].sort((a, b) => compare(a.key, b.key));
  return { kind: 'object', static: sorted, dynamic };
}

/** A function type of the argument types `args` and the result type `result` (or null). */
export const functionType = (args, result) => ({ kind: 'function', args, result });

function compareStatic(a, b) {
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) {
    const c = compareTypes(a[i], b[i]);
    if (c !== 0) return c;
  }
  return Math.sign(a.length - b.length);
}

function compareObjects(a, b) {
  if ((a.dynamic === null) !== (b.dynamic === null)) return a.dynamic === null ? -1 : 1;
  if (a.dynamic !== null) {
    const ck = compareTypes(a.dynamic.key, b.dynamic.key);
    if (ck !== 0) return ck;
    const cv = compareTypes(a.dynamic.value, b.dynamic.value);
    if (cv !== 0) return cv;
  }
  const n = Math.min(a.static.length, b.static.length);
  for (let i = 0; i < n; i++) {
    const ck = compare(a.static[i].key, b.static[i].key);
    if (ck !== 0) return ck;
    const cv = compareTypes(a.static[i].value, b.static[i].value);
    if (cv !== 0) return cv;
  }
  return Math.sign(a.static.length - b.static.length);
}

/** -1, 0 or 1 as type `a` sorts before, equal to or after type `b` (OPA's types.Compare). */
export function compareTypes(a, b) {
  if (a === b) return 0;
  const x = a === null ? -1 : ORDER[a.kind];
  const y = b === null ? -1 : ORDER[b.kind];
  if (x !== y) return Math.sign(x - y);
  if (a === null) return 0;
  switch (a.kind) {
    case 'array': {
      if ((a.dynamic === null) !== (b.dynamic === null)) return a.dynamic === null ? -1 : 1;
      if (a.dynamic !== null) {
        const c = compareTypes(a.dynamic, b.dynamic);
        if (c !== 0) return c;
      }
      return compareStatic(a.static, b.static);
    }
    case 'object':
      return compareObjects(a, b);
    case 'set':
      return compareTypes(a.of, b.of);
    case 'any':
      return compareStatic(a.of, b.of);
    case 'function': {
      const c = compareStatic(a.args, b.args);
      return c !== 0 ? c : compareTypes(a.result, b.result);
    }
    default:
      return 0;
  }
}

/** Whether type `a` is a superset of type `b` (OPA's types.Contains): an `any` holding `b`, or `b` itself. */
export function contains(a, b) {
  if (a !== null && a.kind === 'any') {
    return a.of.length === 0 || a.of.some((m) => compareTypes(m, b) === 0);
  }
  return compareTypes(a, b) === 0;
}

/** The union type of `members`: flattened, sorted, deduped; a member of every value makes it every value. */
export function newAny(members) {
  const flat = [];
  for (const m of members) {
    if (m === null) continue;
    if (m.kind === 'any') {
      if (m.of.length === 0) return A;
      flat.push(...m.of);
    } else flat.push(m);
  }
  flat.sort(compareTypes);
  return { kind: 'any', of: flat.filter((m, i) => i === 0 || compareTypes(flat[i - 1], m) !== 0) };
}

function anyMerge(any, other) {
  if (contains(any, other)) return any;
  return newAny([...any.of, other]);
}

function functionUnion(f, g) {
  if (f.args.length !== g.args.length) return null;
  return functionType(f.args.map((t, i) => or(t, g.args[i])), or(f.result, g.result));
}

/** The union of types `a` and `b` (OPA's types.Or): null when exactly one is a function type. */
export function or(a, b) {
  if (a === null) return b;
  if (b === null) return a;
  const fA = a.kind === 'function';
  const fB = b.kind === 'function';
  if (fA && fB) return functionUnion(a, b);
  if (fA || fB) return null;
  if (a.kind === 'any') return anyMerge(a, b);
  if (b.kind === 'any') return anyMerge(b, a);
  return compareTypes(a, b) === 0 ? a : newAny([a, b]);
}

/** The type of the keys that can be enumerated for `t` (OPA's types.Keys), or null when it has none. */
export function keysOf(t) {
  if (t === null) return null;
  switch (t.kind) {
    case 'array':
      return N;
    case 'object': {
      let out = null;
      for (const p of t.static) out = or(out, typeOfValue(p.key));
      return t.dynamic === null ? out : or(out, t.dynamic.key);
    }
    case 'set':
      return t.of;
    case 'any': {
      if (t.of.length === 0) return A;
      let out = null;
      for (const m of t.of) out = or(keysOf(m), out);
      return out;
    }
    default:
      return null;
  }
}

/** The type of the values that can be enumerated for `t` (OPA's types.Values), or null when it has none. */
export function valuesOf(t) {
  if (t === null) return null;
  switch (t.kind) {
    case 'array': {
      let out = null;
      for (const s of t.static) out = or(out, s);
      return or(out, t.dynamic);
    }
    case 'object': {
      let out = null;
      for (const p of t.static) out = or(out, p.value);
      return t.dynamic === null ? out : or(out, t.dynamic.value);
    }
    case 'set':
      return t.of;
    case 'any': {
      if (t.of.length === 0) return A;
      let out = null;
      for (const m of t.of) out = or(valuesOf(m), out);
      return out;
    }
    default:
      return null;
  }
}

const INT_TEXT = /^-?(0|[1-9][0-9]*)$/;

/** The element type of array type `t` at index `i`: the static type there, else the dynamic type, else null. */
export function arraySelect(t, i) {
  if (i < 0) return null;
  if (i < t.static.length) return t.static[i];
  return t.dynamic;
}

/** The type of selecting the constant `value` from object type `t`, or null. */
export function objectSelect(t, value) {
  const k = keyOf(value);
  for (const p of t.static) if (keyOf(p.key) === k) return p.value;
  if (t.dynamic !== null && contains(t.dynamic.key, typeOfValue(value))) return t.dynamic.value;
  return null;
}

/**
 * The type of selecting the constant `value` from type `t` (OPA's types.Select over a JSON-converted key), or
 * null when the selection cannot be typed. An array index must be a number whose text is an integer in int64
 * range (`1.0` and `1e0` select nothing); a set selection answers the key's own type when the set may hold it.
 */
export function selectConst(t, value) {
  if (t === null) return null;
  switch (t.kind) {
    case 'array': {
      if (typeName(value) !== 'number' || !INT_TEXT.test(value.text)) return null;
      const n = BigInt(value.text);
      if (n > 9223372036854775807n || n < -9223372036854775808n) return null;
      return arraySelect(t, Number(n));
    }
    case 'object':
      return objectSelect(t, value);
    case 'set': {
      const kt = typeOfValue(value);
      if (compareTypes(t.of, kt) === 0) return t.of;
      return t.of !== null && t.of.kind === 'any' && contains(t.of, kt) ? kt : null;
    }
    case 'any': {
      if (t.of.length === 0) return A;
      let out = null;
      for (const m of t.of) out = or(selectConst(m, value), out);
      return out;
    }
    default:
      return null;
  }
}

/** Whether type `t` is or contains the unknown type (OPA's types.Nil). */
export function isNilType(t) {
  if (t === null) return true;
  switch (t.kind) {
    case 'function':
      return t.args.some(isNilType) || isNilType(t.result);
    case 'array':
      return t.static.some(isNilType) || (t.dynamic !== null && isNilType(t.dynamic));
    case 'object':
      return t.static.some((p) => isNilType(p.value))
        || (t.dynamic !== null && (isNilType(t.dynamic.key) || isNilType(t.dynamic.value)));
    case 'set':
      return isNilType(t.of);
    default:
      return false;
  }
}

/** Whether type `t` is a collection that can hold nothing: no static or dynamic part at all. */
export function isEmptyCollection(t) {
  if (t === null) return false;
  if (t.kind === 'object') return t.static.length === 0 && t.dynamic === null;
  if (t.kind === 'array') return t.static.length === 0 && t.dynamic === null;
  if (t.kind === 'set') return t.of === null;
  return false;
}

/** The type of the Rego value `v` (OPA's types.TypeOf over its JSON form); a set anywhere makes it null. */
export function typeOfValue(v) {
  if (isSet(v)) return null;
  if (isArray(v)) return arrayType(v.map(typeOfValue), null);
  if (isObject(v)) {
    const props = v.entries().map(([k, val]) => ({ key: k, value: typeOfValue(val) }));
    return props.some((p) => p.value === null) ? null : objectType(props, null);
  }
  return scalarType(v);
}

