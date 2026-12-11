// The paths of refs and rules as a parsed program writes them, for what a leaf settles before names are resolved.

import { equal } from './value.js';

/** The key of each of `terms`, undefined for one that is not a constant. */
export const keysOf = (terms) => terms.map((term) => (term.kind === 'Scalar' ? term.value : undefined));

/** Whether `path` begins with the keys of `start`, all of them known. */
export const startsWith = (path, start) => (
  start.every((key, i) => key !== undefined && path[i] !== undefined && equal(key, path[i])));

/** Every rule of `program` with its path under `data`, as [path, rule]. */
export function ruleEntries(program) {
  return program.modules.flatMap((module) => module.rules.map((rule) => (
    [[...keysOf(module.package.path), rule.ref.head.name, ...keysOf(rule.ref.path)], rule])));
}
