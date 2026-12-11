// Which registry entries are real (DESIGN.md "The registry"). The seed registers a stub, an arrow function named
// `stub`, for everything a leaf will own, and the evaluation core answers for an unlanded leaf in its own reduced way.
// The readers here answer an entry only once its leaf has landed, so core/dispatch.js, core/rule-cache.js and
// core/compile.js hand work to a leaf exactly from then on.

import { builtinOf, matchOf, nodeOf, registryEntries, ruleOf, specialOf } from './registry.js';

const runner = (entry) => (typeof entry === 'function' ? entry : entry.fn ?? entry.relation);

function real(entry) {
  return entry === undefined || runner(entry)?.name === 'stub' ? undefined : entry;
}

/** The evaluator of the AST kind `kind`, or undefined while its leaf has not landed. */
export const landedNode = (kind) => real(nodeOf(kind));

/** The matcher of the term kind `kind`, or undefined while its leaf has not landed. */
export const landedMatch = (kind) => real(matchOf(kind));

/** The special evaluator of the builtin `name`, or undefined while its leaf has not landed. */
export const landedSpecial = (name) => real(specialOf(name));

/** The implementation of the builtin `name`, or undefined while its leaf has not landed. */
export const landedBuiltin = (name) => real(builtinOf(name));

/** The function `part` (value, lookup, call, values) of the rule kind `kind`, or undefined while it has none. */
export const landedRule = (kind, part) => real(ruleOf(kind))?.[part];

/**
 * What landed leaves do to a parsed program before its names are resolved: the `prepare(program)` member of any
 * registry entry that has one (a local declared in a nested body is renamed apart, a misplaced pattern refused).
 */
export function preparations() {
  return registryEntries().map(([, , entry]) => entry.prepare).filter((prepare) => prepare !== undefined);
}
