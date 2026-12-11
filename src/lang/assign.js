// L012-assign: `:=` in bodies and queries (DESIGN.md "Compile stages" and "Where OPA v1.23.0 decides"). The special
// `assign` gives the left side each value of the right: a variable is bound, and a composite left side is matched as
// a pattern. The `locals` stage holds OPA's compile errors of declared locals (`cannot assign to …`, a root document
// shadowed in a module, a local that hides the function a literal calls, an unused `some` or `every` variable, …).
//
// The core this leaf lands over keeps a local by its source name and answers `:=` itself, so here the stage checks
// a copy of the program and changes only this in the program itself: a query that declares `input` or `data`
// (`input := 1; input`) has the declared name read as the variable it is from there on. The leaf's `:=` stands in
// front of the core's (core/eval.js intercept), and its checks are asked first when the core's own compile checks,
// which OPA runs in later stages, refuse a program (core/compile.js onStageError).

import { onStageError } from '../core/compile.js';
import { evaluate, intercept, match } from '../core/eval.js';
import { defineSpecial, defineStage } from '../core/registry.js';
import { copyOf } from '../core/respell.js';
import { ROOT_DOCUMENTS } from '../core/syntax.js';
import { rewriteLocals } from './assign/locals.js';
import { walk } from '../core/ast-walk.js';

function* assign(call, env) {
  const [target, value] = call.args;
  if (call.args.length !== 2) return;
  for (const [v, e] of evaluate(value, env)) yield* match(target, v, e);
}

defineSpecial('assign', assign);

const isAssign = (term) => term.kind === 'Call' && term.target?.kind === 'builtin' && term.target.name === 'assign';

intercept('literal', 'Expr', (literal, env, next) => (isAssign(literal.term) ? assign(literal.term, env) : next()));

intercept('node', 'Call', (call, env, next) => {
  if (!isAssign(call)) return next();
  return (function* assigned() {
    for (const e of assign(call, env)) yield [true, e];
  })();
});

const check = (program) => rewriteLocals({ modules: copyOf(program.modules), query: copyOf(program.query) });

const isRoot = (term) => term.kind === 'Ref' && term.path.length === 0 && term.head.kind === 'Var' && ROOT_DOCUMENTS.includes(term.head.name);
const asVariable = (term) => ({ kind: 'Var', name: term.head.name, text: term.text });

// The `:=` target `term` with every root document it names (`input`, or `[input, x]`) read as a variable, each
// name added to `declared`.
function rootsDeclared(term, declared) {
  if (isRoot(term)) {
    declared.add(term.head.name);
    return asVariable(term);
  }
  if (term.kind === 'ArrayTerm') return { ...term, items: term.items.map((item) => rootsDeclared(item, declared)) };
  if (term.kind === 'ObjectTerm') return { ...term, entries: term.entries.map(([key, value]) => [key, rootsDeclared(value, declared)]) };
  return term;
}

// `node` with each bare mention of a declared root document under it read as the variable.
function rootsRead(node, declared) {
  walk([node], (inner) => {
    for (const [field, value] of Object.entries(inner)) {
      const read = (item) => (item?.kind === 'Ref' && isRoot(item) && declared.has(item.head.name) ? asVariable(item) : item);
      inner[field] = Array.isArray(value) ? value.map((item) => (Array.isArray(item) ? item.map(read) : read(item))) : read(value);
    }
  });
}

// A query that declares `input` or `data` (`input := 1; input`): the declaration's target and every later mention
// of the bare name become Var nodes, so the name is bound, read and shown as the variable it is.
function declareRoots(body) {
  const declared = new Set();
  for (const literal of body) {
    if (declared.size > 0) rootsRead(literal, declared);
    if (literal.kind === 'Expr' && isAssign(literal.term)) literal.term.args[0] = rootsDeclared(literal.term.args[0], declared);
  }
}

defineStage('locals', (program) => {
  check(program);
  declareRoots(program.query);
});

// OPA rewrites the locals before it looks for conflicting rules, undefined functions, unsafe variables, recursion or
// types: a program this leaf's checks refuse is refused by them, whatever a later check of the core says of it.
const LATER = new Set(['rego_unsafe_var_error', 'rego_type_error', 'rego_recursion_error']);

onStageError((name, error, program) => {
  if (name === 'modules' && LATER.has(error?.code) && program.tree !== null) check(program);
});

export { rewriteLocals };
