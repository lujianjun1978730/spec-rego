// Shared program walks for L035-type-check: modules in file-name order, rules with their else chains, and
// the ground path a rule defines.

import { CODES } from '../../core/errors.js';
import { compareStrings, keyOf } from '../../core/value.js';

/** The program's modules in file-name order (`module-10.rego` before `module-2.rego`), with their indices. */
export function orderedModules(program) {
  return program.modules
    .map((mod, index) => ({ mod, index, name: `module-${index}.rego` }))
    .sort((a, b) => compareStrings(a.name, b.name));
}

/** The program's modules in file-name order, as the modules stage's checks take them. */
export const orderedModuleList = (program) => orderedModules(program).map((o) => o.mod);

/** Every rule of the ordered modules as {rule, mod, order}: source order, an else chain after its rule. */
export function collectRules(ordered) {
  const out = [];
  for (const { mod } of ordered) {
    for (const rule of mod.rules) {
      for (let r = rule; r !== null; r = r.else) out.push({ rule: r, mod, order: out.length });
    }
  }
  return out;
}

/** The ground prefix values of a rule head ref: its name, then its scalar segments up to the first other. */
export function groundPrefixValues(ref) {
  const out = [ref.head.name];
  for (const seg of ref.path) {
    if (seg.kind !== 'Scalar') break;
    out.push(seg.value);
  }
  return out;
}

/** The full ground path values a rule defines: its package path, then its head's ground prefix. */
export function rulePathValues(rule, mod) {
  return [...mod.package.path.map((s) => s.value), ...groundPrefixValues(rule.ref)];
}

/** The tree segment keys of a ground path under `data`: the head key, then each value's canonical key. */
export const pathKeys = (values) => ['v:data', ...values.map(keyOf)];

/** The identity of a ground path: its values' canonical keys joined. */
export const pathId = (values) => values.map(keyOf).join('\u0000');

function visitTerm(t, role, fn, intoComprehensions) {
  fn(t, role);
  switch (t.kind) {
    case 'Ref':
      visitTerm(t.head, role === 'fn' ? 'fnhead' : 'head', fn, intoComprehensions);
      for (const s of t.path) visitTerm(s, 'seg', fn, intoComprehensions);
      break;
    case 'Call':
      visitTerm(t.fn, 'fn', fn, intoComprehensions);
      for (const a of t.args) visitTerm(a, 'arg', fn, intoComprehensions);
      break;
    case 'ArrayTerm':
    case 'SetTerm':
      for (const i of t.items) visitTerm(i, 'item', fn, intoComprehensions);
      break;
    case 'ObjectTerm':
      for (const [k, v] of t.entries) {
        visitTerm(k, 'key', fn, intoComprehensions);
        visitTerm(v, 'value', fn, intoComprehensions);
      }
      break;
    case 'ArrayCompr':
    case 'SetCompr':
      visitTerm(t.term, 'term', fn, intoComprehensions);
      if (intoComprehensions) eachBodyTerm(t.body, fn, intoComprehensions);
      break;
    case 'ObjectCompr':
      visitTerm(t.key, 'key', fn, intoComprehensions);
      visitTerm(t.value, 'value', fn, intoComprehensions);
      if (intoComprehensions) eachBodyTerm(t.body, fn, intoComprehensions);
      break;
    case 'Template':
      for (const p of t.parts) if (typeof p !== 'string') visitTerm(p, 'part', fn, intoComprehensions);
      break;
    default:
      break;
  }
}

/**
 * Calls `fn(term, role)` for `term` and every subterm, comprehension bodies included unless
 * `intoComprehensions` is false. Roles name the place a term stands in: root, head, fnhead, seg, arg,
 * item, key, value, term, part.
 */
export function eachTerm(term, fn, intoComprehensions = true) {
  visitTerm(term, 'root', fn, intoComprehensions);
}

/** Calls `fn(term, role)` for every term of every literal of `body`, `with` values included. */
export function eachBodyTerm(body, fn, intoComprehensions = true) {
  for (const lit of body) {
    if (lit.kind === 'Expr') visitTerm(lit.term, 'root', fn, intoComprehensions);
    else if (lit.kind === 'SomeIn') {
      if (lit.key !== null) visitTerm(lit.key, 'key', fn, intoComprehensions);
      visitTerm(lit.value, 'value', fn, intoComprehensions);
      visitTerm(lit.domain, 'term', fn, intoComprehensions);
    } else if (lit.kind === 'Every') {
      if (lit.key !== null) visitTerm(lit.key, 'key', fn, intoComprehensions);
      visitTerm(lit.value, 'value', fn, intoComprehensions);
      visitTerm(lit.domain, 'term', fn, intoComprehensions);
      eachBodyTerm(lit.body, fn, intoComprehensions);
    } else if (lit.kind === 'And' || lit.kind === 'Or') {
      eachBodyTerm(lit.left, fn, intoComprehensions);
      eachBodyTerm(lit.right, fn, intoComprehensions);
    }
    for (const m of lit.with) visitTerm(m.value, 'value', fn, intoComprehensions);
  }
}

/** Every ref a rule reads: refs and called functions in its head and body, comprehension bodies included. */
export function ruleRefs(rule) {
  const refs = [];
  const collect = (t) => {
    if (t.kind === 'Ref') refs.push(t);
    if (t.kind === 'Call') refs.push(t.fn);
  };
  for (const s of rule.ref.path) eachTerm(s, collect);
  for (const a of rule.args ?? []) eachTerm(a, collect);
  if (rule.key !== null) eachTerm(rule.key, collect);
  if (rule.value !== null) eachTerm(rule.value, collect);
  eachBodyTerm(rule.body, collect);
  return refs;
}

/** A type error record: OPA's code and message, and whether an unknown type caused it. */
export const err = (message, nilCaused = false) => ({ code: CODES.type, message, nilCaused });
