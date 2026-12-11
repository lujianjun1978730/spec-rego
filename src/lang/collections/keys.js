// Refs that run through the keys of a local document, and composites among a ref's keys.
//
// A set or an object written with variables in it stays, to a ref that runs through it, the terms it was written as:
// they come in term order, and two that turn out equal come twice, an object's with the value of the first. So does the
// value of a complete rule (reads.js) or a function; an element of a set is a plain value. A composite key holding an
// unbound variable (`s[[x, 2]]`) is a pattern: the ref runs through every key, as for a lone variable, and goes on from
// each one the pattern matches, with its variables bound.

import { rewriteChildren, walk } from '../../core/ast-walk.js';
import { evaluate, match } from '../../core/eval.js';
import { num } from '../../core/number.js';
import { compare, isArray, isObject, isSet } from '../../core/value.js';
import { valueStep } from '../../eval/eval/lookup.js';
import { isFirstRead, keepPairs, pairsOf, plain, ruleAt, settled } from './reads.js';

const COMPOSITES = new Set(['ArrayTerm', 'ObjectTerm', 'SetTerm']);
const ROOTS = new Set(['data', 'input']);

const isComposite = ({ kind }) => COMPOSITES.has(kind);

// The variables, refs and calls of `term` that stand outside any other ref or call, `term` itself included.
function leavesOf(term) {
  const out = [];
  walk([term], (node) => {
    if (isComposite(node)) return true;
    if (node.kind !== 'Scalar') out.push(node);
    return false;
  });
  return out;
}

const variablesOf = (term) => leavesOf(term).filter(({ kind }) => kind === 'Var').map(({ name }) => name);

const isOpen = (key, env) => (key.kind === 'Var' || isComposite(key)) && variablesOf(key).some((name) => !env.isBound(name));

// Whether the pattern `term` holds an unbound variable inside a set or an object's key, where nothing gives it a value.
function isBlind(term, env) {
  if (term.kind === 'ArrayTerm') return term.items.some((item) => isBlind(item, env));
  if (term.kind === 'ObjectTerm') return term.entries.some(([key, value]) => isOpen(key, env) || isBlind(value, env));
  return term.kind === 'SetTerm' && isOpen(term, env);
}

/** Keeps the [key, value] `pairs` the set or object `value` was written as, when its `terms` have variables in them. */
export function keepWritten(value, terms, pairs) {
  if (terms.some((term) => leavesOf(term).length > 0)) keepPairs(value, pairs);
}

function writtenEntries(value, pairs) {
  if (isSet(value)) return pairs.map(([item]) => plain(item)).map((item) => [item, item]);
  return pairs.map(([key]) => [key, pairs.find(([first]) => compare(first, key) === 0)[1]]);
}

function entriesOf(value) {
  const pairs = pairsOf(value);
  if (pairs !== undefined) return writtenEntries(value, pairs);
  if (isArray(value)) return value.map((item, i) => [num(i), item]);
  if (isObject(value)) return value.entries();
  return isSet(value) ? [...value.values()].map((item) => [item, item]) : [];
}

// Every [value, env] of the keys `path` from `at` on, in the local document `value`.
function* walkLocal(value, path, at, env) {
  if (at === path.length) {
    yield [value, env];
    return;
  }
  const key = path[at];
  if (!isOpen(key, env)) {
    for (const [k, e] of evaluate(key, env)) {
      const next = valueStep(value, k);
      if (next !== undefined) yield* walkLocal(next, path, at + 1, e);
    }
  } else if (!isBlind(key, env)) {
    for (const [k, next] of entriesOf(value)) {
      for (const e of match(key, k, env)) yield* walkLocal(next, path, at + 1, e);
    }
  }
}

function* throughLocal(ref, env) {
  for (const [value, e] of evaluate(ref.head, env)) yield* walkLocal(value, ref.path, 0, e);
}

const plans = new WeakMap();
let count = 0;

// The ref `ref` into data or input up to its key `at`, with a variable of its own in that key's place.
function planOf(ref, at) {
  if (!plans.has(ref)) plans.set(ref, new Map());
  const known = plans.get(ref);
  if (!known.has(at)) {
    const name = `_$key${count}`;
    count += 1;
    known.set(at, { name, upTo: { ...ref, path: [...ref.path.slice(0, at), { kind: 'Var', name, text: '_' }] } });
  }
  return known.get(at);
}

function* throughRoot(ref, at, env) {
  if (isBlind(ref.path[at], env)) return;
  const { name, upTo } = planOf(ref, at);
  for (const [value, found] of evaluate(upTo, env)) {
    for (const e of match(ref.path[at], found.lookup(name), found)) yield* walkLocal(value, ref.path, at + 1, e);
  }
}

const isLocal = ({ kind, name }, env) => kind !== 'Var' || (!ROOTS.has(name) && env.isBound(name));

const prefixes = new WeakMap();

// The ref of the first `length` keys of `ref`, the same one each time.
function prefixOf(ref, length) {
  if (!prefixes.has(ref)) prefixes.set(ref, new Map());
  const known = prefixes.get(ref);
  if (!known.has(length)) known.set(length, { ...ref, path: ref.path.slice(0, length) });
  return known.get(length);
}

function* throughRule(ref, length, env) {
  for (const [value, e] of evaluate(prefixOf(ref, length), env)) yield* walkLocal(value, ref.path, length, e);
}

// The [value, env] pairs `results` of a ref that binds the variables `names`, all of them plain documents.
function* plainly(results, names) {
  for (const [value, env] of results) {
    const bound = names.map((name) => [name, env.lookup(name)]).filter(([, v]) => v !== undefined && plain(v) !== v);
    yield [plain(value), bound.reduce((e, [name, v]) => e.bind(name, plain(v)), env)];
  }
}

function* settling(results) {
  for (const [value, env] of results) yield [settled(value), env];
}

/** Evaluates the call `call` as `next` does, a function's value as a rule's. */
export const evalCall = (call, env, next) => (call.target?.kind === 'function' ? settling(next()) : next());

/** Evaluates `ref` when it runs through a local document, or a key of it is a pattern; else as `next` does. */
export function evalRef(ref, env, next) {
  const at = ref.path.findIndex((key) => isOpen(key, env));
  if (isLocal(ref.head, env)) return at < 0 ? next() : throughLocal(ref, env);
  const { node, length } = ruleAt(ref, env);
  if (at >= length && length > 0 && node?.rules?.kind === 'complete') return throughRule(ref, length, env);
  const first = isFirstRead(node, ref, env);
  const pattern = ref.path.findIndex((key) => isComposite(key) && isOpen(key, env));
  const results = pattern < 0 ? next() : throughRoot(ref, pattern, env);
  if (ref.head.name !== 'data') return results;
  return first ? settling(results) : plainly(results, ref.path.filter((key) => isOpen(key, env)).flatMap(variablesOf));
}

/**
 * Spells the refs under `nodes` as a check reads them: a composite key as keys of its own variables and refs; a key
 * that is a variable of the ref's own composite head under another name, for the ref binds it only once it has a
 * value. Answers whether there was one of the second sort.
 */
export function spellRefs(nodes) {
  let own = false;
  const spellKey = (key, inHead) => {
    if (key.kind === 'Ref') return { ...key, path: key.path.map((part) => spellKey(part, inHead)) };
    if (key.kind !== 'Var' || !inHead.has(key.name)) return key;
    own = true;
    return { ...key, name: `_$${key.name}` };
  };
  const visit = (node) => {
    rewriteChildren(node, visit);
    if (node.kind !== 'Ref') return node;
    const inHead = new Set(isComposite(node.head) ? variablesOf(node.head) : []);
    const path = node.path.flatMap((key) => {
      const parts = isComposite(key) ? leavesOf(key) : [];
      return (parts.length > 0 ? parts : [key]).map((part) => spellKey(part, inHead));
    });
    return { ...node, path };
  };
  nodes.forEach((node, i) => { nodes[i] = visit(node); });
  return own;
}
