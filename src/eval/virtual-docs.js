// L019-virtual-docs: Virtual documents: a ref that stops above rules (a package as an object), variables in refs over
// the rule tree, dynamic dispatch. Its row is in DESIGN.md "Leaves".
//
// A ref into `data` is walked over the rule tree and the base document together, segment by segment. A node holding
// rules answers with its rule set's value and the ref walks on in that value; a node holding no rules descends to the
// child of a ground segment, and where the ref ends there its document is the node's extent: an object of every
// child's document, the base document's keys at that path merged under it. A variable segment ranges over that same
// union of keys, in OPA's order, each child's document read only as its key is reached, so a conflicting or recursive
// rule raises its error when the walk reaches it and not before. A segment that is itself a ref or a call is
// evaluated like any other term, so the package or rule a ref names may be chosen by the documents it reads.

import { writtenKey } from '../compiler/modules.js';
import { CODES, regoError } from '../core/errors.js';
import { evaluate, intercept } from '../core/eval.js';
import { landedRule } from '../core/landed.js';
import { num } from '../core/number.js';
import { defineHook } from '../core/registry.js';
import { compare, equal, isArray, isObject, isSet, keyOf, objectOf } from '../core/value.js';
import { baseStep, valueStep, walkWithStep } from './eval/lookup.js';
import { objectRuleLookup, ruleSetValue } from './eval/rules.js';

const CONFLICT_MSG = 'object keys must be unique';
const wrappedCaches = new WeakSet();

// The whole value of an object rule set is its landed evaluator's, cached on the context as that leaf caches it: the
// evaluation core's own cache asks the object evaluator only once a ref wrapper has wrapped it, and this walk stands
// in front of that wrapper, so the wrapping is done here, once per cache.
function ensureObjectCache(ctx) {
  const valueOf = landedRule('object', 'value');
  if (valueOf === undefined || wrappedCaches.has(ctx.cache)) return;
  const inner = ctx.cache;
  const wrapped = {
    has(rs) {
      if (inner.has(rs)) return true;
      if (rs !== null && typeof rs === 'object' && rs.kind === 'object') {
        inner.set(rs, valueOf(rs, ctx));
        return true;
      }
      return false;
    },
    get: (rs) => inner.get(rs),
    set(rs, value) {
      inner.set(rs, value);
      return wrapped;
    },
    delete: (rs) => inner.delete(rs),
    clear: () => inner.clear(),
    get size() {
      return inner.size;
    },
  };
  wrappedCaches.add(wrapped);
  ctx.cache = wrapped;
}

// The value of the rule set `rs` under `ctx`, or undefined; a function is no value.
function ruleDocument(rs, ctx) {
  if (rs.kind === 'function') return undefined;
  ensureObjectCache(ctx);
  return ruleSetValue(rs, ctx);
}

// The value of the object rule set `rs` at the one ground `key`, or undefined: a conflict on another key raises
// nothing here, as OPA's lookup of one key reads that key alone.
function objectLookup(rs, key, ctx) {
  ensureObjectCache(ctx);
  const lookup = landedRule('object', 'lookup');
  return lookup === undefined ? objectRuleLookup(rs, key, ctx) : lookup(rs, key, ctx);
}

/**
 * The document of the tree node `node` with the base document `base` at its path merged under it, or undefined: a
 * rule node's value whole (the base at a rule's path is no part of it), else an object of every child's document and
 * the base keys no child answers for. A base document that is no object stands only where no child defines anything.
 */
function documentOf(node, base, ctx) {
  if (node.rules !== null) return ruleDocument(node.rules, ctx);
  const byKey = new Map();
  if (isObject(base)) for (const pair of base.entries()) byKey.set(keyOf(pair[0]), pair);
  let defined = false;
  for (const child of node.children.values()) {
    const baseChild = base === undefined ? undefined : baseStep(base, child.key);
    const doc = documentOf(child, baseChild, ctx);
    if (doc !== undefined) {
      defined = true;
      byKey.set(keyOf(child.key), [child.key, doc]);
    } else {
      byKey.delete(keyOf(child.key));
    }
  }
  if (base !== undefined && !isObject(base) && !defined) return base;
  return objectOf([...byKey.values()]);
}

/** The extent of `node`: the object of every child's document, with no base document under it. */
function extentOf(node, ctx) {
  return documentOf(node, undefined, ctx);
}

defineHook('extent', extentOf);

// The [key, value] pairs a variable ranges over in the base document `base`.
function baseEntries(base) {
  if (isArray(base)) return base.map((value, i) => [num(i), value]);
  if (isObject(base)) return base.entries();
  if (isSet(base)) return base.values().map((value) => [value, value]);
  return [];
}

// A variable segment over a node holding no rules: the node's children and the base document's keys under one order,
// OPA's order of keys, each child walked only as its key is reached.
function* iterateNode(node, base, path, idx, env) {
  const byKey = new Map();
  for (const child of node.children.values()) byKey.set(keyOf(child.key), { key: child.key, child, base: undefined });
  for (const [key, value] of baseEntries(base)) {
    const known = byKey.get(keyOf(key));
    if (known === undefined) byKey.set(keyOf(key), { key, child: undefined, base: value });
    else known.base = value;
  }
  const entries = [...byKey.values()].sort((a, b) => compare(a.key, b.key));
  const name = path[idx].name;
  for (const entry of entries) {
    yield* walk(path, idx + 1, entry.child, entry.base, env.bind(name, entry.key));
  }
}

// One ground segment of an object rule node: the rule set's value at that key, checked against a child document of
// the same key (the two are one key of one object, so different values are OPA's conflict), else the child itself.
function* walkObjectKey(node, base, path, idx, env) {
  for (const [key, e] of evaluate(path[idx], env)) {
    const hit = objectLookup(node.rules, key, e.ctx);
    const child = node.children.get(writtenKey(key));
    const baseChild = base === undefined ? undefined : baseStep(base, key);
    if (hit === undefined) {
      yield* walk(path, idx + 1, child, baseChild, e);
      continue;
    }
    const childDoc = child === undefined ? undefined : documentOf(child, undefined, e.ctx);
    if (childDoc !== undefined && !equal(hit, childDoc)) throw regoError(CODES.evalConflict, CONFLICT_MSG);
    yield* walkWithStep(hit, path, idx + 1, e, valueStep);
  }
}

// A node holding rules: an object rule set answers one ground key by its lookup; any other node, and an object node
// whose next segment is a variable or no segment at all, answers with its whole value, and the ref walks on in it.
function* walkRuleNode(node, base, path, idx, env) {
  const seg = path[idx];
  const open = seg !== undefined && seg.kind === 'Var' && !env.isBound(seg.name);
  if (node.rules.kind === 'object' && seg !== undefined && !open) {
    yield* walkObjectKey(node, base, path, idx, env);
    return;
  }
  const value = ruleDocument(node.rules, env.ctx);
  if (value !== undefined) yield* walkWithStep(value, path, idx, env, valueStep);
}

// The ref `path` from its `idx`-th segment on, over the tree node `node` and the base document `base` at that path.
function* walk(path, idx, node, base, env) {
  if (node === undefined) {
    yield* walkWithStep(base, path, idx, env, baseStep);
    return;
  }
  if (node.rules !== null) {
    yield* walkRuleNode(node, base, path, idx, env);
    return;
  }
  if (idx === path.length) {
    yield [documentOf(node, base, env.ctx), env];
    return;
  }
  const seg = path[idx];
  if (seg.kind === 'Var' && !env.isBound(seg.name)) {
    yield* iterateNode(node, base, path, idx, env);
    return;
  }
  for (const [key, e] of evaluate(seg, env)) {
    const child = node.children.get(writtenKey(key));
    const baseChild = base === undefined ? undefined : baseStep(base, key);
    yield* walk(path, idx + 1, child, baseChild, e);
  }
}

// A ref into `data` (no local of that name) is walked over the rule tree here; every other ref is the core's.
intercept('node', 'Ref', (ref, env, next) => {
  if (ref.head.kind !== 'Var' || ref.head.name !== 'data' || env.isBound('data')) return next();
  return walk(ref.path, 0, env.ctx.program.tree, env.ctx.data, env);
});
