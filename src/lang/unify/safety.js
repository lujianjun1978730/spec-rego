// L013-unify: OPA's safety judgement of `eq`, as a review of the seed's unsafe-variable refusal (unify.js).
// OPA judges an `eq` by the pairs it unifies: a variable is safe when the term it is unified with is safe,
// pair by pair through arrays and objects, iterated to a fixpoint (`{"a": x, "b": 1} = {"a": 1, "b": y}` is
// safe; the seed's whole-side judgement refuses it). This review re-judges every body of the program that
// way — literals iterated to a fixpoint, as OPA's reordering does — and accepts the program only when every
// variable it uses is safe under that judgement. A program with a variable still unsafe is refused as before.

import { ROOT_NAMES, callArity, literalProduced, patternVars, termSafe } from './safety-terms.js';

function bodySafeSet(body, initial) {
  const safe = new Set(initial);
  let grew = true;
  while (grew) {
    grew = false;
    for (const lit of body) {
      for (const v of literalProduced(lit, safe, bodyFns)) {
        if (!safe.has(v)) {
          safe.add(v);
          grew = true;
        }
      }
    }
  }
  return safe;
}

const bodyFns = { accepts: bodyAccepts, safeSet: bodySafeSet };

// The variables a term needs safe, given the variables its own literal produces.
function termRequired(term, safe, produced, out) {
  if (!term || typeof term !== 'object') return;
  const known = (name) => ROOT_NAMES.has(name) || safe.has(name) || produced.has(name);
  switch (term.kind) {
    case 'Var':
      if (!known(term.name)) out.add(term.name);
      break;
    case 'Ref':
      refRequired(term, safe, produced, out, known);
      break;
    case 'Call':
      callRequired(term, safe, produced, out);
      break;
    case 'ArrayTerm': case 'SetTerm':
      for (const item of term.items) termRequired(item, safe, produced, out);
      break;
    case 'ObjectTerm':
      for (const [k, v] of term.entries) {
        termRequired(k, safe, produced, out);
        termRequired(v, safe, produced, out);
      }
      break;
    case 'ArrayCompr': case 'SetCompr': case 'ObjectCompr':
      if (!bodyAccepts(term.body, safe)) out.add('\0compr');
      break;
    case 'Template':
      for (const part of term.parts) if (typeof part !== 'string') termRequired(part, safe, produced, out);
      break;
    default:
      break;
  }
}

function refRequired(term, safe, produced, out, known) {
  if (term.head.kind === 'Var') {
    if (!known(term.head.name)) out.add(term.head.name);
  } else termRequired(term.head, safe, produced, out);
  const headOk = term.head.kind === 'Var' ? known(term.head.name) : true;
  for (const seg of term.path) {
    if (seg.kind === 'Var') {
      if (!headOk && !known(seg.name)) out.add(seg.name);
    } else termRequired(seg, safe, produced, out);
  }
}

function callRequired(term, safe, produced, out) {
  const name = term.target?.kind === 'builtin' ? term.target.name : null;
  if (name === 'eq') {
    termRequired(term.args[0], safe, produced, out);
    termRequired(term.args[1], safe, produced, out);
    return;
  }
  if (name === 'assign') {
    termRequired(term.args[1], safe, produced, out);
    if (term.args[0].kind === 'ObjectTerm') for (const [k] of term.args[0].entries) termRequired(k, safe, produced, out);
    return;
  }
  const arity = callArity(term);
  const inputs = arity !== undefined && term.args.length === arity + 1 ? term.args.slice(0, arity) : term.args;
  for (const arg of inputs) termRequired(arg, safe, produced, out);
  if (inputs.length !== term.args.length) patternRequired(term.args[arity], safe, produced, out);
}

function patternRequired(term, safe, produced, out) {
  if (term.kind === 'ObjectTerm') for (const [k] of term.entries) termRequired(k, safe, produced, out);
  else if (term.kind !== 'Var' && term.kind !== 'ArrayTerm' && term.kind !== 'SetTerm') termRequired(term, safe, produced, out);
}

// Whether every variable `body` uses is safe under OPA's judgement, from the safe set `initial`.
function bodyAccepts(body, initial) {
  const safe = bodySafeSet(body, initial);
  for (const lit of body) if (!literalAccepts(lit, safe)) return false;
  return true;
}

function literalAccepts(lit, safe) {
  for (const m of lit.with ?? []) {
    const required = new Set();
    termRequired(m.value, safe, new Set(), required);
    if (required.size > 0) return false;
  }
  if (lit.negated) {
    const required = new Set();
    if (lit.kind === 'Expr') termRequired(lit.term, safe, new Set(), required);
    return required.size === 0;
  }
  if (lit.kind === 'Every') {
    const inner = new Set(safe);
    if (lit.key) for (const v of patternVars(lit.key)) inner.add(v);
    for (const v of patternVars(lit.value)) inner.add(v);
    return termSafe(lit.domain, safe, bodyFns) && bodyAccepts(lit.body, inner);
  }
  if (lit.kind === 'SomeIn' && !termSafe(lit.domain, safe, bodyFns)) return false;
  if (lit.kind === 'And' && !(bodyAccepts(lit.left, safe) && bodyAccepts(lit.right, safe))) return false;
  if (lit.kind === 'Or' && !bodyAccepts(lit.left, safe)) return false;
  if (lit.kind === 'Expr') {
    const required = new Set();
    termRequired(lit.term, safe, literalProduced(lit, safe, bodyFns), required);
    if (required.size > 0) return false;
  }
  return true;
}

function headAccepts(rule, safe) {
  const required = new Set();
  const produced = new Set();
  if (rule.value) termRequired(rule.value, safe, produced, required);
  if (rule.key) termRequired(rule.key, safe, produced, required);
  for (const seg of rule.ref.path) if (seg.kind !== 'Scalar') termRequired(seg, safe, produced, required);
  return required.size === 0;
}

function ruleAccepts(rule) {
  const initial = new Set();
  if (rule.args) for (const arg of rule.args) for (const v of patternVars(arg)) initial.add(v);
  if (!bodyAccepts(rule.body, initial)) return false;
  if (!headAccepts(rule, bodySafeSet(rule.body, initial))) return false;
  return rule.else === null || ruleAccepts(rule.else);
}

/** Whether OPA's safety accepts every body of `program` (the review of an unsafe-variable refusal). */
export function acceptsProgram(program) {
  if (!bodyAccepts(program.query, new Set())) return false;
  for (const mod of program.modules) {
    for (const rule of mod.rules) if (!ruleAccepts(rule)) return false;
  }
  return true;
}
