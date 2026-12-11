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
//
// A `with data.… as …` replacement shadows the rules at and below the replaced ref: the walk records each replaced
// path in the context's overrides, reads only the replacement there, and lets a replacement below a rule node stand
// in that node's value at its own path. The base document alone never marks a replacement, since real base keys
// merge under the extent instead of shadowing it.

import { writtenKey } from '../compiler/modules.js';
import { CODES, regoError } from '../core/errors.js';
import { evalLiteral, evaluate, intercept } from '../core/eval.js';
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

// Whether the key path `here` is at or below a `with` replacement in `ovs` (null: none): the rules there are
// shadowed and only the replacement, already written into the base document, is read.
function shadowed(here, ovs) {
  return ovs !== null && ovs.some((ov) => ov.length <= here.length && ov.every((k, i) => equal(k, here[i])));
}

// The replacements strictly below `here`, as paths relative to it.
function relsBelow(here, ovs) {
  if (ovs === null) return [];
  return ovs
    .filter((ov) => ov.length > here.length && here.every((k, i) => equal(k, ov[i])))
    .map((ov) => ov.slice(here.length));
}

// `doc` with `value` set at the ground key `path`, built back up from the replaced leaf.
function setAtPath(doc, path, value) {
  let out = value;
  for (let i = path.length - 1; i >= 0; i -= 1) {
    const at = baseAt(doc, path.slice(0, i));
    const pairs = isObject(at) ? at.entries().filter(([k]) => !equal(k, path[i])) : [];
    pairs.push([path[i], out]);
    out = objectOf(pairs);
  }
  return out;
}

// The base document's value at the relative `path`, or undefined.
function baseAt(base, path) {
  let cur = base;
  for (const k of path) {
    if (cur === undefined) return undefined;
    cur = baseStep(cur, k);
  }
  return cur;
}

// `value` with each replacement below its node standing at its own path, read from the base document.
function applyOverrides(value, base, rels) {
  let out = value;
  for (const rel of rels) {
    const mock = baseAt(base, rel);
    if (mock === undefined) continue;
    if (out === undefined || isObject(out)) out = setAtPath(out, rel, mock);
  }
  return out;
}

/**
 * The document of the tree node `node` at key path `here` with the base document `base` at its path merged under
 * it, or undefined: a rule node's value whole (the base at a rule's path is no part of it), else an object of every
 * child's document and the base keys no child answers for. A base document that is no object stands only where no
 * child defines anything. A replaced node answers with the replacement alone.
 */
function documentOf(node, base, ctx, here, ovs) {
  if (shadowed(here, ovs)) return base;
  if (node.rules !== null) {
    const rels = relsBelow(here, ovs);
    const value = ruleDocument(node.rules, ctx);
    return rels.length > 0 ? applyOverrides(value, base, rels) : value;
  }
  const byKey = new Map();
  if (isObject(base)) for (const pair of base.entries()) byKey.set(keyOf(pair[0]), pair);
  let defined = false;
  for (const child of node.children.values()) {
    const baseChild = base === undefined ? undefined : baseStep(base, child.key);
    const childHere = [...here, child.key];
    const doc = shadowed(childHere, ovs) ? baseChild : documentOf(child, baseChild, ctx, childHere, ovs);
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
  return documentOf(node, undefined, ctx, [], null);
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
function* iterateNode(node, base, path, idx, env, here, ovs) {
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
    yield* walk(path, idx + 1, entry.child, entry.base, env.bind(name, entry.key), [...here, entry.key], ovs);
  }
}

// One ground segment of an object rule node: the rule set's value at that key, checked against a child document of
// the same key (the two are one key of one object, so different values are OPA's conflict), else the child itself.
function* walkObjectKey(node, base, path, idx, env, here, ovs) {
  for (const [key, e] of evaluate(path[idx], env)) {
    const childHere = [...here, key];
    const baseChild = base === undefined ? undefined : baseStep(base, key);
    if (shadowed(childHere, ovs)) {
      yield* walkWithStep(baseChild, path, idx + 1, e, baseStep);
      continue;
    }
    const hit = objectLookup(node.rules, key, e.ctx);
    const child = node.children.get(writtenKey(key));
    if (hit === undefined) {
      yield* walk(path, idx + 1, child, baseChild, e, childHere, ovs);
      continue;
    }
    const rels = relsBelow(childHere, ovs);
    const childDoc = child === undefined
      ? undefined
      : documentOf(child, rels.length > 0 ? baseChild : undefined, e.ctx, childHere, ovs);
    const hitDoc = rels.length > 0 ? applyOverrides(hit, baseChild, rels) : hit;
    if (childDoc !== undefined && !equal(hitDoc, childDoc)) throw regoError(CODES.evalConflict, CONFLICT_MSG);
    yield* walkWithStep(hitDoc, path, idx + 1, e, valueStep);
  }
}

// A node holding rules: an object rule set answers one ground key by its lookup; any other node, and an object node
// whose next segment is a variable or no segment at all, answers with its whole value, and the ref walks on in it.
function* walkRuleNode(node, base, path, idx, env, here, ovs) {
  const seg = path[idx];
  const open = seg !== undefined && seg.kind === 'Var' && !env.isBound(seg.name);
  if (node.rules.kind === 'object' && seg !== undefined && !open) {
    yield* walkObjectKey(node, base, path, idx, env, here, ovs);
    return;
  }
  const rels = relsBelow(here, ovs);
  const raw = ruleDocument(node.rules, env.ctx);
  const value = rels.length > 0 ? applyOverrides(raw, base, rels) : raw;
  if (value !== undefined) yield* walkWithStep(value, path, idx, env, valueStep);
}

// The ref `path` from its `idx`-th segment on, over the tree node `node` at key path `here` and the base document
// `base` at that path. A replaced node reads only the replacement.
function* walk(path, idx, node, base, env, here, ovs) {
  if (shadowed(here, ovs)) {
    yield* walkWithStep(base, path, idx, env, baseStep);
    return;
  }
  if (node === undefined) {
    yield* walkWithStep(base, path, idx, env, baseStep);
    return;
  }
  if (node.rules !== null) {
    yield* walkRuleNode(node, base, path, idx, env, here, ovs);
    return;
  }
  if (idx === path.length) {
    yield [documentOf(node, base, env.ctx, here, ovs), env];
    return;
  }
  const seg = path[idx];
  if (seg.kind === 'Var' && !env.isBound(seg.name)) {
    yield* iterateNode(node, base, path, idx, env, here, ovs);
    return;
  }
  for (const [key, e] of evaluate(seg, env)) {
    const child = node.children.get(writtenKey(key));
    const baseChild = base === undefined ? undefined : baseStep(base, key);
    yield* walk(path, idx + 1, child, baseChild, e, [...here, key], ovs);
  }
}

// A ref into `data` (no local of that name) is walked over the rule tree here; every other ref is the core's.
intercept('node', 'Ref', (ref, env, next) => {
  if (ref.head.kind !== 'Var' || ref.head.name !== 'data' || env.isBound('data')) return next();
  return walk(ref.path, 0, env.ctx.program.tree, env.ctx.data, env, [], env.ctx.overrides ?? null);
});

// A literal with `with` modifiers, as the core evaluates it (its first modifier), with a replaced `data` path
// recorded in the derived context's overrides so the walk above can shadow the rules there.
function* withReplaced(literal, env) {
  const { target, value } = literal.with[0];
  const path = target.path.map((s) => (s.kind === 'Scalar' ? s.value : undefined));
  const onData = target.head.name === 'data';
  if (path.includes(undefined) || (!onData && target.head.name !== 'input')) return;
  for (const [v, e2] of evaluate(value, env)) {
    const ctx = onData
      ? env.ctx.derive({ data: setAtPath(env.ctx.data, path, v), overrides: [...(env.ctx.overrides ?? []), path] })
      : env.ctx.derive({ input: setAtPath(env.ctx.input, path, v) });
    for (const e3 of evalLiteral({ ...literal, with: [] }, e2.withContext(ctx))) yield e3.withContext(env.ctx);
  }
}

intercept('literal', 'With', (literal, env) => withReplaced(literal, env));
