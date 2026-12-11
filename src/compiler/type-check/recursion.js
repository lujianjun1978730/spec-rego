// The recursion re-check L035-type-check runs when it has set a modules-stage type error aside: the modules
// stage may not have reached its recursion family, so the check runs here, in OPA's order (after undefined
// functions and safety, before types). The messages follow OPA v1.23.0's compiler (v1/ast/compile.go
// checkRecursion; Apache-2.0, Copyright The OPA Authors); the code is this leaf's own.

import { CODES, compileErrors } from '../../core/errors.js';
import { refPathText, textOf } from '../../core/text.js';
import { ruleSetsInOrder, segKey } from '../modules/safety.js';
import { orderedModuleList, pathId, ruleRefs } from './shared.js';
import { termText } from './text.js';

function binding(seg, value) {
  const segStr = typeof value === 'string' || typeof value === 'boolean' || value === null
    ? textOf(value)
    : value.text;
  if (seg.kind === 'Var') return `${seg.name} is ${segStr}`;
  return `${termText(seg)} is ${segStr} (rule values aren't known at compile time)`;
}

function edgeTo(ref, set) {
  if (ref.head.kind !== 'Var' || ref.head.name !== 'data') return null;
  const segs = [ref.head, ...ref.path];
  const path = set.path;
  const n = Math.min(segs.length - 1, path.length);
  const bindings = [];
  for (let i = 0; i < n; i++) {
    const seg = segs[i + 1];
    if (seg.kind === 'Scalar') {
      if (segKey(seg.value) !== segKey(path[i])) return null;
    } else {
      bindings.push(binding(seg, path[i]));
    }
  }
  const refStr = termText(ref);
  const target = refPathText(path);
  const note = bindings.length === 0 ? '' : ` (${refStr} refers to ${target} if ${bindings.join(' and ')})`;
  return { target: pathId(path), may: bindings.length > 0, note };
}

function setEdges(set, sets) {
  const edges = [];
  for (const rule of set.node.rules.rules) {
    for (let r = rule; r !== null; r = r.else) {
      for (const ref of ruleRefs(r)) {
        for (const target of sets) {
          const edge = edgeTo(ref, target);
          if (edge !== null) edges.push(edge);
        }
      }
    }
  }
  return edges;
}

function findCycle(start, graph) {
  const stack = [];
  const onStack = new Set();
  const done = new Set();
  const visit = (id) => {
    if (onStack.has(id)) {
      return id === start ? [...stack] : null;
    }
    if (done.has(id)) return null;
    onStack.add(id);
    stack.push(id);
    for (const edge of graph.get(id) ?? []) {
      const found = visit(edge.target);
      if (found !== null) return found;
    }
    stack.pop();
    onStack.delete(id);
    done.add(id);
    return null;
  };
  const cycle = visit(start);
  if (cycle === null) return null;
  const edges = cycle.map((id, i) => {
    const next = cycle[(i + 1) % cycle.length];
    return graph.get(id).find((e) => e.target === next);
  });
  return { cycle, edges };
}

/** Checks that no rule depends on itself. Throws the recursion errors. */
export function checkRecursionProgram(program) {
  const sets = ruleSetsInOrder(orderedModuleList(program), program.tree);
  const byId = new Map(sets.map((set) => [pathId(set.path), set]));
  const graph = new Map();
  for (const set of sets) graph.set(pathId(set.path), setEdges(set, sets));
  const errors = [];
  for (const set of sets) {
    const id = pathId(set.path);
    const found = findCycle(id, graph);
    if (found === null) continue;
    const names = [...found.cycle, id].map((p) => refPathText(byId.get(p).path));
    const may = found.edges.some((e) => e.may);
    const notes = found.edges.filter((e) => e.may).map((e) => e.note).join('');
    errors.push({
      code: CODES.compile,
      message: `rule ${refPathText(set.path)} ${may ? 'may be' : 'is'} recursive: ${names.join(' -> ')}${notes}`,
    });
  }
  if (errors.length > 0) throw compileErrors(errors);
}
