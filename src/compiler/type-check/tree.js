// The type tree of L035-type-check: where rule and builtin types live, how a ref's type is read from it, and
// how a ref is checked against it. The semantics follow OPA v1.23.0's v1/ast/env.go and the refChecker of
// v1/ast/check.go (Apache-2.0, Copyright The OPA Authors); the code is this leaf's own.
//
// A tree node is {key, value, children}: `key` the segment value it stands for (a string for a variable or
// builtin name at the root), `value` its type or null, `children` a Map from segment key to node. A segment
// key is `v:<name>` for the head variable, else the value's canonical key. The environment `env` answers
// layers (trees, innermost last), varType/setVar, termType, and refError(message) to record a ref error.

import { catalogueEntry, catalogueNames } from '../../core/catalogue.js';
import { isNumber, keyOf } from '../../core/value.js';
import { refText } from './text.js';
import {
  A, S, functionType, isEmptyCollection, keysOf, objectType, or, selectConst, typeOfValue, valuesOf,
} from './types.js';
import { fromCore, mergeTypes, selectRef, unifies } from './types-ops.js';
import { unify1 } from './unify.js';

const FALLBACK = Symbol('fallback');

function makeNode(key) {
  return { key, value: null, children: new Map() };
}

const headKey = (name) => `v:${name}`;
const segKey = (seg) => (seg.kind === 'Scalar' ? keyOf(seg.value) : null);

function childOrNew(node, key, segValue) {
  let child = node.children.get(key);
  if (child === undefined) {
    child = makeNode(segValue);
    node.children.set(key, child);
  }
  return child;
}

/** A fresh type tree holding every catalogue builtin's declaration type. */
export function buildTree() {
  const root = makeNode(null);
  for (const name of catalogueNames()) {
    const parts = name.split('.');
    let node = childOrNew(root, headKey(parts[0]), parts[0]);
    for (const part of parts.slice(1)) node = childOrNew(node, keyOf(part), part);
    const decl = catalogueEntry(name).decl;
    node.value = functionType(decl.args.map(fromCore), fromCore(decl.result));
  }
  return root;
}

/** Sets the type at `keys` (segment keys) in `tree` to `tpe`, replacing what stands there. */
export function putPath(tree, keys, tpe) {
  let node = tree;
  for (const k of keys) node = childOrNew(node, k, null);
  node.value = tpe;
}

function insertIntoObject(obj, values, tpe) {
  const key = typeOfValue(values[0]);
  const inner = values.length === 1 ? tpe : insertIntoObject(objectType([], null), values.slice(1), tpe);
  const dyn = obj.dynamic === null
    ? { key, value: inner }
    : { key: or(obj.dynamic.key, key), value: or(obj.dynamic.value, inner) };
  return objectType(obj.static, dyn);
}

function leafsOf(node, prefix, out) {
  for (const child of node.children.values()) {
    if (child.value !== null) out.push({ values: [...prefix, child.key], tpe: child.value });
    else leafsOf(child, [...prefix, child.key], out);
  }
}

/**
 * Inserts type `tpe` at the ground path `values` (segment values under `data`) in `tree`, merging with what
 * stands there and into object types along the path (OPA's typeTreeNode.Insert).
 */
export function insertPath(tree, values, tpe) {
  let node = tree;
  const keys = [headKey('data'), ...values.map(keyOf)];
  for (let i = 0; i < keys.length; i++) {
    const child = childOrNew(node, keys[i], i === 0 ? 'data' : values[i - 1]);
    if (child.value !== null && child.value.kind === 'object' && i + 1 < keys.length) {
      child.value = insertIntoObject(child.value, values.slice(i), tpe);
    }
    node = child;
  }
  node.value = mergeTypes(node.value, tpe);
  if (tpe.kind === 'object' && node.children.size > 0 && node.value !== null && node.value.kind === 'object') {
    const leafs = [];
    leafsOf(node, [], leafs);
    for (const leaf of leafs) node.value = insertIntoObject(node.value, leaf.values, leaf.tpe);
  }
}

/** The type of the document at `node`: its own type, or an object of its children's extents. */
export function extent(node) {
  if (node.value !== null) return node.value;
  const props = [];
  for (const child of node.children.values()) {
    const k = child.key;
    if (typeof k === 'string' || isNumber(k) || k === true || k === false) {
      props.push({ key: k, value: extent(child) });
    }
  }
  return objectType(props, { key: S, value: A });
}

function getRefRec(env, node, segs, idx) {
  if (idx === segs.length) return extent(node);
  const seg = segs[idx];
  if (node.value !== null) {
    if (node.children.size > 0) {
      const k = segKey(seg);
      const child = k === null ? undefined : node.children.get(k);
      if (child !== undefined) return getRefRec(env, child, segs, idx + 1);
    }
    return selectRef(node.value, segs.slice(idx));
  }
  if (seg.kind !== 'Scalar') return selectRef(extent(node), segs.slice(idx));
  const child = node.children.get(keyOf(seg.value));
  return child === undefined ? FALLBACK : getRefRec(env, child, segs, idx + 1);
}

/** The type of the value ref `ref` (head a variable) refers to in `env`, or null when it cannot be typed. */
export function getByRef(env, ref) {
  const head = ref.head.name;
  const varTpe = env.varType(head);
  if (varTpe !== null) return selectRef(varTpe, ref.path);
  for (let i = env.layers.length - 1; i >= 0; i--) {
    const node = env.layers[i].children.get(headKey(head));
    if (node === undefined) continue;
    const got = getRefRec(env, node, ref.path, 0);
    if (got !== FALLBACK) return got;
  }
  return head === 'data' || head === 'input' ? A : null;
}

function invalidRef(env, refStr) {
  env.refError(`undefined ref: ${refStr}`);
}

function unsupportedRef(env, refStr, tpe) {
  if (tpe !== null && tpe.kind === 'function') env.refError(`function ${refStr} used as reference, not called`);
  else invalidRef(env, refStr);
}

/**
 * Checks the segments `segs` from `idx` against type `tpe` (OPA's checkRefLeaf), recording at most one error
 * through env.refError and typing variable segments into the environment.
 */
function emptyLeaf(env, tpe, seg, refStr) {
  if (seg.kind === 'Scalar') {
    invalidRef(env, refStr);
    return;
  }
  if (seg.kind !== 'Var') return;
  const exist = env.varType(seg.name);
  if (exist === null) {
    env.setVar(seg.name, A);
    return;
  }
  const keys = keysOf(tpe);
  if (keys !== null && !unifies(exist, keys)) invalidRef(env, refStr);
}

function varLeaf(env, tpe, keys, seg, segs, idx, refStr) {
  const exist = env.varType(seg.name);
  if (exist !== null) {
    if (!unifies(exist, keys)) invalidRef(env, refStr);
  } else env.setVar(seg.name, keys);
  checkRefLeaf(env, valuesOf(tpe), segs, idx + 1, refStr);
}

function termLeaf(env, tpe, keys, seg, segs, idx, refStr) {
  if (seg.kind === 'ArrayTerm' || seg.kind === 'ObjectTerm' || seg.kind === 'SetTerm') {
    if (!unify1(env, seg, keys, false)) invalidRef(env, refStr);
    else checkRefLeaf(env, valuesOf(tpe), segs, idx + 1, refStr);
    return;
  }
  if (seg.kind === 'Template' || seg.kind.endsWith('Compr')) {
    invalidRef(env, refStr);
    return;
  }
  const exist = env.termType(seg);
  if (exist !== null && !unifies(exist, keys)) invalidRef(env, refStr);
  else checkRefLeaf(env, valuesOf(tpe), segs, idx + 1, refStr);
}

/**
 * Checks the segments `segs` from `idx` against type `tpe` (OPA's checkRefLeaf), recording at most one error
 * through env.refError and typing variable segments into the environment.
 */
export function checkRefLeaf(env, tpe, segs, idx, refStr) {
  if (idx === segs.length) return;
  const seg = segs[idx];
  if (isEmptyCollection(tpe)) {
    emptyLeaf(env, tpe, seg, refStr);
    return;
  }
  const keys = keysOf(tpe);
  if (keys === null) {
    unsupportedRef(env, refStr, tpe);
    return;
  }
  if (seg.kind === 'Var') {
    varLeaf(env, tpe, keys, seg, segs, idx, refStr);
    return;
  }
  if (seg.kind === 'Scalar') {
    const child = selectConst(tpe, seg.value);
    if (child === null) invalidRef(env, refStr);
    else checkRefLeaf(env, child, segs, idx + 1, refStr);
    return;
  }
  termLeaf(env, tpe, keys, seg, segs, idx, refStr);
}

function walkLayer(env, layerIdx, node, segs, idx, refStr, isRootDoc) {
  if (idx === segs.length) return;
  const seg = segs[idx];
  if (idx === 1 || idx === 2) {
    const ok = seg.kind === 'Var' || (seg.kind === 'Scalar' && typeof seg.value === 'string');
    if (!ok) {
      invalidRef(env, refStr);
      return;
    }
  }
  if (seg.kind === 'Var' && idx !== 0) {
    const tpe = keysOf(extent(node));
    const exist = env.varType(seg.name);
    if (exist !== null) {
      if (!unifies(tpe, exist)) {
        invalidRef(env, refStr);
        return;
      }
    } else env.setVar(seg.name, tpe);
  }
  const k = idx === 0 ? headKey(seg.name) : segKey(seg);
  const child = k === null ? undefined : node.children.get(k);
  if (child === undefined) {
    if (layerIdx > 0) {
      walkLayer(env, layerIdx - 1, env.layers[layerIdx - 1], segs, 0, refStr, isRootDoc);
    } else if (isRootDoc) {
      if (idx === 0) checkRefLeaf(env, A, segs, 1, refStr);
    } else {
      checkRefLeaf(env, A, segs, 0, refStr);
    }
    return;
  }
  if (child.value !== null) {
    checkRefLeaf(env, child.value, segs, idx + 1, refStr);
    return;
  }
  walkLayer(env, layerIdx, child, segs, idx + 1, refStr, isRootDoc);
}

/**
 * Checks ref `ref` (head a variable) in `env`: a ref naming a function is an error, and every segment must
 * select from the type before it. At most one error is recorded, through env.refError.
 */
export function checkRef(env, ref) {
  const refStr = refText(ref);
  const tpe = getByRef(env, ref);
  if (tpe !== null && tpe.kind === 'function') {
    env.refError(`function ${refStr} used as reference, not called`);
    return;
  }
  const head = ref.head.name;
  const varTpe = env.varType(head);
  if (varTpe !== null) {
    checkRefLeaf(env, varTpe, ref.path, 0, refStr);
    return;
  }
  const segs = [ref.head, ...ref.path];
  const isRootDoc = head === 'data' || head === 'input';
  walkLayer(env, env.layers.length - 1, env.layers[env.layers.length - 1], segs, 0, refStr, isRootDoc);
}
