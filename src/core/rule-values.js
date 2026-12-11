// What the rule kinds and the documents share when rules turn into values (DESIGN.md "Rules and documents" and
// "Errors"): the pairs a variable ranges over, the order a head's terms are read in, unique object keys, asking
// another kind's evaluator, OPA's early exit, and OPA's conflict error, whose message names each conflicting value
// and the rule it came from.
//
//   rule data.test.p produced conflicting values:
//     1 at module-0.rego:3
//     2 at module-0.rego:4
//
// OPA v1.23.0 finds a conflict, then evaluates the rules again to list it: the first value found, then for each rule
// its first value that differs from that one, at most ten in all (a line `...` stands for the rest), in the order of
// the rules' places in the source. A value is written on one line, cut after 80 characters.

import { CODES, InternalError, regoError } from './errors.js';
import { evalBody, evaluate, match } from './eval.js';
import { num } from './number.js';
import { ruleOf } from './registry.js';
import { KEYWORDS } from './syntax.js';
import { textOf } from './text.js';
import { compareStrings, equal, isArray, isObject, isSet, isString, keyOf, objectOf } from './value.js';

/** The most values a conflict error lists. */
export const MAX_CONFLICTS = 10;

const NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
const RAW_UNSAFE = /[\\\u0000-\u001f\u007f-\u009f]/;

/**
 * The [key, value] pairs a variable ranges over in the value `xs`: an array's indices, an object's keys, a set's
 * members (each its own key); none for a value that is no collection.
 */
export function entriesOf(xs) {
  if (isArray(xs)) return xs.map((value, i) => [num(i), value]);
  if (isObject(xs)) return xs.entries();
  if (isSet(xs)) return xs.values().map((value) => [value, value]);
  return [];
}

const CLOSED = new Set(['Scalar', 'Var']);

/**
 * Whether a rule head's term is evaluated as one more literal of the body, as OPA moves a ref, a call or a
 * comprehension (alone or inside a collection) out of a head; a scalar, a variable or a collection of them is read
 * once the body and those terms have run.
 */
export function isDynamic(term) {
  if (CLOSED.has(term.kind)) return false;
  if (term.kind === 'ArrayTerm' || term.kind === 'SetTerm') return term.items.some(isDynamic);
  return term.kind === 'ObjectTerm' ? term.entries.flat().some(isDynamic) : true;
}

function* headValuesFrom(terms, order, i, env, known) {
  if (i === order.length) {
    yield terms.map((term) => known.get(term));
    return;
  }
  for (const [value, e] of evaluate(order[i], env)) {
    known.set(order[i], value);
    yield* headValuesFrom(terms, order, i + 1, e, known);
  }
}

/**
 * Every list of the values of a head's terms `terms` under the body's answer `env`: the dynamic terms run first, in
 * order, each binding what it binds (`p[k] := input.o[k]` binds `k` by its value), then the others are read.
 */
export function headValues(terms, env) {
  const order = [...terms.filter(isDynamic), ...terms.filter((term) => !isDynamic(term))];
  return headValuesFrom(terms, order, 0, env, new Map());
}

/** Adds the pair to `byKey` (keyOf of a key -> [key, value]): a key given two different values is OPA's conflict. */
export function addUnique(byKey, key, value) {
  const k = keyOf(key);
  const known = byKey.get(k);
  if (known === undefined) byKey.set(k, [key, value]);
  else if (!equal(known[1], value)) throw regoError(CODES.evalConflict, 'object keys must be unique');
}

/**
 * The object `value` of a rule set with the documents of the tree nodes `children` under it as further keys
 * (`p[k] := v` beside `p.q := w`); `documentOf(child)` gives a child's document, or undefined. A rule's value is
 * whole: a key the object and a child both hold is OPA's conflict, unless the child is one rule of the same value.
 */
export function withDocuments(value, children, documentOf) {
  const byKey = new Map(value.entries().map((pair) => [keyOf(pair[0]), pair]));
  for (const child of children) {
    const doc = documentOf(child);
    if (doc === undefined) continue;
    const whole = child.rules !== null && child.rules.kind !== 'object' && child.rules.kind !== 'ref';
    if (!whole && byKey.has(keyOf(child.key))) throw regoError(CODES.evalConflict, 'object keys must be unique');
    addUnique(byKey, child.key, doc);
  }
  return objectOf(byKey.values());
}

/**
 * Asks the rule evaluator of `kind` for `method` (value, lookup, call, values) on `args`. An evaluator is an object of
 * those methods; a seed stub is a plain function, called as it is so that it answers with its own error.
 */
export function askRule(kind, method, ...args) {
  const entry = ruleOf(kind);
  if (entry === undefined) throw new InternalError(`no rule evaluator for ${kind}`);
  return Object.hasOwn(entry, method) ? entry[method](...args) : entry(...args);
}

/** Every [values, env] of the terms `terms` from the `i`-th on, each evaluated left to right under the env before it. */
export function* argumentValues(terms, env, i = 0, values = []) {
  if (i === terms.length) {
    yield [values, env];
    return;
  }
  for (const [value, e] of evaluate(terms[i], env)) yield* argumentValues(terms, e, i + 1, [...values, value]);
}

/** Every env that matches each of the patterns `patterns`, from the `i`-th on, against the value at its place in `values`. */
export function* matchAll(patterns, values, i, env) {
  if (i === patterns.length) {
    yield env;
    return;
  }
  for (const e of match(patterns[i], values[i], env)) yield* matchAll(patterns, values, i + 1, e);
}

/**
 * The [value, rule] pairs the one rule `rule` gives from each env of `starts`: its body runs from there and its head
 * value is read under every answer (a rule with no value written is true). With `once`, the first answer alone.
 */
export function* ruleValues(rule, starts, once = false) {
  for (const start of starts) {
    for (const env of evalBody(rule.body, start)) {
      if (rule.value === null) yield [true, rule];
      else for (const [value] of evaluate(rule.value, env)) yield [value, rule];
      if (once) return;
    }
  }
}

/**
 * The [value, rule] pairs of the `else` chain of `rule` under `env` (with a function's argument values `args`, else
 * null): each value with the rule of the chain that gave it, when the `else` evaluator tells (its `entries`), else
 * with `rule` itself.
 */
export function* chainValues(rule, env, args) {
  const entry = ruleOf('else');
  if (typeof entry?.entries === 'function') yield* entry.entries(rule, env, args);
  else for (const value of askRule('else', 'values', rule, env, args)) yield [value, rule];
}

/**
 * The registry entry of a rule kind's `methods` ({value}, {value, lookup}, {call}, {values}): an object of them that
 * may also be called as its first method, for an evaluation core that calls an entry rather than a method of it.
 */
export function ruleEvaluator(methods) {
  const [first] = Object.values(methods);
  return Object.assign((...args) => first(...args), methods);
}

// A ref's string segment as OPA writes it: `.name` for a name that is no keyword, else in brackets and quotes
// (escaped only when it holds a backslash or a control character).
function segmentText(key) {
  if (!isString(key)) return `[${textOf(key)}]`;
  if (NAME.test(key) && !KEYWORDS.includes(key)) return `.${key}`;
  return RAW_UNSAFE.test(key) ? `[${textOf(key)}]` : `["${key}"]`;
}

/** The text of the ref `data.<path>` (an array of keys), as OPA writes a ref: `data.test.p`, `data.test["if"][1]`. */
export function refText(path) {
  return `data${path.map(segmentText).join('')}`;
}

// Whether a rule's value term is ground: no value (`true`), a scalar, or a collection of ground terms.
function isGround(term) {
  if (term === null || term.kind === 'Scalar') return true;
  if (term.kind === 'ArrayTerm' || term.kind === 'SetTerm') return term.items.every(isGround);
  return term.kind === 'ObjectTerm' && term.entries.every(([k, v]) => isGround(k) && isGround(v));
}

/**
 * Whether the rules `rules` (each with its `else` chain) all give one ground value, known before any body runs: then
 * OPA stops each body at its first answer (its early exit), since no later answer could differ.
 */
export function agreeOnValue(rules) {
  const texts = new Set();
  for (let rule of rules) {
    for (; rule !== null && rule !== undefined; rule = rule.else) {
      if (!isGround(rule.value)) return false;
      texts.add(rule.value === null ? keyOf(true) : rule.value.kind === 'Scalar' ? keyOf(rule.value.value) : rule.value.text);
    }
  }
  return texts.size <= 1;
}

const FRAME_TEXT_LENGTH = 80;
const GO_SPACES = /[\t\n\v\f\r \u0085\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]+/u;

// A value's text as OPA frames it in a message: on one line, each run of white space one space, and cut to its
// first 80 characters with `...` after them.
function frameText(text) {
  const line = [...text.split(GO_SPACES).filter((word) => word !== '').join(' ')];
  return line.length > FRAME_TEXT_LENGTH ? `${line.slice(0, FRAME_TEXT_LENGTH).join('')}...` : line.join('');
}

// The line a rule starts at: the parser's `line`, or one found by the rule's text in its module's.
function lineOf(rule, program) {
  const known = rule.line ?? rule.loc?.line ?? rule.location?.line ?? rule.location?.row;
  if (Number.isInteger(known)) return known;
  const source = program?.modules?.[rule.module]?.text;
  const at = typeof source === 'string' && typeof rule.text === 'string' ? source.indexOf(rule.text) : -1;
  return at < 0 ? 0 : source.slice(0, at).split('\n').length;
}

/** The values of a conflict, collected in OPA's way: `add(rule, value)` answers 'next' to go on, 'rule' to leave the rule, 'stop' to end. */
export class Conflicts {
  constructor(program) {
    this.program = program;
    this.values = [];
    this.more = false;
  }

  add(rule, value) {
    if (this.values.length > 0 && equal(this.values[0].value, value)) return 'next';
    if (this.values.length === MAX_CONFLICTS) {
      this.more = true;
      return 'stop';
    }
    this.values.push({ value, file: `module-${rule.module}.rego`, line: lineOf(rule, this.program), col: rule.col ?? 0 });
    return this.values.length === 1 ? 'next' : 'rule';
  }

  /** The eval_conflict_error of `message`, listing the values when at least two were collected. */
  error(message) {
    if (this.values.length < 2) return regoError(CODES.evalConflict, message);
    const sorted = [...this.values].sort((a, b) => compareStrings(a.file, b.file) || a.line - b.line || a.col - b.col);
    const lines = sorted.map((v) => `\n  ${frameText(textOf(v.value))} at ${v.file}:${v.line}`);
    return regoError(CODES.evalConflict, `${message}:${lines.join('')}${this.more ? '\n  ...' : ''}`);
  }
}

/**
 * The eval_conflict_error `message` of the rule set `set`, after evaluating its rules again for the values that
 * conflict, as OPA does: `valuesOf(rule)` gives a rule's [value, rule] pairs. Builtin errors raised on the way are
 * dropped, and any other error ends the collection with what was found.
 */
export function conflictError(set, ctx, message, valuesOf) {
  const found = new Conflicts(ctx.program);
  const kept = ctx.builtinErrors.length;
  try {
    collecting: for (const rule of set.rules) {
      for (const [value, from] of valuesOf(rule)) {
        const step = found.add(from, value);
        if (step === 'stop') break collecting;
        if (step === 'rule') break;
      }
    }
  } catch (err) {
    if (err?.name !== 'RegoError') throw err;
  }
  ctx.builtinErrors.length = kept;
  return found.error(message);
}

/**
 * The one value the rules of `set` give under `ctx`, or undefined: `valuesOf(rule, once)` gives a rule's [value, rule]
 * pairs (with `once`, those of its first answer alone). Two different values are the conflict error of `message`;
 * rules that agree on one ground value stop at the first that holds (OPA's early exit); and a set no rule defines
 * asks the `default` evaluator.
 */
export function singleValue(set, ctx, message, valuesOf) {
  const once = agreeOnValue(set.rules);
  let known;
  for (const rule of set.rules) {
    for (const [value] of valuesOf(rule, once)) {
      if (known === undefined) known = value;
      else if (!equal(known, value)) throw conflictError(set, ctx, message, (r) => valuesOf(r, false));
    }
    if (once && known !== undefined) break;
  }
  if (known === undefined && set.default !== null) return askRule('default', 'value', set, ctx);
  return known;
}
