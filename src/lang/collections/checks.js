// What the compile's checks are told about composites: how a program that holds them is spelled in terms the checks
// know, and the unsafe variables they miss.

import { checkCalls } from '../../compiler/modules/calls.js';
import { checkRefs } from '../../compiler/modules/refs.js';
import { checkUnsafe } from '../../compiler/modules/safety.js';
import { afterStages, onStageError } from '../../core/compile.js';
import { CODES, compileErrors } from '../../core/errors.js';
import { bindHeads } from '../../core/iteration.js';
import { copyOf, provideChecks, spelling } from '../../core/respell.js';
import { bindingRefs } from './heads.js';
import { spellRefs } from './keys.js';

const spellAll = ({ modules, query }) => [...modules.map(({ rules }) => rules), query].map(spellRefs).includes(true);

// A rule's head may hold a composite whose own ref binds its other variables (`p contains {i: input.xs[i]}`): safe, as
// OPA moves a head's refs into the body, which is how the checks are given it.
const spellHeads = (program) => bindHeads(program, (terms, rule) => terms.flatMap((term) => bindingRefs(term, rule)));
spelling(spellHeads);
spelling(spellAll);
provideChecks(checkUnsafe, (modules, tree, query, errors) => checkCalls(modules, tree, query, errors, 'kinds'), checkRefs);

// The unsafe-variable `errors` with `_` named as it is written.
function named(errors) {
  return compileErrors(errors.map(({ code, message }) => ({ code, message: message.replace(/^var _\$\d+ /, 'var _ ') })));
}

onStageError((stage, error, program) => {
  if (stage === 'modules' && program.tree !== null && error?.code === CODES.unsafeVar) {
    const { errors, message } = named(error.errors);
    Object.assign(error, { errors, message });
  }
  return false;
});

// `{i}[i]`: the ref gives `i` no value, for it runs only once its own head has one.
afterStages((program) => {
  const copy = { modules: copyOf(program.modules), query: copyOf(program.query), tree: program.tree };
  spellHeads(copy);
  if (!spellAll(copy)) return;
  const errors = [];
  checkUnsafe(copy.modules, copy.tree, copy.query, errors);
  if (errors.length > 0) throw named(errors);
});
