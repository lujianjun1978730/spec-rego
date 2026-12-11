// L013-unify: Unification `=` and destructuring `:=` (DESIGN.md "Evaluation" and "Where OPA v1.23.0 decides").
// The special `eq` unifies its two terms: unbound variables on either side bind, arrays and objects destructure
// as patterns, and refs and calls on either side are evaluated. A pair of two unbound sides waits until another
// pair binds one (`[x, y] = [y, 1]` binds both); a variable met by a composite term is bound to the composite
// built from fresh variables unified with its elements, so a waiting pair inside it can still bind. Object keys
// are evaluated when their pair is reached (a key variable does not bind by unification) and of two entries
// with one key the last value term stands; a set's elements never bind an unbound variable.
//
// A pair whose sides differ in kind, an array pair of different lengths and an object pair of different key
// sets are OPA's `match error` type error, not a plain failure — except under a ref into the base data or
// input, where the branch simply does not match, and under a rule ref, where the error stands only when every
// branch mismatches. Two empty sets are that error too when their pair is reached by unifying terms, but
// compare equal when reached from a known value (`x = [set()]` holds, `[set()] = [set()]` errors); a ref at
// the top of an `eq` unifies strictly, its value descending pair by pair (`data.p = [x]` errors when `data.p`
// is `[set()]`, `[data.p] = [[set()]]` holds). `match` of array, object and set terms is the same unification
// against a known value without the error, which is what destructuring `:=` uses.
//
// The core this leaf lands over answers `eq` itself (src/eval/eval.js), so this leaf's `eq` stands in front of
// it (core/eval.js intercept), as L012-assign's `assign` does.

import { onStageError } from '../core/compile.js';
import { CODES } from '../core/errors.js';
import { intercept } from '../core/eval.js';
import { defineMatch, defineSpecial } from '../core/registry.js';
import { assignOriginMap, recordOrigins } from './unify/origins.js';
import { acceptsProgram } from './unify/safety.js';
import { matchComposite, unifyTerms } from './unify/solve.js';

function* eq(call, env) {
  if (call.args.length !== 2) return;
  yield* unifyTerms(call.args[0], call.args[1], env);
}

defineSpecial('eq', eq);

const isEq = (term) => term.kind === 'Call' && term.target?.kind === 'builtin' && term.target.name === 'eq';
const isAssign = (term) => term.kind === 'Call' && term.target?.kind === 'builtin' && term.target.name === 'assign';

// An `assign` binds its pattern's variables straight from its right-hand term: their origins are recorded for
// the mismatch judgement of a later unification (unify/origins.js).
function* assignOrigins(call, env, next) {
  const bound = assignOriginMap(call.args[0], call.args[1], env);
  for (const e of next()) {
    recordOrigins(e, bound);
    yield e;
  }
}

intercept('literal', 'Expr', (literal, env, next) => {
  if (isEq(literal.term)) return eq(literal.term, env);
  if (isAssign(literal.term)) return assignOrigins(literal.term, env, next);
  return next();
});

intercept('node', 'Call', (call, env, next) => {
  if (!isEq(call)) return next();
  return (function* unified() {
    for (const e of eq(call, env)) yield [true, e];
  })();
});

defineMatch('ArrayTerm', matchComposite);
defineMatch('ObjectTerm', matchComposite);
intercept('match', 'ArrayTerm', (term, value, env) => matchComposite(term, value, env));
intercept('match', 'ObjectTerm', (term, value, env) => matchComposite(term, value, env));
intercept('match', 'SetTerm', (term, value, env) => matchComposite(term, value, env));

// OPA's safety judges an `eq` by the pairs it unifies (`{"a": x, "b": 1} = {"a": 1, "b": y}` is safe), which
// the seed's modules-stage check does not: a refusal of its unsafe-variable check is reviewed against OPA's
// rule (unify/safety.js).
onStageError((name, error, program) => name === 'modules' && error?.code === CODES.unsafeVar && acceptsProgram(program));
