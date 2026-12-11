// The eq safety slice of L035-type-check: an `=` or `:=` whose two sides cannot match in shape (an array
// pattern of one length against an array of another, an object pattern against an object without its keys, a
// composite against a scalar) binds nothing, so the variables it alone would bind are unsafe. OPA v1.23.0
// reports this in its safety stage, after undefined functions and before types; the modules stage's safety
// family does not reach it, so it runs here, at the end of the functions stage. Only this shape mismatch is
// judged; every other safety question stays with the modules stage.

import { catalogueEntry } from '../../core/catalogue.js';
import { CODES, compileErrors } from '../../core/errors.js';
import { patternVars } from '../modules/safety.js';
import { collectRules, eachTerm, orderedModules } from './shared.js';
import { match, termVars } from './safety-match.js';

function eqCall(lit) {
  if (lit.kind !== 'Expr' || lit.negated || lit.term.kind !== 'Call') return null;
  const { target } = lit.term;
  if (target?.kind !== 'builtin' || (target.name !== 'eq' && target.name !== 'assign')) return null;
  return lit.term.args.length === 2 ? lit.term : null;
}

function seedBody(body, produced) {
  for (const lit of body) {
    if (lit.kind === 'SomeIn') {
      const vars = [];
      if (lit.key !== null) patternVars(lit.key, vars);
      patternVars(lit.value, vars);
      for (const v of vars) produced.add(v);
    } else if (lit.kind === 'Expr' && !lit.negated && lit.term.kind === 'Call' && lit.term.target !== null) {
      const call = lit.term;
      const vars = [];
      if (call.target.kind === 'builtin'
        && (call.target.name === 'internal.member_2' || call.target.name === 'internal.member_3')) {
        for (const a of call.args.slice(0, -1)) patternVars(a, vars);
      } else if (call.target.kind === 'builtin' && call.args.length === catalogueEntry(call.target.name).arity + 1) {
        patternVars(call.args.at(-1), vars);
      } else if (call.target.kind === 'function' && call.args.length > 0) {
        patternVars(call.args.at(-1), vars);
      }
      for (const v of vars) produced.add(v);
    } else if (lit.kind === 'And' || lit.kind === 'Or') {
      seedBody(lit.left, produced);
      seedBody(lit.right, produced);
    }
  }
}

function refSegmentVars(body, produced) {
  const addSegs = (t) => {
    eachTerm(t, (n) => {
      if (n.kind === 'Ref') for (const seg of n.path) if (seg.kind === 'Var') produced.add(seg.name);
    }, false);
  };
  for (const lit of body) {
    if (lit.kind === 'Expr' && !lit.negated) addSegs(lit.term);
    else if (lit.kind === 'SomeIn') addSegs(lit.domain);
    else if (lit.kind === 'Every') addSegs(lit.domain);
    else if (lit.kind === 'And' || lit.kind === 'Or') {
      refSegmentVars(lit.left, produced);
      refSegmentVars(lit.right, produced);
    }
  }
}

function checkBodyEqSafety(body, seed, errors) {
  const produced = new Set(seed);
  seedBody(body, produced);
  refSegmentVars(body, produced);
  const eqs = [];
  const collect = (lits) => {
    for (const lit of lits) {
      const call = eqCall(lit);
      if (call !== null) eqs.push(call);
      else if (lit.kind === 'And' || lit.kind === 'Or') {
        collect(lit.left);
        collect(lit.right);
      }
    }
  };
  collect(body);
  let grew = true;
  while (grew) {
    grew = false;
    for (const call of eqs) {
      const add = (v) => {
        if (!produced.has(v)) {
          produced.add(v);
          grew = true;
        }
      };
      match(call.args[0], call.args[1], produced, add);
    }
  }
  const reported = new Set();
  for (const call of eqs) {
    for (const v of [...termVars(call.args[0], []), ...termVars(call.args[1], [])]) {
      if (!produced.has(v) && !reported.has(v) && !v.startsWith('_$')) {
        reported.add(v);
        errors.push({ code: CODES.unsafeVar, message: `var ${v} is unsafe` });
      }
    }
  }
  return produced;
}

function checkComprehensions(term, seed, errors) {
  eachTerm(term, (n) => {
    if (n.kind === 'ArrayCompr' || n.kind === 'SetCompr' || n.kind === 'ObjectCompr') {
      checkBodyEqSafety(n.body, seed, errors);
    }
  });
}

function checkBodyDeep(body, seed, errors) {
  const produced = checkBodyEqSafety(body, seed, errors);
  for (const lit of body) {
    if (lit.kind === 'Expr') checkComprehensions(lit.term, produced, errors);
    else if (lit.kind === 'SomeIn') checkComprehensions(lit.domain, produced, errors);
    else if (lit.kind === 'Every') {
      const vars = [];
      if (lit.key !== null) patternVars(lit.key, vars);
      patternVars(lit.value, vars);
      checkBodyDeep(lit.body, new Set([...produced, ...vars]), errors);
      checkComprehensions(lit.domain, produced, errors);
    } else if (lit.kind === 'And' || lit.kind === 'Or') {
      checkBodyDeep(lit.left, produced, errors);
      checkBodyDeep(lit.right, produced, errors);
    }
    for (const m of lit.with) checkComprehensions(m.value, produced, errors);
  }
  return produced;
}

function argPatternRefs(term, errors) {
  switch (term.kind) {
    case 'Ref': {
      const head = term.head.kind === 'Var' ? term.head.name : termVars(term.head, [])[0];
      if (head !== undefined) errors.push({ code: CODES.unsafeVar, message: `var ${head} is unsafe` });
      for (const s of term.path) argPatternRefs(s, errors);
      break;
    }
    case 'ArrayTerm':
    case 'SetTerm':
      for (const i of term.items) argPatternRefs(i, errors);
      break;
    case 'ObjectTerm':
      for (const [k, v] of term.entries) {
        argPatternRefs(k, errors);
        argPatternRefs(v, errors);
      }
      break;
    default:
      break;
  }
}

/** Reports variables left unsafe by shape-mismatched `=`/`:=` expressions. Throws the errors. */
export function checkEqSafetyProgram(program) {
  const errors = [];
  for (const { rule } of collectRules(orderedModules(program))) {
    if (rule.kind === 'function') for (const a of rule.args ?? []) argPatternRefs(a, errors);
    const seed = [];
    for (const a of rule.args ?? []) patternVars(a, seed);
    const produced = checkBodyDeep(rule.body, new Set(seed), errors);
    for (const s of rule.ref.path) checkComprehensions(s, produced, errors);
    for (const a of rule.args ?? []) checkComprehensions(a, produced, errors);
    if (rule.key !== null) checkComprehensions(rule.key, produced, errors);
    if (rule.value !== null) checkComprehensions(rule.value, produced, errors);
  }
  if (program.query !== null) checkBodyDeep(program.query, new Set(), errors);
  if (errors.length > 0) throw compileErrors(errors);
}
