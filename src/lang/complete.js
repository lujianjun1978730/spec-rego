// L007-complete: Complete rules: `p := v`, `p = v`, `p if {…}`, `p := v if …`, ground multi-key heads, several
// definitions, the conflict error (DESIGN.md "Rules and documents").
//
// A complete rule set's value is the one value every definition agrees on: each rule's body runs under a fresh
// Env, and for every env the body yields, the head value term's values are the rule's values (a head without a
// value term is `true`). No definition producing a value leaves the set undefined. Two different values are
// OPA's eval_conflict_error, listing the first value found and then, per rule, the first of its values that
// differs from it, each at its rule's module and line. The value is cached on the context, as OPA computes a
// rule set once.

import { walk } from '../core/ast-walk.js';
import { onStageError } from '../core/compile.js';
import { Env } from '../core/env.js';
import { CODES, RegoError, regoError } from '../core/errors.js';
import { evalBody, evaluate } from '../core/eval.js';
import { defineRule } from '../core/registry.js';
import { refPathText, textOfCapped } from '../core/text.js';
import { equal, isNumber } from '../core/value.js';
import { writtenKey } from '../compiler/modules.js';

const computing = new WeakSet();
const computed = new WeakMap();

/** A demand for another complete rule set's value, thrown to the loop in completeValue. */
class Demand {
  constructor(rs) {
    this.rs = rs;
  }
}

function setAside(ctx, err) {
  if (!(err instanceof RegoError)) return false;
  if (err.code !== CODES.evalType && err.code !== CODES.evalBuiltin) return false;
  ctx.builtinErrors.push(err);
  return !ctx.strict;
}

function* headValues(rule, env) {
  if (rule.value === null) {
    yield true;
    return;
  }
  for (const pair of evaluate(rule.value, env)) yield pair[0];
}

// The values one rule produces: its head value term's values under each env its body yields. A body that
// never holds falls to the rule's else chain, one link deep, as the evaluation core already answered it.
function* ruleValues(rule, ctx, chained) {
  let held = false;
  try {
    for (const env of evalBody(rule.body, Env.of(ctx))) {
      held = true;
      yield* headValues(rule, env);
    }
  } catch (err) {
    if (!setAside(ctx, err)) throw err;
    return;
  }
  if (!held && !chained && rule.else !== null) yield* ruleValues(rule.else, ctx, true);
}

function conflict(rs, first, differing) {
  const lines = [first, ...differing]
    .map(({ value, rule }) => `  ${textOfCapped(value, 80)} at module-${rule.module}.rego:${rule.line}`)
    .join('\n');
  return regoError(CODES.evalConflict, `rule ${refPathText(rs.path)} produced conflicting values:\n${lines}`);
}

// The set's default answers only in the shape the evaluation core already answered (an assigned value with
// at least one ordinary definition beside it); L008-default owns the rest.
function defaultValue(rs, ctx) {
  const dflt = rs.default;
  if (dflt === null || rs.rules.length === 0 || dflt.value === null || !dflt.assign) return undefined;
  for (const v of ruleValues(dflt, ctx, false)) return v;
  return undefined;
}

function absorb(acc, rule, v) {
  if (acc.first === null) acc.first = { value: v, rule };
  else if (acc.diff === null && !equal(v, acc.first.value)) acc.diff = { value: v, rule };
}

function collect(rs, ctx) {
  const acc = { first: null, diff: null };
  const differing = [];
  for (const rule of rs.rules) {
    acc.diff = null;
    for (const v of ruleValues(rule, ctx, false)) absorb(acc, rule, v);
    if (acc.diff !== null) differing.push(acc.diff);
  }
  return { first: acc.first, differing };
}

function recursionError(rs, chain) {
  const names = chain.map((s) => refPathText(s.path));
  names.push(refPathText(rs.path));
  return regoError(CODES.recursion, `rule ${refPathText(rs.path)} is recursive: ${names.join(' -> ')}`);
}

function evalComplete(rs, ctx) {
  const { first, differing } = collect(rs, ctx);
  if (first === null) return defaultValue(rs, ctx);
  if (differing.length > 0) throw conflict(rs, first, differing);
  return first.value;
}

// A complete rule set's value, computed on an explicit stack: when a body demands another complete set
// that is not cached yet, the demand unwinds to this loop, which computes that set first and then retries
// the demander, so a dependency chain of any length resolves without growing the call stack. A demand for
// a set already on the stack is the recursion error.
function completeValue(rs, ctx) {
  if (computing.has(ctx)) throw new Demand(rs);
  computing.add(ctx);
  try {
    let done = computed.get(ctx);
    if (done === undefined) computed.set(ctx, (done = new Set()));
    const stack = [rs];
    while (stack.length > 0) {
      const top = stack[stack.length - 1];
      if (done.has(top)) {
        stack.pop();
        continue;
      }
      try {
        ctx.cache.set(top, evalComplete(top, ctx));
        done.add(top);
        stack.pop();
      } catch (err) {
        if (!(err instanceof Demand)) throw err;
        if (done.has(err.rs)) continue;
        const at = stack.indexOf(err.rs);
        if (at >= 0) throw recursionError(err.rs, stack.slice(at));
        stack.push(err.rs);
      }
    }
    return ctx.cache.get(rs);
  } finally {
    computing.delete(ctx);
  }
}

defineRule('complete', { value: completeValue });

// The modules stage's undefined-ref check refuses a query ref that indexes a rule-less tree node with a
// non-string ground segment. OPA v1.23.0 refuses that only at the tree's top two levels (the root and a
// package's first segment, where a segment names a package); deeper, a ground multi-key head's node takes
// any key, so `data.test.p[1]` over `p[1] := "one"` resolves. Refusals of exactly that deeper shape are
// the check's own, not OPA's: they are dropped here and the compiler goes on; every other error stands.
const IDENT_SEG = /^[A-Za-z_][A-Za-z0-9_]*$/;

function segText(seg) {
  if (seg.kind === 'Var') return `[${seg.name}]`;
  if (seg.kind !== 'Scalar') return `[${seg.text ?? ''}]`;
  if (typeof seg.value === 'string' && IDENT_SEG.test(seg.value)) return `.${seg.value}`;
  return `[${isNumber(seg.value) ? seg.value.text : JSON.stringify(seg.value)}]`;
}

function isSpuriousRefError(ref, tree) {
  let cur = tree;
  for (const seg of ref.path) {
    if (seg.kind !== 'Scalar') return false;
    if (typeof seg.value !== 'string') {
      return cur.rules === null && cur.children.size > 0 && cur.path.length >= 2;
    }
    const child = cur.children.get(writtenKey(seg.value));
    if (child === undefined || child.rules !== null) return false;
    cur = child;
  }
  return false;
}

onStageError((name, error, program) => {
  if (name !== 'modules' || !(error instanceof RegoError) || program.tree === null) return false;
  const refs = new Map();
  walk(program.query, (node) => {
    if (node.kind === 'Ref' && node.head?.kind === 'Var' && node.head.name === 'data') {
      refs.set(`data${node.path.map(segText).join('')}`, node);
    }
  });
  const kept = error.errors.filter((e) => {
    if (e.code !== CODES.type || !e.message.startsWith('undefined ref: ')) return true;
    const ref = refs.get(e.message.slice('undefined ref: '.length));
    return ref === undefined || !isSpuriousRefError(ref, program.tree);
  });
  if (kept.length === error.errors.length) return false;
  if (kept.length > 0) throw new RegoError(kept);
  return true;
});
