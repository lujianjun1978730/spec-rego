// L013-unify: the term-level judgements of OPA's safety rule (safety.js): which variables a term needs safe,
// and which an `eq` makes safe pair by pair. A comprehension's body is judged by the body judgements passed
// in as `body` ({accepts, safeSet}), so this module needs no body of its own.

import { catalogueEntry } from '../../core/catalogue.js';

export const ROOT_NAMES = new Set(['data', 'input']);

// The variables a pattern binds: a variable, an array's or set's elements, an object's values (never its keys).
export function patternVars(term, out = []) {
  if (!term || typeof term !== 'object') return out;
  if (term.kind === 'Var') out.push(term.name);
  else if (term.kind === 'Ref' && term.head.kind === 'Var' && term.path.length === 0) out.push(term.head.name);
  else if (term.kind === 'ArrayTerm' || term.kind === 'SetTerm') for (const item of term.items) patternVars(item, out);
  else if (term.kind === 'ObjectTerm') for (const [, v] of term.entries) patternVars(v, out);
  return out;
}

function headSafe(ref, safe, body) {
  if (ref.head.kind === 'Var') return ROOT_NAMES.has(ref.head.name) || safe.has(ref.head.name);
  return termSafe(ref.head, safe, body);
}

// Whether every variable `term` needs is safe (a ref's path variables bind, so they need no safety of their own).
export function termSafe(term, safe, body) {
  if (!term || typeof term !== 'object') return true;
  switch (term.kind) {
    case 'Scalar': return true;
    case 'Var': return ROOT_NAMES.has(term.name) || safe.has(term.name);
    case 'Ref': return headSafe(term, safe, body) && term.path.every((seg) => seg.kind === 'Var' || termSafe(seg, safe, body));
    case 'Call': return callSafe(term, safe, body);
    case 'ArrayTerm': case 'SetTerm': return term.items.every((item) => termSafe(item, safe, body));
    case 'ObjectTerm': return term.entries.every(([k, v]) => termSafe(k, safe, body) && termSafe(v, safe, body));
    case 'ArrayCompr': case 'SetCompr': return body.accepts(term.body, safe) && termSafe(term.term, body.safeSet(term.body, safe), body);
    case 'ObjectCompr': {
      const inner = body.safeSet(term.body, safe);
      return body.accepts(term.body, safe) && termSafe(term.key, inner, body) && termSafe(term.value, inner, body);
    }
    case 'Template': return term.parts.every((part) => typeof part === 'string' || termSafe(part, safe, body));
    default: return true;
  }
}

export function callArity(term) {
  if (term.target?.kind === 'builtin') return catalogueEntry(term.target.name)?.arity;
  return undefined;
}

// A call is safe when its input arguments are safe; an output argument's pattern variables need no safety.
export function callSafe(term, safe, body) {
  const arity = callArity(term);
  const inputs = arity !== undefined && term.args.length === arity + 1 ? term.args.slice(0, arity) : term.args;
  if (!inputs.every((arg) => termSafe(arg, safe, body))) return false;
  if (inputs.length === term.args.length) return true;
  return patternSafe(term.args[arity], safe, body);
}

// A pattern term is safe when everything but its bound variables is safe (object keys, ref heads and paths).
function patternSafe(term, safe, body) {
  if (!term || typeof term !== 'object') return true;
  switch (term.kind) {
    case 'Var': case 'Scalar': return true;
    case 'ArrayTerm': case 'SetTerm': return term.items.every((item) => patternSafe(item, safe, body));
    case 'ObjectTerm': return term.entries.every(([k, v]) => termSafe(k, safe, body) && patternSafe(v, safe, body));
    case 'Ref': return term.path.length === 0 && term.head.kind === 'Var' ? true : termSafe(term, safe, body);
    default: return termSafe(term, safe, body);
  }
}

export function keysSafe(term, safe, body) {
  return term.kind !== 'ObjectTerm' || term.entries.every(([k]) => termSafe(k, safe, body));
}

// Two key terms OPA pairs in an object unification: ground keys of one value.
function keyValue(term) {
  if (term.kind === 'Scalar') return term.value;
  if (term.kind === 'ArrayTerm') {
    const vals = term.items.map(keyValue);
    return vals.includes(undefined) ? undefined : vals;
  }
  return undefined;
}

// The variables one unification pair makes safe, pair by pair as OPA judges them.
function pairSafe(a, b, safe, produced, body) {
  const known = new Set([...safe, ...produced]);
  if (a.kind === 'Var') {
    if (termSafe(b, known, body)) produced.add(a.name);
    else if (b.kind === 'ArrayTerm' || b.kind === 'ObjectTerm') compositeSafe(b, known, produced, body);
    return;
  }
  if (b.kind === 'Var') {
    pairSafe(b, a, safe, produced, body);
    return;
  }
  if (a.kind === 'ArrayTerm' && b.kind === 'ArrayTerm' && a.items.length === b.items.length) {
    a.items.forEach((item, i) => pairSafe(item, b.items[i], safe, produced, body));
    return;
  }
  if (a.kind === 'ObjectTerm' && b.kind === 'ObjectTerm') {
    objectPairSafe(a, b, safe, produced, body);
    return;
  }
  if (a.kind === 'ArrayTerm' || a.kind === 'ObjectTerm') {
    if (termSafe(b, known, body) && keysSafe(a, known, body)) for (const v of patternVars(a)) produced.add(v);
    return;
  }
  if (b.kind === 'ArrayTerm' || b.kind === 'ObjectTerm') {
    pairSafe(b, a, safe, produced, body);
    return;
  }
  refPairSafe(a, safe, produced, body);
  refPairSafe(b, safe, produced, body);
}

// A variable against a composite: the composite's pattern variables are safe when the variable is.
function compositeSafe(term, safe, produced, body) {
  if (!keysSafe(term, safe, body)) return;
  for (const v of patternVars(term)) produced.add(v);
}

function objectPairSafe(a, b, safe, produced, body) {
  const known = new Set([...safe, ...produced]);
  const bByKey = new Map();
  for (const [k, v] of b.entries) {
    const kv = keyValue(k);
    if (kv !== undefined) bByKey.set(JSON.stringify(kv), v);
  }
  for (const [k, v] of a.entries) {
    const kv = keyValue(k);
    const other = kv === undefined ? undefined : bByKey.get(JSON.stringify(kv));
    if (other !== undefined && termSafe(k, known, body)) pairSafe(v, other, safe, produced, body);
  }
}

// A ref with a safe head binds its path variables.
function refPairSafe(term, safe, produced, body) {
  if (term.kind !== 'Ref' || !headSafe(term, safe, body)) return;
  for (const seg of term.path) if (seg.kind === 'Var') produced.add(seg.name);
}

// The variables an `eq` makes safe: its pairs judged to a fixpoint.
export function eqProduced(a, b, safe, body) {
  const produced = new Set();
  let grew = true;
  while (grew) {
    grew = false;
    const before = produced.size;
    pairSafe(a, b, safe, produced, body);
    if (produced.size > before) grew = true;
  }
  return produced;
}

// The variables a term binds by iteration or as a call's output, when the term is safe.
export function termProduced(term, safe, body) {
  const produced = new Set();
  if (term.kind === 'Ref') {
    refPairSafe(term, safe, produced, body);
    return produced;
  }
  if (term.kind === 'Call') {
    const arity = callArity(term);
    if (arity !== undefined && term.args.length === arity + 1 && callSafe(term, safe, body)) {
      for (const v of patternVars(term.args[arity])) produced.add(v);
    }
    return produced;
  }
  if (term.kind === 'ArrayTerm' || term.kind === 'SetTerm') {
    for (const item of term.items) for (const v of termProduced(item, safe, body)) produced.add(v);
  }
  if (term.kind === 'ObjectTerm') {
    for (const [k, v] of term.entries) {
      for (const name of termProduced(k, safe, body)) produced.add(name);
      for (const name of termProduced(v, safe, body)) produced.add(name);
    }
  }
  return produced;
}

export function callProduced(term, safe, body) {
  const name = term.target?.kind === 'builtin' ? term.target.name : null;
  if (name === 'eq') return eqProduced(term.args[0], term.args[1], safe, body);
  if (name === 'assign') {
    const produced = new Set();
    if (termSafe(term.args[1], safe, body) && keysSafe(term.args[0], safe, body)) {
      for (const v of patternVars(term.args[0])) produced.add(v);
    }
    return produced;
  }
  return termProduced(term, safe, body);
}

export function literalProduced(lit, safe, body) {
  if (lit.negated) return new Set();
  switch (lit.kind) {
    case 'Some': return new Set(lit.vars.map((v) => v.name));
    case 'SomeIn': {
      const produced = new Set();
      if (termSafe(lit.domain, safe, body)) {
        if (lit.key) for (const v of patternVars(lit.key)) produced.add(v);
        for (const v of patternVars(lit.value)) produced.add(v);
      }
      return produced;
    }
    case 'And': {
      const produced = body.safeSet(lit.left, safe);
      for (const v of body.safeSet(lit.right, produced)) produced.add(v);
      return produced;
    }
    case 'Or': return body.safeSet(lit.left, safe);
    case 'Expr': return lit.term.kind === 'Call' ? callProduced(lit.term, safe, body) : termProduced(lit.term, safe, body);
    default: return new Set();
  }
}

