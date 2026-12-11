// L035-type-check: the `functions` and `types` compile stages (DESIGN.md "Compile stages"), checked the way
// OPA v1.23.0 checks them. The modules stage already answers some type questions shallowly while it runs its
// own families; when its answer is one the full checker would not give (or would give later, after the
// locals stage), this leaf sets the modules error aside and answers in OPA's order: undefined functions and
// arity, then the unsafe and recursion checks the modules stage may not have reached, then types. A
// conflicting-rules error is never set aside: OPA reports it before functions.

import { onStageError } from '../core/compile.js';
import { CODES, compileErrors } from '../core/errors.js';
import { defineStage } from '../core/registry.js';
import { checkUnsafe } from './modules/safety.js';
import { checkFunctionsProgram } from './type-check/functions.js';
import { checkRecursionProgram } from './type-check/recursion.js';
import { checkEqSafetyProgram } from './type-check/safety-eq.js';
import { checkTypesProgram } from './type-check/rules.js';
import { orderedModuleList } from './type-check/shared.js';

const setAside = new WeakSet();

onStageError((stage, error, program) => {
  if (stage !== 'modules' || error.code !== CODES.type) return false;
  if (error.message.startsWith('conflicting rules')) return false;
  setAside.add(program);
  return true;
});

/** The `functions` stage: every call names a defined function of the right arity. */
export function checkFunctions(program) {
  checkFunctionsProgram(program);
  if (setAside.has(program)) {
    const errors = [];
    checkUnsafe(orderedModuleList(program), program.tree, program.query, errors);
    if (errors.length > 0) throw compileErrors(errors);
    checkRecursionProgram(program);
  }
  checkEqSafetyProgram(program);
}

/** The `types` stage: every rule and the query type-check against the catalogue and the rules. */
export function checkTypes(program) {
  checkTypesProgram(program);
}

defineStage('functions', checkFunctions);
defineStage('types', checkTypes);
