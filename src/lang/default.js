// L008-default: `default` rules and functions: the value when every definition is undefined. Its row is in DESIGN.md
// "Leaves".
//
// The evaluation core keeps the value of every rule in its Context's cache, undefined for one that no definition gives
// any; this leaf puts the default there instead. A function's default stands behind each call that gives nothing.

import { checkCalls } from '../compiler/modules/calls.js';
import { checkRefs } from '../compiler/modules/refs.js';
import { checkUnsafe } from '../compiler/modules/safety.js';
import { mapRefs } from '../core/ast.js';
import { afterStages, onStageError } from '../core/compile.js';
import { headValues } from '../core/definitions.js';
import { Env } from '../core/env.js';
import { CODES, regoError } from '../core/errors.js';
import { evaluate, intercept, match } from '../core/eval.js';
import { landedRule } from '../core/landed.js';
import { keysOf, ruleEntries, startsWith } from '../core/paths.js';
import { defineRule, nodeOf } from '../core/registry.js';
import { acceptsRespelled, provideChecks, spelling } from '../core/respell.js';
import { nodeAt } from '../core/rule-tree.js';

const COMPOSITE = new Set(['ArrayTerm', 'ObjectTerm', 'SetTerm']);

/** The value of `ruleSet.default`, a constant or a comprehension. */
const valueOf = (ruleSet, ctx) => headValues(ruleSet.default, Env.of(ctx)).next().value;

defineRule('default', { value: valueOf });

const answering = new WeakSet();

// Makes the cache of `ctx` keep a rule's default where the rule has no other value.
function answerDefaults(ctx) {
  const { cache } = ctx;
  if (answering.has(cache)) return;
  answering.add(cache);
  const keep = cache.set.bind(cache);
  cache.set = (ruleSet, value) => {
    const defaulted = value === undefined && ruleSet.kind === 'complete' && ruleSet.default !== null;
    return keep(ruleSet, defaulted ? valueOf(ruleSet, ctx) : value);
  };
}

intercept('node', 'Ref', (ref, env, next) => {
  answerDefaults(env.ctx);
  return next();
});

const constant = (value) => ({ kind: 'Scalar', value, text: '' });

// The [value, env] pairs of `call`, a call of the function `ruleSet`, which has a default.
function* defaultedCall(call, ruleSet, env) {
  const arity = ruleSet.default.args.length;
  if (call.args.length < arity || call.args.length > arity + 1) return;
  const output = call.args[arity];
  for (const [args, e] of evaluate({ kind: 'ArrayTerm', items: call.args.slice(0, arity), text: '' }, env)) {
    const given = [...nodeOf('Call')({ ...call, args: args.map(constant) }, e)].map(([value]) => value);
    for (const value of given.length > 0 ? given : [valueOf(ruleSet, e.ctx)]) {
      if (output === undefined) yield [value, e];
      else for (const bound of match(output, value, e)) yield [true, bound];
    }
  }
}

// Once the leaf that owns functions has landed, it asks for a function's default itself.
intercept('node', 'Call', (call, env, next) => {
  if (call.target?.kind !== 'function' || landedRule('function', 'call') !== undefined) return next();
  const ruleSet = nodeAt(env.ctx.program.tree, call.target.path)?.rules;
  return ruleSet?.default?.args ? defaultedCall(call, ruleSet, env) : next();
});

// A default function holds for any arguments, so each of its own must be a variable, named once.
function checkArgs(rule) {
  const names = new Set();
  for (const arg of rule.args ?? []) {
    if (arg.kind !== 'Var') throw regoError(CODES.parse, 'illegal default rule (arguments must be variables)');
    if (names.has(arg.name)) throw regoError(CODES.parse, `illegal default rule (arguments cannot be repeated ${arg.name})`);
    names.add(arg.name);
  }
}

const defaultsOf = (program) => ruleEntries(program).filter(([, rule]) => rule.default);

/**
 * A ref into a document whose default is composite, `data.auth.result.reason`, is spelled as a ref into the ref of
 * the document: the compiler's check for refs that cannot resolve reads the other definitions alone, and would
 * refuse it when those give scalars.
 */
function refsIntoDefaults(program) {
  const paths = defaultsOf(program).filter(([, rule]) => rule.args === null && COMPOSITE.has(rule.value?.kind)).map(([path]) => path);
  if (paths.length === 0) return;
  const apart = (ref) => {
    const path = ref.head.kind === 'Var' && ref.head.name === 'data' ? keysOf(ref.path) : [];
    const start = paths.find((rulePath) => path.length > rulePath.length && startsWith(path, rulePath));
    return start === undefined ? ref
      : { ...ref, head: { ...ref, path: ref.path.slice(0, start.length) }, path: ref.path.slice(start.length) };
  };
  for (const module of program.modules) module.rules = mapRefs(module.rules, apart);
  program.query = mapRefs(program.query, apart);
}

spelling(refsIntoDefaults);
provideChecks(checkUnsafe, (modules, tree, query, errors) => checkCalls(modules, tree, query, errors, 'kinds'), checkRefs);

// OPA's parser refuses a bad default function, so that error comes before every one of the compiler's.
const checkDefaults = (program) => defaultsOf(program).forEach(([, rule]) => checkArgs(rule));

onStageError((name, error, program) => {
  checkDefaults(program);
  const refused = name === 'modules' && error.code === CODES.type && error.message.startsWith('undefined ref');
  return refused && acceptsRespelled(program, [checkRefs]);
});
afterStages(checkDefaults);
