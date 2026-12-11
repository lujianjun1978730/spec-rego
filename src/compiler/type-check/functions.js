// The functions stage of L035-type-check: every call names a builtin, a function rule, or a variable a
// `:=` declares (the locals stage owns that error), and takes the number of arguments its declaration
// allows. The messages follow OPA v1.23.0's compiler (v1/ast/compile.go checkUndefinedFunctions and
// checkFunctionArity; Apache-2.0, Copyright The OPA Authors); the code is this leaf's own.

import { catalogueEntry } from '../../core/catalogue.js';
import { CODES, compileErrors } from '../../core/errors.js';
import { refPathText } from '../../core/text.js';
import { patternVars, ruleSetsInOrder } from '../modules/safety.js';
import { treeNodeAt } from '../modules.js';
import { eachTerm, orderedModuleList } from './shared.js';
import { refText } from './text.js';

const err = (message) => ({ code: CODES.type, message });

function setRules(set) {
  const rs = set.node.rules;
  return rs.default === null ? rs.rules : [...rs.rules, rs.default];
}

function fnTable(program) {
  const table = new Map();
  for (const set of ruleSetsInOrder(orderedModuleList(program), program.tree)) {
    const fn = setRules(set).find((r) => r.kind === 'function');
    table.set(refPathText(set.path), fn === undefined ? 0 : (fn.args ?? []).length);
  }
  return table;
}

function arityConflicts(program, errors) {
  for (const set of ruleSetsInOrder(orderedModuleList(program), program.tree)) {
    const arities = new Set(setRules(set)
      .filter((r) => r.kind === 'function')
      .map((r) => (r.args ?? []).length));
    if (arities.size > 1) {
      errors.push(err(`conflicting rules ${refPathText(set.path)} found`));
      return true;
    }
  }
  return false;
}

function declaredIn(body, out) {
  for (const lit of body) {
    if (lit.kind === 'Expr' && !lit.negated && lit.term.kind === 'Call'
      && lit.term.target?.kind === 'builtin' && lit.term.target.name === 'assign') {
      patternVars(lit.term.args[0], out);
    } else if (lit.kind === 'And' || lit.kind === 'Or') {
      declaredIn(lit.left, out);
      declaredIn(lit.right, out);
    }
  }
  return out;
}

function arityError(name, arity, got, inRule, errors) {
  if (inRule || arity === 0) {
    const word = got === 1 ? 'argument' : 'arguments';
    errors.push(err(`function ${name} has arity ${arity}, got ${got} ${word}`));
  } else {
    errors.push(err(`${name}: arity mismatch`));
  }
}

function checkNullTarget(program, call, declared, errors) {
  if (call.fn.path.length === 0 && declared.has(call.fn.head.name)) return;
  if (call.fn.head.kind === 'Var' && call.fn.head.name === 'data'
    && call.fn.path.every((s) => s.kind === 'Scalar')) {
    const path = call.fn.path.map((s) => s.value);
    const node = treeNodeAt(program.tree, path);
    if (node !== undefined && node.rules !== null) {
      arityError(refPathText(path), 0, call.args.length, true, errors);
      return;
    }
  }
  errors.push(err(`undefined function ${refText(call.fn)}`));
}

function checkFunctionTarget(program, table, call, statement, inRule, errors) {
  const path = call.target.path;
  const name = refPathText(path);
  const arity = table.get(name);
  if (arity === undefined) {
    const node = treeNodeAt(program.tree, path);
    if (node === undefined || node.rules === null) errors.push(err(`undefined function ${name}`));
    return;
  }
  const ok = call.args.length === arity || (statement && call.args.length === arity + 1);
  if (!ok) arityError(name, arity, call.args.length, inRule, errors);
}

function checkCall(program, table, call, statement, inRule, declared, errors) {
  const { target } = call;
  if (target === null) {
    checkNullTarget(program, call, declared, errors);
    return;
  }
  if (target.kind === 'builtin') {
    const entry = catalogueEntry(target.name);
    const ok = call.args.length === entry.arity || (statement && call.args.length === entry.arity + 1);
    if (!ok) errors.push(err(`${target.name}: arity mismatch`));
    return;
  }
  checkFunctionTarget(program, table, call, statement, inRule, errors);
}

function walkTerm(program, table, term, statement, inRule, declared, errors) {
  eachTerm(term, (n, role) => {
    if (n.kind === 'Call') checkCall(program, table, n, statement && role === 'root', inRule, declared, errors);
  });
}

function walkLiteral(program, table, lit, inRule, declared, errors) {
  for (const m of lit.with) walkTerm(program, table, m.value, false, inRule, declared, errors);
  switch (lit.kind) {
    case 'Expr':
      walkTerm(program, table, lit.term, true, inRule, declared, errors);
      break;
    case 'SomeIn':
      if (lit.key !== null) walkTerm(program, table, lit.key, false, inRule, declared, errors);
      walkTerm(program, table, lit.value, false, inRule, declared, errors);
      walkTerm(program, table, lit.domain, false, inRule, declared, errors);
      break;
    case 'Every':
      if (lit.key !== null) walkTerm(program, table, lit.key, false, inRule, declared, errors);
      walkTerm(program, table, lit.value, false, inRule, declared, errors);
      walkTerm(program, table, lit.domain, false, inRule, declared, errors);
      walkBody(program, table, lit.body, inRule, declared, errors);
      break;
    case 'And':
    case 'Or':
      walkBody(program, table, lit.left, inRule, declared, errors);
      walkBody(program, table, lit.right, inRule, declared, errors);
      break;
    default:
      break;
  }
}

function walkBody(program, table, body, inRule, declared, errors) {
  for (const lit of body) walkLiteral(program, table, lit, inRule, declared, errors);
}

function walkRule(program, table, rule, errors) {
  const declared = new Set(declaredIn(rule.body, []));
  for (const s of rule.ref.path) walkTerm(program, table, s, false, true, declared, errors);
  for (const a of rule.args ?? []) walkTerm(program, table, a, false, true, declared, errors);
  if (rule.key !== null) walkTerm(program, table, rule.key, false, true, declared, errors);
  if (rule.value !== null) walkTerm(program, table, rule.value, false, true, declared, errors);
  walkBody(program, table, rule.body, true, declared, errors);
}

/** Checks that every call in the program names a defined function of the right arity. Throws the errors. */
export function checkFunctionsProgram(program) {
  const errors = [];
  if (arityConflicts(program, errors)) throw compileErrors(errors);
  const table = fnTable(program);
  for (const mod of program.modules) {
    for (const rule of mod.rules) {
      for (let r = rule; r !== null; r = r.else) walkRule(program, table, r, errors);
    }
  }
  if (program.query !== null) {
    walkBody(program, table, program.query, false, new Set(declaredIn(program.query, [])), errors);
  }
  if (errors.length > 0) throw compileErrors(errors);
}
