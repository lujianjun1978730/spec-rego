// Which refs of a rule's head give its variables values. OPA's compiler moves a head's terms into the rule's body, and
// a call inside a term, or a composite a ref runs through, to an expression of its own, whose variables need values
// before the term it stands in runs: `[k, input.xs[k]]` gives `k` one, and `[count({k}), input.xs[k]]` does not.

import { children, walk } from '../../core/ast-walk.js';

const COMPOSITES = new Set(['ArrayTerm', 'ObjectTerm', 'SetTerm']);
const ROOTS = new Set(['data', 'input']);

// The expressions the terms `nodes` come to, the inner ones first: the variables each `needs`, the `refs` that stand
// in it, and whether it waits for one before it (`inner`, their number).
function expressionsOf(nodes) {
  const found = [];
  const expression = (roots) => {
    const own = { needs: [], refs: [], inner: [] };
    const visit = (node) => {
      if (node.kind.endsWith('Compr')) return;
      if (node.kind === 'Call') own.inner.push(expression(node.args));
      else if (node.kind === 'Var') own.needs.push(node.name);
      else if (node.kind === 'Ref') visitRef(node);
      else children(node).forEach(visit);
    };
    const visitRef = (ref) => {
      own.refs.push(ref);
      if (COMPOSITES.has(ref.head.kind)) own.inner.push(expression([ref.head]));
      else if (ref.head.kind !== 'Var') visit(ref.head);
      else if (!ROOTS.has(ref.head.name)) own.needs.push(ref.head.name);
      ref.path.filter(({ kind }) => kind !== 'Var').forEach(visit);
    };
    roots.forEach(visit);
    found.push(own);
    return own;
  };
  expression(nodes);
  return found;
}

const keysOf = (ref) => ref.path.filter(({ kind }) => kind === 'Var').map(({ name }) => name);

/** The refs of the head term `term` that run before the variables they bind are needed, `rule`'s body run first. */
export function bindingRefs(term, rule) {
  const known = new Set();
  walk([...(rule.args ?? []), ...rule.body], ({ kind, name }) => kind !== 'Var' || known.add(name));
  let waiting = expressionsOf([term]);
  const run = new Set();
  const refs = [];
  const isRunnable = ({ needs, refs: own, inner }) => {
    const bound = new Set(own.flatMap(keysOf));
    return inner.every((each) => run.has(each)) && needs.every((name) => known.has(name) || bound.has(name));
  };
  for (let ready = waiting.filter(isRunnable); ready.length > 0; ready = waiting.filter(isRunnable)) {
    for (const each of ready) {
      run.add(each);
      refs.push(...each.refs);
      each.refs.flatMap(keysOf).forEach((name) => known.add(name));
    }
    waiting = waiting.filter((each) => !run.has(each));
  }
  return refs.filter((ref) => keysOf(ref).length > 0);
}
