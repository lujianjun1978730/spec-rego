// L007-complete: Complete rules: `p := v`, `p = v`, `p if {…}`, `p := v if …`, ground
// multi-key heads, several definitions, the conflict error (DESIGN.md "Rules and documents").
//
// A complete rule set has at most one value. Every definition is run in the order the rule
// tree holds it (modules in file-name order, then source order): a definition whose body
// holds contributes its head value once per body environment and per value that head term
// takes, and a definition with no head value contributes `true`. The first value found is
// the rule set's value when every other value equals it (equality is by value, so `1.0`
// and `1` agree and the first spelling stands); when some definition disagrees, the answer
// is OPA's eval_conflict_error naming the first value and, for each definition, the first
// value it gives that differs. No body holding at all is undefined, which is not a value.

import { Env } from '../core/env.js';
import { CODES, RegoError, regoError } from '../core/errors.js';
import { evalBody, evaluate } from '../core/eval.js';
import { defineRule } from '../core/registry.js';
import { refPathText, textOfCapped } from '../core/text.js';
import { equal, keyOf } from '../core/value.js';

// One computation run per context: whether a run is under way, and the rule sets it has
// already finished (their values sit in the context's cache). A rule that reads another
// complete rule does not compute it on the spot; it asks for it with a Demand, the run
// finishes that rule set first and then starts the reader again, so a dependency chain
// of any length costs heap, never call stack.
const runs = new WeakMap();

class Demand {
  constructor(rs) {
    this.rs = rs;
  }
}

function runOf(ctx) {
  if (!runs.has(ctx)) runs.set(ctx, { underWay: false, finished: new Set() });
  return runs.get(ctx);
}

// A builtin's failure inside a rule is not the rule's failure: not strict, the call is
// simply undefined, so whatever was collected before it stands and the rest of the rule
// set still runs, with the error set aside; strict, it stops the query as itself. Every
// other RegoError (a nested conflict, a merge error) passes straight through.
function guarded(ctx, run) {
  try {
    run();
  } catch (err) {
    const builtin = err instanceof RegoError
      && (err.code === CODES.evalType || err.code === CODES.evalBuiltin);
    if (!builtin) throw err;
    ctx.builtinErrors.push(err);
    if (ctx.strict) throw err;
  }
}

// The values one definition gives, in evaluation order. `chained` says this definition is
// itself an else, whose own chain belongs to the else leaf rather than to this one.
function definitionValues(rule, ctx, chained = false) {
  const found = [];
  let bodyHeld = false;
  guarded(ctx, () => {
    for (const env of evalBody(rule.body, Env.of(ctx))) {
      bodyHeld = true;
      if (rule.value === null) found.push(true);
      else guarded(ctx, () => {
        for (const pair of evaluate(rule.value, env)) found.push(pair[0]);
      });
    }
  });
  if (!bodyHeld && !chained && rule.else !== null) return definitionValues(rule.else, ctx, true);
  return found;
}

function conflictError(rs, first, differing) {
  const at = ({ rule, value }) => `  ${textOfCapped(value, 80)} at module-${rule.module}.rego:${rule.line}`;
  const lines = [first, ...differing].map(at).join('\n');
  return regoError(CODES.evalConflict, `rule ${refPathText(rs.path)} produced conflicting values:\n${lines}`);
}

// When no definition answers, an assigned ground default beside real definitions is the
// one default form the landed pipeline already answered; the default leaf owns the rest
// (a default on its own, a bare or `=` default, function defaults).
function fallback(rs, ctx) {
  const dflt = rs.default;
  const usable = dflt !== null && rs.rules.length > 0 && dflt.value !== null && dflt.assign;
  return usable ? definitionValues(dflt, ctx)[0] : undefined;
}

function computeOne(rs, ctx) {
  const per = rs.rules.map((rule) => ({ rule, values: definitionValues(rule, ctx) }));
  const answering = per.find((entry) => entry.values.length > 0);
  if (answering === undefined) return fallback(rs, ctx);
  const first = { rule: answering.rule, value: answering.values[0] };
  const differing = per.flatMap(({ rule, values }) => {
    const value = values.find((v) => !equal(v, first.value));
    return value === undefined ? [] : [{ rule, value }];
  });
  if (differing.length > 0) throw conflictError(rs, first, differing);
  return first.value;
}

function completeValue(rs, ctx) {
  const run = runOf(ctx);
  if (run.underWay) throw new Demand(rs);
  run.underWay = true;
  const pending = [rs];
  try {
    while (pending.length > 0) {
      const top = pending[pending.length - 1];
      if (run.finished.has(top)) {
        pending.pop();
        continue;
      }
      try {
        ctx.cache.set(top, computeOne(top, ctx));
        run.finished.add(top);
        pending.pop();
      } catch (err) {
        if (!(err instanceof Demand)) throw err;
        const at = pending.indexOf(err.rs);
        if (at < 0) {
          pending.push(err.rs);
          continue;
        }
        const cycle = [...pending.slice(at), err.rs].map((x) => refPathText(x.path)).join(' -> ');
        throw regoError(CODES.recursion, `rule ${refPathText(err.rs.path)} is recursive: ${cycle}`);
      }
    }
  } finally {
    run.underWay = false;
  }
  return ctx.cache.get(rs);
}

// Ground heads may key a document by a number, a boolean or null (`p[1] := "one"`), and
// the query reads that node back by the same key: DESIGN.md "Rules and documents" has the
// tree keyed by the segment as written, so `data.test.p[1]` finds the rule while
// `data.test.p[1.0]` falls through to the base document. The landed modules stage reads a
// non-string constant segment over a rule-tree node as an undefined ref, which is right
// only when no such node stands there. So before the stages run, a query segment that
// does name a node (by value, so the `1.0` spelling is included) is written as a ref of
// that constant, which evaluates to the constant itself and lets the tree walk decide
// between the rule and the base document exactly as written. Segments naming no node
// are left alone for the stage to refuse.

function nodePathKeys(modules) {
  const keys = new Set();
  const remember = (path) => {
    for (let n = 1; n <= path.length; n += 1) keys.add(JSON.stringify(path.slice(0, n).map(keyOf)));
  };
  for (const mod of modules) {
    const pkg = mod.package.path.map((seg) => seg.value);
    remember(pkg);
    for (const rule of mod.rules) {
      const ground = [rule.ref.head.name];
      for (const seg of rule.ref.path) {
        if (seg.kind !== 'Scalar') break;
        ground.push(seg.value);
      }
      remember([...pkg, ...ground]);
    }
  }
  return keys;
}

function groundQueryRef(ref, keys) {
  const path = [];
  for (let i = 0; i < ref.path.length; i += 1) {
    const seg = ref.path[i];
    if (seg.kind !== 'Scalar') return;
    path.push(seg.value);
    if (typeof seg.value !== 'string' && keys.has(JSON.stringify(path.map(keyOf)))) {
      ref.path[i] = { kind: 'Ref', text: seg.text, head: seg, path: [] };
    }
  }
}

function visit(node, keys) {
  if (node === null || typeof node !== 'object') return;
  if (Array.isArray(node)) {
    for (const item of node) visit(item, keys);
    return;
  }
  if (node.kind === 'Ref' && node.head?.kind === 'Var' && node.head.name === 'data') {
    groundQueryRef(node, keys);
  }
  for (const [field, child] of Object.entries(node)) {
    // A call's function ref and a `with` target are paths the compiler reads as written,
    // never document lookups, so their segments stay constants.
    if (field === 'fn') continue;
    if (field === 'with') for (const mod of child) visit(mod.value, keys);
    else visit(child, keys);
  }
}

function prepare(program) {
  visit(program.query, nodePathKeys(program.modules));
}

defineRule('complete', { value: completeValue, prepare });
