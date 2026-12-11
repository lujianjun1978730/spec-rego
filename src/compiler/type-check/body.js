// Body checking for L035-type-check: every literal of a body in order, in the environment the checker
// (checker.js) maintains. Negated literals check in a child environment, `with` in a layered one, `some`
// declarations clear their variables, `some ... in` and `in` operands are typed by their collection, and
// `every` bodies check each literal in isolation, the way OPA v1.23.0's type checker treats them.

import { patternVars } from '../modules/safety.js';
import { err } from './shared.js';
import { A, isNilType, keysOf, valuesOf } from './types.js';
import { memberOperand, unify1 } from './unify.js';

function declaredInBody(body, out) {
  for (const lit of body) {
    if (lit.kind === 'Expr' && !lit.negated && lit.term.kind === 'Call'
      && lit.term.target?.kind === 'builtin' && lit.term.target.name === 'assign') {
      patternVars(lit.term.args[0], out);
    } else if (lit.kind === 'And' || lit.kind === 'Or') {
      declaredInBody(lit.left, out);
      declaredInBody(lit.right, out);
    }
  }
  return out;
}

function checkLiteral(env, lit) {
  if (lit.with.length > 0) {
    env.beginLiteral();
    const inner = env.withEnv(lit.with);
    checkLiteralInner(inner, { ...lit, with: [] });
    env.endLiteral();
    return;
  }
  checkLiteralInner(env, lit);
}

function checkLiteralInner(env, lit) {
  if (lit.negated) {
    checkLiteralInner(env.child(), { ...lit, negated: false });
    return;
  }
  switch (lit.kind) {
    case 'Expr':
      env.beginLiteral();
      env.termType(lit.term);
      env.endLiteral();
      break;
    case 'Some':
      for (const v of lit.vars) env.vars.delete(v.name);
      break;
    case 'SomeIn': {
      env.beginLiteral();
      const domainType = env.termType(lit.domain);
      const values = valuesOf(domainType);
      if (values !== null) {
        const bad = (term, tpe) => {
          if (term !== null && !memberOperand(env, term, tpe)) {
            env.exprError(err('match error', isNilType(env.termType(term))));
          }
        };
        bad(lit.key, keysOf(domainType));
        bad(lit.value, values);
      }
      if (lit.key !== null) unify1(env, lit.key, A, false);
      unify1(env, lit.value, A, false);
      env.endLiteral();
      break;
    }
    case 'Every': {
      env.beginLiteral();
      env.termType(lit.domain);
      env.endLiteral();
      const pattern = [];
      if (lit.key !== null) patternVars(lit.key, pattern);
      patternVars(lit.value, pattern);
      for (const inner of lit.body) checkLiteral(env.isolatedEnv(pattern), inner);
      break;
    }
    case 'And':
    case 'Or':
      checkBody(env, lit.left);
      checkBody(env, lit.right);
      break;
    default:
      break;
  }
}

/** Checks every literal of `body` in `env`, in order, recording errors into env.errors. */
export function checkBody(env, body) {
  for (const v of declaredInBody(body, [])) env.declared.add(v);
  for (const lit of body) checkLiteral(env, lit);
}
