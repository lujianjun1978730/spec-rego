// Rule checking for L035-type-check: rules are checked in dependency order (a rule that reads another rule
// sees its type), each rule's head type is inserted into the type tree, and the query is checked last. The
// semantics follow OPA v1.23.0's v1/ast/check.go (Apache-2.0, Copyright The OPA Authors); the code is this
// leaf's own.

import { compileErrors } from '../../core/errors.js';
import { keyOf } from '../../core/value.js';
import { patternVars } from '../modules/safety.js';
import { checkBody } from './body.js';
import { Env } from './checker.js';
import { collectRules, orderedModules, pathId, pathKeys, rulePathValues, ruleRefs } from './shared.js';
import { buildTree, insertPath, putPath } from './tree.js';
import {
  A, B, functionType, objectType, setType, typeOfValue,
} from './types.js';

function refSegments(ref) {
  return [ref.head, ...ref.path];
}

function segMatches(seg, value) {
  if (seg.kind !== 'Scalar') return true;
  return keyOf(seg.value) === keyOf(value);
}

function dependsOn(ref, targetValues) {
  if (ref.head.kind !== 'Var' || ref.head.name !== 'data') return false;
  const segs = refSegments(ref);
  const n = Math.min(segs.length - 1, targetValues.length);
  for (let i = 0; i < n; i++) if (!segMatches(segs[i + 1], targetValues[i])) return false;
  return true;
}

function topoOrder(entries) {
  const byPath = new Map();
  for (const e of entries) {
    const id = pathId(rulePathValues(e.rule, e.mod));
    if (!byPath.has(id)) byPath.set(id, []);
    byPath.get(id).push(e);
  }
  const targets = [...byPath.entries()].map(([id, list]) => ({ id, values: rulePathValues(list[0].rule, list[0].mod) }));
  const depsOf = (e) => {
    const own = pathId(rulePathValues(e.rule, e.mod));
    const deps = new Set();
    for (const ref of ruleRefs(e.rule)) {
      for (const target of targets) {
        if (target.id !== own && dependsOn(ref, target.values)) deps.add(target.id);
      }
    }
    return deps;
  };
  const done = new Set();
  const out = [];
  const visit = (e) => {
    if (done.has(e)) return;
    done.add(e);
    for (const depId of depsOf(e)) for (const dep of byPath.get(depId)) visit(dep);
    out.push(e);
  };
  for (const e of entries) visit(e);
  return out;
}

function nestedObject(env, segs, tpe) {
  let cur = tpe;
  for (let i = segs.length - 1; i >= 0; i--) {
    if (cur === null) return null;
    const seg = segs[i];
    const keyTpe = seg.kind === 'Scalar' ? typeOfValue(seg.value) : env.termType(seg);
    if (keyTpe === null) return null;
    cur = objectType([], { key: keyTpe, value: cur });
  }
  return cur;
}

function dynamicSegs(rule, mod) {
  const values = rulePathValues(rule, mod);
  return rule.ref.path.slice(values.length - mod.package.path.length - 1);
}

function headTypes(env, rule) {
  env.beginLiteral();
  for (const s of rule.ref.path) env.termType(s);
  const valueType = rule.value === null ? null : env.termType(rule.value);
  const keyType = rule.key === null ? null : env.termType(rule.key);
  const argTypes = (rule.args ?? []).map((a) => env.termType(a));
  env.endLiteral();
  return { argTypes, keyType, valueType };
}

function ruleType(env, rule, mod, head) {
  const segs = dynamicSegs(rule, mod);
  if (rule.kind === 'function') {
    const vars = [];
    for (const a of rule.args ?? []) patternVars(a, vars);
    for (const v of vars) if (env.varType(v) === null) env.setVar(v, A);
    const args = (rule.args ?? []).map((a) => env.termType(a));
    const result = rule.value === null ? B : env.termType(rule.value);
    return functionType(args, result);
  }
  if (rule.kind === 'set') {
    return head.keyType === null ? null : nestedObject(env, segs, setType(head.keyType));
  }
  const own = rule.value === null ? B : head.valueType;
  return own === null ? null : nestedObject(env, segs, own);
}

function checkRule(tree, entry, shared, out) {
  const { rule, mod } = entry;
  const env = new Env([tree], shared);
  checkBody(env, rule.body);
  const bodyErrorCount = env.errors.length;
  const head = headTypes(env, rule);
  const values = rulePathValues(rule, mod);
  if (env.errors.length > 0) {
    putPath(tree, pathKeys(values), A);
    const ordered = [...env.errors.slice(bodyErrorCount), ...env.errors.slice(0, bodyErrorCount)];
    for (const e of ordered) out.push({ order: entry.order, e });
    return;
  }
  const tpe = ruleType(env, rule, mod, head);
  if (tpe !== null) insertPath(tree, values, tpe);
}

/**
 * Checks the types of the whole program: every rule in dependency order, then the query. Throws the sorted
 * type errors, or returns when the program types.
 */
export function checkTypesProgram(program) {
  const tree = buildTree();
  const entries = collectRules(orderedModules(program));
  const shared = { callTypes: new Map(), comprTypes: new Map(), checkedRefs: new Set() };
  const found = [];
  for (const entry of topoOrder(entries)) checkRule(tree, entry, shared, found);
  found.sort((a, b) => a.order - b.order);
  if (found.length > 0) throw compileErrors(found.map((f) => f.e));
  if (program.query !== null) {
    const env = new Env([tree], shared);
    checkBody(env, program.query);
    if (env.errors.length > 0) throw compileErrors(env.errors);
  }
}
