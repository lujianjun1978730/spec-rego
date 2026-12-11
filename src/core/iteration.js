// What a ref with a variable among its keys does for the terms around it. OPA's compiler takes every ref out of a term
// to an expression of its own, run first: a variable the ref iterates over is bound for the whole term, left of the
// ref too (`{"at": i, "v": input.xs[i]}`), and a head's refs run at the end of the rule's body (`p[k] := input[k]`).

import { mapChildren } from './ast.js';

const ROOTS = new Set(['data', 'input']);

const isRooted = (ref) => ref.head.kind !== 'Var' || ROOTS.has(ref.head.name);

// Runs `visit` on the terms `term` is built of: a call's arguments and not its name, nothing of a comprehension.
function visitInside(term, visit) {
  if (term.kind === 'Call') term.args.forEach(visit);
  else if (!term.kind.endsWith('Compr')) mapChildren(term, visit);
}

// The refs of `terms` that have a variable among their keys, outermost only, a comprehension's own left to it; those
// into a local document come last, after the refs that may bind it.
function iterating(terms) {
  const refs = [];
  const visit = (term) => {
    if (term.kind === 'Ref' && term.path.some((key) => key.kind === 'Var')) refs.push(term);
    else visitInside(term, visit);
    return term;
  };
  terms.forEach(visit);
  return [...refs.filter(isRooted), ...refs.filter((ref) => !isRooted(ref))];
}

/** The names of the variables of `terms` that stand as terms of their own or head a ref, outside comprehensions. */
export function bareNames(terms) {
  const names = [];
  const visit = (term) => {
    if (term.kind === 'Var') names.push(term.name);
    else if (term.kind === 'Ref') {
      if (isRooted(term)) term.path.filter((key) => key.kind !== 'Var').forEach(visit);
      else names.push(term.head.name);
    } else visitInside(term, visit);
    return term;
  };
  terms.forEach(visit);
  return names;
}

// What an array of terms needs, kept by the array: the bare `names`, the `refs` that may bind them, and the names
// `bound` by those.
const needs = new WeakMap();

function needsOf(terms) {
  if (!needs.has(terms)) {
    const names = bareNames(terms);
    const refs = names.length === 0 ? [] : iterating(terms);
    const bound = new Set(refs.flatMap((ref) => ref.path.filter((key) => key.kind === 'Var').map((key) => key.name)));
    needs.set(terms, { names, refs, bound });
  }
  return needs.get(terms);
}

/** Whether `terms` can be evaluated under `env`: nothing in them waits for a variable bound elsewhere. */
export function isReady(terms, env) {
  const { names, bound } = needsOf(terms);
  return names.every((name) => bound.has(name) || env.isBound(name));
}

function* through(refs, env, evaluate, from = 0) {
  if (from === refs.length) yield env;
  else for (const [, e] of evaluate(refs[from], env)) yield* through(refs, e, evaluate, from + 1);
}

/** The envs to evaluate `terms` under, left to right: `env`, or, when one waits for another's ref, after the refs. */
export function ready(terms, env, evaluate) {
  const { names, refs } = needsOf(terms);
  if (refs.length === 0 || names.every((name) => env.isBound(name))) return [env];
  return through(refs, env, evaluate);
}

// A literal that holds once for every value of `ref`, `false` and null too, and binds its variables.
const everyValue = (ref) => (
  { kind: 'Expr', term: { kind: 'ArrayTerm', items: [ref], text: ref.text }, negated: false, with: [], text: ref.text });

const termsOfHead = (rule) => [...rule.ref.path, rule.kind === 'set' ? rule.key : null, rule.value].filter((term) => term !== null);

// Ends the body of every rule of the parsed `program`, of its `else` branches too, with the literals `more(terms, rule)`.
function endBodies(program, more) {
  for (const { rules } of program.modules) {
    for (const rule of rules) {
      if (!rule.default) for (let r = rule; r !== null; r = r.else) r.body = [...r.body, ...more(termsOfHead(r), r)];
    }
  }
}

/** Ends the body of every rule of the parsed `program` with its head's iterating refs, or `refsOf(terms, rule)`. */
export const bindHeads = (program, refsOf = iterating) => (
  endBodies(program, (terms, rule) => refsOf(terms, rule).map(everyValue)));
