// L013-unify: how a bound variable's value was made, for OPA's mismatch judgement. A value bound straight from
// a `set()` term (`s := set()`, `[s] = [set()]`) unifies as a term (`s = set()` errors); a value read from the
// base data or input (`x = data.a`) mismatches as a plain failure (`x = [1]` is undefined, not the match
// error); a value bound any other way — from a rule ref, a call, another variable — mismatches with the match
// error. Origins ride on the envs this leaf binds.

import { keyOf } from '../../core/value.js';

const origins = new WeakMap();
export const originsOf = (env) => origins.get(env) ?? new Map();

export function bindOrigin(env, name, value, origin) {
  const bound = env.bind(name, value);
  const map = new Map(originsOf(env));
  map.set(name, origin);
  origins.set(bound, map);
  return bound;
}

export function originOf(env, name) {
  return originsOf(env).get(name) ?? 'value';
}

// Whether a ref reads a rule's document (a virtual ref) rather than the base data or input: OPA's unify of a
// virtual ref errors when every branch mismatches, where a base ref's mismatch is a plain failure.
export function isVirtualRef(term, env) {
  if (term.head.kind !== 'Var' || term.head.name !== 'data') return false;
  const scalars = [];
  for (const seg of term.path) {
    if (seg.kind !== 'Scalar') break;
    scalars.push(seg.value);
  }
  const program = env.ctx.program;
  for (const mod of program.modules) {
    const pkg = mod.package.path.map((s) => s.value);
    for (const rule of mod.rules) {
      const rulePath = [...pkg, rule.ref.head.name, ...rule.ref.path.filter((s) => s.kind === 'Scalar').map((s) => s.value)];
      const prefixOf = (a, b) => a.length <= b.length && a.every((v, i) => keyOf(v) === keyOf(b[i]));
      if (prefixOf(scalars, rulePath) || prefixOf(rulePath, scalars)) return true;
    }
  }
  return false;
}

function patternNames(term, out = []) {
  if (!term || typeof term !== 'object') return out;
  if (term.kind === 'Var') out.push(term.name);
  else if (term.kind === 'ArrayTerm' || term.kind === 'SetTerm') for (const item of term.items) patternNames(item, out);
  else if (term.kind === 'ObjectTerm') for (const [, v] of term.entries) patternNames(v, out);
  return out;
}

// The origin of each variable an `assign` binds: a variable bound straight from a `set()` term, at its place
// in the right-hand term, keeps the term origin; bound from a base ref it keeps the base origin; any other
// binding is a value binding.
export function assignOriginMap(lhs, rhs, env, map = new Map()) {
  if (lhs.kind === 'Var') {
    const origin = rhs?.kind === 'SetTerm' ? 'term' : rhs?.kind === 'Ref' && !isVirtualRef(rhs, env) ? 'base' : 'value';
    map.set(lhs.name, origin);
    return map;
  }
  if (lhs.kind === 'ArrayTerm' && rhs?.kind === 'ArrayTerm' && lhs.items.length === rhs.items.length) {
    lhs.items.forEach((item, i) => assignOriginMap(item, rhs.items[i], env, map));
    return map;
  }
  if (lhs.kind === 'ObjectTerm' && rhs?.kind === 'ObjectTerm') {
    for (const [k, v] of lhs.entries) {
      const match = k.kind === 'Scalar' ? rhs.entries.find(([rk]) => rk.kind === 'Scalar' && keyOf(rk.value) === keyOf(k.value)) : undefined;
      assignOriginMap(v, match?.[1], env, map);
    }
    return map;
  }
  for (const name of patternNames(lhs)) map.set(name, 'value');
  return map;
}


/** Record the origins an `assign` bound on `env` (unify.js). */
export function recordOrigins(env, bound) {
  const map = new Map(originsOf(env));
  for (const [name, origin] of bound) map.set(name, origin);
  origins.set(env, map);
}
