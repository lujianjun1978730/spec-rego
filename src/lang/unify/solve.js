// L013-unify: the pair solver (unify.js): pairs are stepped in order, a pair of two unbound sides waits until
// another pair binds one, and a composite being built from fresh variables waits for its parts. A ref's
// branches are judged together: a rule ref whose branches all mismatch is the match error, a base ref's
// mismatch a plain failure.

import { arrayOf, isSet, objectOf, setOf } from '../../core/value.js';
import { bindOrigin, originOf } from './origins.js';
import { isMatchError, matchError, mismatch, pairOf, termSide, termVsTerm, valueSide, valueVsTerm, valueVsValue, varVsTerm } from './pairs.js';

// A side resolved under `env`: a bound variable and a scalar are their value; an unbound variable is {name}.
function resolve(side, env) {
  if (side.value !== undefined || side.term === undefined) return side;
  const term = side.term;
  if (term.kind === 'Scalar') return valueSide(term.value);
  if (term.kind === 'Var') {
    const bound = env.lookup(term.name);
    return bound === undefined ? { name: term.name } : { value: bound, origin: originOf(env, term.name) };
  }
  return side;
}

const isVarSide = (side) => side.name !== undefined;
const isValueSide = (side) => side.value !== undefined;

function construct(build, env) {
  const { kind, parts } = build;
  if (kind === 'ArrayTerm') return arrayOf(parts.map((name) => env.lookup(name)));
  if (kind === 'SetTerm') return setOf(parts.map((name) => env.lookup(name)));
  return objectOf(parts.map(([k, name]) => [k, env.lookup(name)]));
}

function buildReady(build, env) {
  const names = build.kind === 'ObjectTerm' ? build.parts.map(([, name]) => name) : build.parts;
  return names.every((name) => env.lookup(name) !== undefined);
}

// A variable side against a value side: bind, unless the pair is strict and the value is the empty set.
function* varVsValue(name, side, pair, env, ctx) {
  if (pair.mode === 'strict' && isSet(side.value) && side.value.size === 0) mismatch(ctx);
  else yield { env: bindOrigin(env, name, side.value, side.origin === 'base' ? 'base' : 'value'), pairs: [] };
}

// One step of a pair: the {env, pairs} outcomes it can take now (none, when it must wait or cannot hold).
function* step(pair, env, ctx) {
  if (pair.build !== undefined) {
    if (buildReady(pair.build, env)) {
      const origin = pair.build.kind === 'SetTerm' ? 'term' : 'value';
      yield { env: bindOrigin(env, pair.build.name, construct(pair.build, env), origin), pairs: [] };
    }
    return;
  }
  const a = resolve(pair.a, env);
  const b = resolve(pair.b, env);
  yield* stepSides(a, b, pair, env, ctx);
}

function* stepSides(a, b, pair, env, ctx) {
  if (isValueSide(a) || isValueSide(b)) {
    yield* stepWithValue(a, b, pair, env, ctx);
  } else if (isVarSide(a) && b.term !== undefined) {
    yield* varVsTerm(a.name, b.term, env);
  } else if (a.term !== undefined && isVarSide(b)) {
    yield* varVsTerm(b.name, a.term, env);
  } else if (a.term !== undefined && b.term !== undefined) {
    yield* termVsTerm(a.term, b.term, pair, env, ctx);
  }
}

function* stepWithValue(a, b, pair, env, ctx) {
  if (isValueSide(a) && isValueSide(b)) {
    yield* valueVsValue(a.value, b.value, pair.mode === 'strict' ? 'strict' : 'value', env, ctx, a.origin ?? 'value', b.origin ?? 'value');
  } else if (isVarSide(a) && isValueSide(b)) {
    yield* varVsValue(a.name, b, pair, env, ctx);
  } else if (isValueSide(a) && isVarSide(b)) {
    yield* varVsValue(b.name, a, pair, env, ctx);
  } else if (isValueSide(a) && b.term !== undefined) {
    yield* valueVsTerm(a.value, b.term, pair.mode, env, ctx, a.origin ?? 'value');
  } else if (a.term !== undefined && isValueSide(b)) {
    yield* valueVsTerm(b.value, a.term, pair.mode, env, ctx, b.origin ?? 'value');
  }
}

// A pair waits when both sides are unbound variables, or a composite still being built from unbound parts.
function waits(pair, env) {
  if (pair.build !== undefined) return !buildReady(pair.build, env);
  const a = resolve(pair.a, env);
  const b = resolve(pair.b, env);
  return isVarSide(a) && isVarSide(b);
}

// Solve on from an outcome: its pairs ahead of `rest`, or its ref branches each solved against `rest` — a
// virtual ref whose branches all mismatch is the match error, a base ref's mismatch a plain failure.
function* solveOutcome(outcome, rest, waiting, ctx) {
  if (outcome.refBranches === undefined) {
    yield* solve([...outcome.pairs, ...rest], waiting, outcome.env, ctx);
    return;
  }
  let matched = false;
  let plainFail = false;
  let matchErr = false;
  for (const branch of outcome.refBranches) {
    if (branch.matchErr) {
      matchErr = true;
      continue;
    }
    if (branch.plainFail) {
      plainFail = true;
      continue;
    }
    let yielded = false;
    let branchErr = false;
    try {
      for (const e of solveOutcome(branch, rest, waiting, ctx)) {
        yielded = true;
        matched = true;
        yield e;
      }
    } catch (error) {
      if (!isMatchError(error)) throw error;
      matchErr = true;
      branchErr = true;
    }
    if (!yielded && !branchErr) plainFail = true;
  }
  if (outcome.virtual && matchErr && !matched && !plainFail) throw matchError();
}

function* solve(pairs, waiting, env, ctx) {
  if (pairs.length === 0) {
    if (waiting.length === 0) {
      yield env;
      return;
    }
    for (let i = 0; i < waiting.length; i++) {
      let progressed = false;
      for (const outcome of step(waiting[i], env, ctx)) {
        progressed = true;
        yield* solveOutcome(outcome, [], waiting.filter((_, j) => j !== i), ctx);
      }
      if (progressed) return;
    }
    return;
  }
  const [pair, ...rest] = pairs;
  let any = false;
  for (const outcome of step(pair, env, ctx)) {
    any = true;
    yield* solveOutcome(outcome, rest, waiting, ctx);
  }
  if (!any && waits(pair, env)) yield* solve(rest, [...waiting, pair], env, ctx);
}

/** unifyTerms(a, b, env): the envs under which the terms `a` and `b` are equal. */
export function unifyTerms(a, b, env) {
  return solve([pairOf(termSide(a), termSide(b), 'term', { top: true })], [], env, { match: false });
}

/** matchComposite(term, value, env): the envs under which `term` matches the known `value` (destructuring). */
export function* matchComposite(term, value, env) {
  yield* solve([pairOf(termSide(term), valueSide(value), 'value')], [], env, { match: true });
}
