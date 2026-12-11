// Walks over the AST by shape (DESIGN.md "The AST"), for the code that meets node kinds of every leaf: a compile
// stage, a rewrite, a check. A node is an object with a string `kind`; its children are the nodes among its fields,
// inside their arrays (an ObjectTerm's entries are arrays of two) and inside a literal's `with` entries
// ({target, value}). A Call's `target` is the compiler's record, never a child.

const isNode = (v) => v !== null && typeof v === 'object' && typeof v.kind === 'string';
const isModifier = (v) => v !== null && typeof v === 'object' && !isNode(v) && isNode(v.target) && v.value !== undefined;
const isRecord = (node, field) => field === 'target' && node.kind === 'Call';

// `value` (a field's value, or an element of one) with every node in it replaced by `fn`'s answer for it.
function mapped(value, fn) {
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) value[i] = mapped(value[i], fn);
    return value;
  }
  if (isNode(value)) return fn(value);
  if (isModifier(value)) {
    value.target = fn(value.target);
    value.value = mapped(value.value, fn);
  }
  return value;
}

/** Replaces each child of `node` by `fn(child)`, in place. */
export function rewriteChildren(node, fn) {
  for (const field of Object.keys(node)) if (!isRecord(node, field)) node[field] = mapped(node[field], fn);
}

/** The nodes directly under `node`, in the order of its fields. */
export function children(node) {
  const out = [];
  rewriteChildren(node, (child) => {
    out.push(child);
    return child;
  });
  return out;
}

/** Calls `visit(node)` on every node of `roots` (an array of nodes) and under them; a false answer skips a node's children. */
export function walk(roots, visit) {
  for (const node of roots) if (visit(node) !== false) walk(children(node), visit);
}

/** A copy of `value` (a node, an array of nodes, or a record of them) that shares no node with it. */
export function clone(value) {
  if (Array.isArray(value)) return value.map(clone);
  const plain = value !== null && typeof value === 'object' && (isNode(value) || isModifier(value) || value.ref !== undefined);
  return plain ? Object.fromEntries(Object.entries(value).map(([field, v]) => [field, clone(v)])) : value;
}
