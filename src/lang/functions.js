// L011-functions: functions (DESIGN.md "Rules and documents"). `f(x) := y if …`, `f(x) if …`, several definitions,
// arguments matched as patterns, the output argument, the conflict error.
//
// A call evaluates its arguments, then every definition in the order the rule tree holds it: a definition whose
// argument patterns match the argument values and whose body holds contributes its head value once per body
// environment (`true` for a definition with no head value). The definitions must agree on one value, equality by
// value with the first spelling standing; disagreement is OPA's eval_conflict_error. No definition answering is
// undefined, or the function's default when it has one (L008-default). A call with one argument more than the
// function's arity unifies that output argument with the value and answers `true`.

import { agreedValue, anyValue, defaultValue, definitionValues } from '../core/definitions.js';
import { Env } from '../core/env.js';
import { CODES, regoError } from '../core/errors.js';
import { evaluate, intercept, match } from '../core/eval.js';
import { defineRule } from '../core/registry.js';
import { nodeAt } from '../core/rule-tree.js';
import { refPathText } from '../core/text.js';

// The envs under which the argument patterns `patterns` match the argument values `values`.
function* matchArgs(patterns, values, env, index) {
  if (index === patterns.length) {
    yield env;
    return;
  }
  for (const e of match(patterns[index], values[index], env)) yield* matchArgs(patterns, values, e, index + 1);
}

// The values one definition gives on the argument values `args`.
function* valuesOf(rule, args, ctx) {
  for (const env of matchArgs(rule.args ?? [], args, Env.of(ctx), 0)) {
    yield* definitionValues(rule, env, args, anyValue);
  }
}

// Calls under way in a context, so a function that calls itself without end is OPA's recursion error rather than
// the stack's. The compiler refuses a plainly recursive function; a cycle through a document it cannot see is
// caught here.
const depths = new WeakMap();

/** callFunction(ruleSet, args, env): every value of the function `ruleSet` on the argument values `args`. */
export function callFunction(ruleSet, args, env) {
  const { ctx } = env;
  const depth = (depths.get(ctx) ?? 0) + 1;
  if (depth > 100) throw regoError(CODES.recursion, `function ${refPathText(ruleSet.path)} is recursive`);
  depths.set(ctx, depth);
  try {
    const what = `function ${refPathText(ruleSet.path)} produced conflicting values for the same inputs`;
    const value = agreedValue(ruleSet, what, ctx, (rule) => valuesOf(rule, args, ctx));
    const answer = value === undefined ? defaultValue(ruleSet, ctx) : value;
    return answer === undefined ? [] : [answer];
  } finally {
    depths.set(ctx, depth - 1);
  }
}

// Every combination of the argument terms' values, left to right.
function* argumentValues(terms, env, index, acc) {
  if (index === terms.length) {
    yield [acc, env];
    return;
  }
  for (const [value, e] of evaluate(terms[index], env)) {
    yield* argumentValues(terms, e, index + 1, [...acc, value]);
  }
}

function* callValues(call, ruleSet, env) {
  const arity = ruleSet.rules[0]?.args?.length ?? ruleSet.default?.args?.length ?? 0;
  if (call.args.length !== arity && call.args.length !== arity + 1) return;
  const output = call.args.length === arity + 1 ? call.args[arity] : null;
  for (const [args, e] of argumentValues(call.args.slice(0, arity), env, 0, [])) {
    for (const value of callFunction(ruleSet, args, e)) {
      if (output === null) yield [value, e];
      else for (const bound of match(output, value, e)) yield [true, bound];
    }
  }
}

defineRule('function', { call: callFunction });

intercept('node', 'Call', (call, env, next) => {
  if (call.target?.kind !== 'function') return next();
  const ruleSet = nodeAt(env.ctx.program.tree, call.target.path)?.rules;
  return ruleSet ? callValues(call, ruleSet, env) : next();
});
