// A second reading for a compile check that does not know a construct (DESIGN.md "Compile stages"). The core a leaf
// lands over may run OPA's later checks (safety, types, refs) itself, inside its own stage, written before the leaf's
// construct existed there: it then refuses programs OPA accepts. A leaf registers how its construct is spelled in
// terms such a check does know (`spelling`): a unification of two patterns as the pairs it comes down to, a rule
// head's ref as one more literal of the body, as OPA itself rewrites both before it checks. When the check refuses
// a program, the leaf's review (core/compile.js onStageError) asks `acceptsRespelled`: the checks run again over a
// copy of the program with every registered spelling applied, and the refusal stands only if they refuse that too.

import { onStageError } from './compile.js';
import { compileErrors } from './errors.js';
import { isNumber, isObject, isSet } from './value.js';

const spellers = [];

/** Registers `spell(program)`, which rewrites the copy `program` ({modules, query}, with the rule `tree`) in place. */
export function spelling(spell) {
  spellers.push(spell);
}

/** A copy of a part of the program: arrays and the plain objects of the AST anew, the values they hold as they are. */
export function copyOf(value) {
  if (Array.isArray(value)) return value.map(copyOf);
  if (value === null || typeof value !== 'object' || isNumber(value) || isObject(value) || isSet(value)) return value;
  return Object.fromEntries(Object.entries(value).map(([field, v]) => [field, copyOf(v)]));
}

/**
 * Whether the checks `checks` accept `program` respelled. Each is `check(modules, tree, query, errors)` and pushes
 * {code, message} errors. The first is the check that refused: false when it refuses the respelled program too.
 * The others are the checks its refusal cut short: their errors, if any, are thrown in its place.
 */
export function acceptsRespelled(program, checks) {
  const copy = { modules: copyOf(program.modules), query: copyOf(program.query), tree: program.tree };
  for (const spell of spellers) spell(copy);
  for (const [i, check] of checks.entries()) {
    const errors = [];
    check(copy.modules, program.tree, copy.query, errors);
    if (errors.length > 0 && i === 0) return false;
    if (errors.length > 0) throw compileErrors(errors);
  }
  return true;
}

let provided = null;

/**
 * Hands over the compile's own checks, which core cannot import: `unsafe`, `kinds` and `refs`, each
 * `check(modules, tree, query, errors)`, in the order the compile runs them. Every leaf that registers a spelling
 * hands them over; the first hand-over stands.
 */
export function provideChecks(unsafe, kinds, refs) {
  provided ??= { unsafe, kinds, refs };
}

/** Whether the compile's ref check alone accepts `program` respelled; false while no leaf has handed the checks over. */
export function refsAccepted(program) {
  return provided !== null && acceptsRespelled(program, [provided.refs]);
}

// The review of an unsafe-variable refusal: none of OPA's when the checks accept the respelled program.
onStageError((stage, error, program) => {
  const refused = provided !== null && stage === 'modules' && error?.code === 'rego_unsafe_var_error' && program.tree !== null;
  return refused && acceptsRespelled(program, [provided.unsafe, provided.kinds, provided.refs]);
});
