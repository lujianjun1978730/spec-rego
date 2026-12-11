// The tree of a program's rules (DESIGN.md "Rules and documents"), as read outside the compiler.

import { compare, isNumber, keyOf } from './value.js';

/** The child of `node` at `key`, a number by its text as written, or undefined. */
export const childOf = (node, key) => node?.children.get(isNumber(key) ? `n:${key.text}` : keyOf(key));

/** The node of `tree` at `path`, an array of keys, or undefined. */
export const nodeAt = (tree, path) => path.reduce(childOf, tree);

/**
 * Puts the children of every node of `tree` in the order of their keys, the order OPA reads a package's documents in,
 * so that the first of several errors is its own.
 */
export function sortTree(tree) {
  const nodes = [tree];
  for (const node of nodes) {
    const children = [...node.children].sort(([, a], [, b]) => compare(a.key, b.key));
    node.children = new Map(children);
    nodes.push(...node.children.values());
  }
}
