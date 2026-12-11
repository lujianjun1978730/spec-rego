// The matching half of L035-type-check's eq safety slice: which variables a term can bind (produces),
// which variables a pattern binds when matched against a produced value (producePattern), and the
// elementwise matching of an `=`/`:=` pair that records the bindings it makes.

import { entriesInOrder } from '../../core/term-order.js';
import { keyOf } from '../../core/value.js';
import { eachTerm } from './shared.js';
import { constValue, isConstantTerm } from './types-ops.js';

const COMPOSITE = new Set(['ArrayTerm', 'ObjectTerm', 'SetTerm']);

/** The variable names term `t` mentions, function names and the `data`/`input` roots aside. */
export function termVars(t, out) {
  eachTerm(t, (n, role) => {
    if (n.kind !== 'Var' || role === 'fnhead') return;
    if (role === 'head' && (n.name === 'data' || n.name === 'input')) return;
    out.push(n.name);
  });
  return out;
}

function produces(t, produced) {
  switch (t.kind) {
    case 'Scalar':
      return true;
    case 'Var':
      return produced.has(t.name);
    case 'Ref': {
      if (t.head.kind === 'Var') {
        if (t.head.name !== 'data' && t.head.name !== 'input' && !produced.has(t.head.name)) return false;
      } else if (!produces(t.head, produced)) return false;
      return t.path.every((s) => s.kind === 'Var' || produces(s, produced));
    }
    case 'Call':
      return t.args.every((a) => produces(a, produced));
    case 'ArrayTerm':
    case 'SetTerm':
      return t.items.every((i) => produces(i, produced));
    case 'ObjectTerm':
      return t.entries.every(([k, v]) => produces(k, produced) && produces(v, produced));
    default:
      return true;
  }
}

function objectMatch(a, b, produced, add) {
  const aEntries = entriesInOrder(a.entries);
  const bEntries = entriesInOrder(b.entries);
  const constKeys = (es) => es.every(([k]) => isConstantTerm(k));
  if (!constKeys(aEntries) || !constKeys(bEntries)) {
    if (produces(b, produced)) for (const v of termVars(a, [])) add(v);
    if (produces(a, produced)) for (const v of termVars(b, [])) add(v);
    return true;
  }
  if (aEntries.length !== bEntries.length) return false;
  const bByKey = new Map(bEntries.map(([k, v]) => [keyOf(constValue(k)), v]));
  if (bByKey.size !== bEntries.length) return false;
  let ok = true;
  for (const [k, v] of aEntries) {
    const bv = bByKey.get(keyOf(constValue(k)));
    if (bv === undefined) return false;
    ok = match(v, bv, produced, add) && ok;
  }
  return ok;
}

function producePattern(t, add) {
  switch (t.kind) {
    case 'Var':
      add(t.name);
      break;
    case 'ArrayTerm':
      for (const i of t.items) producePattern(i, add);
      break;
    case 'ObjectTerm':
      for (const [k, v] of t.entries) {
        producePattern(k, add);
        producePattern(v, add);
      }
      break;
    default:
      break;
  }
}

/** Matches `a` against `b`, recording bindings through `add`; false when the shapes cannot match. */
export function match(a, b, produced, add) {
  if (a.kind === 'Var') {
    if (produced.has(a.name)) producePattern(b, add);
    else if (produces(b, produced)) add(a.name);
    return true;
  }
  if (b.kind === 'Var') {
    if (produced.has(b.name)) producePattern(a, add);
    else if (produces(a, produced)) add(b.name);
    return true;
  }
  const compA = COMPOSITE.has(a.kind);
  const compB = COMPOSITE.has(b.kind);
  if (compA && compB) {
    if (a.kind !== b.kind) return false;
    if (a.kind === 'ArrayTerm') {
      if (a.items.length !== b.items.length) return false;
      let ok = true;
      a.items.forEach((item, i) => {
        ok = match(item, b.items[i], produced, add) && ok;
      });
      return ok;
    }
    if (a.kind === 'ObjectTerm') return objectMatch(a, b, produced, add);
    return true;
  }
  if (compA !== compB) {
    const other = compA ? b : a;
    if (other.kind === 'Scalar') return false;
    const comp = compA ? a : b;
    if (produces(other, produced)) producePattern(comp, add);
    return true;
  }
  return true;
}

