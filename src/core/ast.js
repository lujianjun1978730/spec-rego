// Walking the AST (DESIGN.md "The AST"): which fields of each kind of node hold further nodes, and how a node is
// rebuilt with those changed. A pass over programs names the kinds it treats specially and leaves the rest to these.

const RULE = ['args', 'ref', 'key', 'value', 'body', 'else'];

const CHILDREN = {
  complete: RULE,
  set: RULE,
  object: RULE,
  function: RULE,
  ref: RULE,
  Ref: ['head', 'path'],
  Call: ['fn', 'args'],
  ArrayTerm: ['items'],
  SetTerm: ['items'],
  ObjectTerm: ['entries'],
  ArrayCompr: ['term', 'body'],
  SetCompr: ['term', 'body'],
  ObjectCompr: ['key', 'value', 'body'],
  Template: ['parts'],
  Expr: ['term'],
  Some: ['vars'],
  SomeIn: ['key', 'value', 'domain'],
  Every: ['key', 'value', 'domain', 'body'],
  And: ['left', 'right'],
  Or: ['left', 'right'],
};

function changed(child, change) {
  if (Array.isArray(child)) return child.map((c) => changed(c, change));
  return child === null || typeof child !== 'object' ? child : change(child);
}

/** `node` with each node directly under it replaced by `change(child)`, a literal's `with` modifiers included. */
export function mapChildren(node, change) {
  const out = { ...node };
  for (const field of CHILDREN[node.kind] ?? []) out[field] = changed(node[field], change);
  if (node.with?.length > 0) {
    out.with = node.with.map(({ target, value }) => ({ target: change(target), value: change(value) }));
  }
  return out;
}

/** `nodes` with every ref in them, at any depth, replaced by `change(ref)`, the refs inside a ref first. */
export function mapRefs(nodes, change) {
  const visit = (node) => {
    const mapped = mapChildren(node, visit);
    return node.kind === 'Ref' ? change(mapped) : mapped;
  };
  return nodes.map(visit);
}

/** The variables the pattern `term` gives values to: itself, or those of an array's items and an object's values. */
export function patternNames(term) {
  if (term.kind === 'Var') return [term.name];
  if (term.kind === 'ArrayTerm') return term.items.flatMap(patternNames);
  return term.kind === 'ObjectTerm' ? term.entries.flatMap(([, value]) => patternNames(value)) : [];
}
