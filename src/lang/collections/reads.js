// What a ref into the rules reads of a value written with variables in it (keys.js). The first read of a complete rule
// in a query, or under one `with`, gets the value as its terms were written, in the order of their values; the rule's
// value is kept then as a plain document, which every later read gets. What a partial rule holds, and a rule read as a
// part of the document above it, is plain from the start.

import { writtenKey } from '../../compiler/modules.js';
import { arrayOf, compare, equal, isArray, isObject, isSet, isString, objectOf, setOf } from '../../core/value.js';

const written = new WeakMap();

/** Keeps the [key, value] `pairs` the set or object `value` was written as. */
export const keepPairs = (value, pairs) => written.set(value, pairs);

/** The pairs `value` was written as, or undefined when it is a plain document. */
export const pairsOf = (value) => written.get(value);

// The document `value` with `change` applied to its parts, and itself made again by `rebuild` when it was kept as
// written: `value` itself when nothing in it was.
function changed(value, change, rebuild) {
  if (isArray(value)) {
    const items = value.map((item) => change(item));
    return items.every((item, i) => item === value[i]) ? value : arrayOf(items);
  }
  const known = written.get(value);
  const before = known ?? (isObject(value) ? [...value.entries()] : [...value.values()].map((item) => [item, item]));
  const pairs = before.map(([key, v]) => [change(key), change(v)]);
  if (known !== undefined) return rebuild(value, pairs);
  if (pairs.every(([key, v], i) => key === before[i][0] && v === before[i][1])) return value;
  return isObject(value) ? objectOf(pairs) : setOf(pairs.map(([item]) => item));
}

// A function of a document that is asked for each composite once.
function perComposite(of) {
  const known = new WeakMap();
  return function ask(value) {
    if (!isArray(value) && !isObject(value) && !isSet(value)) return value;
    if (!known.has(value)) known.set(value, of(value, ask));
    return known.get(value);
  };
}

const built = (value, pairs) => (isObject(value) ? objectOf(pairs) : setOf(pairs.map(([item]) => item)));

/** The document `value` with nothing left of how its parts were written: `value` itself when nothing is. */
export const plain = perComposite((value, ask) => changed(value, ask, built));

/** The document `value` as a rule gives it to its first reader: what was written in it in the order of its values. */
export const settled = perComposite((value, ask) => changed(value, ask, (composite, pairs) => {
  const copy = built(composite, pairs);
  keepPairs(copy, pairs.sort(([a], [b]) => compare(a, b)));
  return copy;
}));

/**
 * Where the keys of `ref` lead in the tree of rules: the last `node` they name and how many of them, `length`, name it.
 * They are followed up to the first rule or the first key that is no string yet.
 */
export function ruleAt(ref, env) {
  let node = ref.head.name === 'data' ? env.ctx.program.tree : undefined;
  let length = 0;
  while (node !== undefined && node.rules === null && length < ref.path.length) {
    const key = ref.path[length];
    const name = key.kind === 'Scalar' ? key.value : key.kind === 'Var' && env.lookup(key.name);
    if (name === undefined || !isString(name)) break;
    node = node.children.get(writtenKey(name));
    length += 1;
  }
  return { node, length };
}

// The first read of every node of the tree under a context: the ref that read it and the bindings it had.
const readIn = new WeakMap();

function readOf({ ctx }) {
  if (!readIn.has(ctx)) readIn.set(ctx, new Map());
  return readIn.get(ctx);
}

function sameFrames(one, other) {
  let [a, b] = [one, other];
  while (a !== b) {
    if (a === null || b === null || a.name !== b.name || !equal(a.value, b.value)) return false;
    [a, b] = [a.next, b.next];
  }
  return true;
}

function markAll(node, read, by) {
  if (read.has(node)) return;
  read.set(node, by);
  for (const child of node.children.values()) markAll(child, read, by);
}

/**
 * Whether `ref`'s read of `node` under `env` is the first one of a complete rule; notes the read. A rule's evaluation
 * may start over when it needs another rule: the ref that read `node` first, its variables bound as they were, does so
 * again.
 */
export function isFirstRead(node, ref, env) {
  if (node === undefined) return false;
  const read = readOf(env);
  markAll(node, read, { ref, frame: env.frame });
  const by = read.get(node);
  return node.rules?.kind === 'complete' && by.ref === ref && sameFrames(by.frame, env.frame);
}
