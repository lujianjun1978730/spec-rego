// The scopes of the `locals` stage (leaf L012-assign), after OPA v1.23.0's localDeclaredVars: a stack of scopes, each
// a Map from a source name to how it was declared there and the name it was given. A rule's arguments share the
// scope of its body, under their own names.

import { walk } from '../../core/ast-walk.js';

export class Scopes {
  constructor(prefix) {
    this.prefix = prefix;
    this.count = 0;
    this.stack = [];
  }

  /** Opens a scope, with `args` (source names) declared in it as a rule's arguments. */
  push(args = []) {
    this.stack.push(new Map(args.map((name) => [name, { fresh: name, how: 'arg' }])));
  }

  /** Closes the innermost scope and returns it. */
  pop() {
    return this.stack.pop();
  }

  /** The name the source name `name` has where the walk stands, or undefined when no scope declares it. */
  lookup(name) {
    for (let i = this.stack.length - 1; i >= 0; i--) {
      const entry = this.stack[i].get(name);
      if (entry !== undefined) return entry.fresh;
    }
    return undefined;
  }

  /**
   * Declares the variable node `v` in the innermost scope under a name of its own: `how` is 'assigned' (a `:=`),
   * 'declared' (a `some`, an `every`) or 'pattern' (a `some … in`), `site` the literal that declares it. It answers
   * OPA's message when the name is an argument of the rule whose body this is, else null.
   */
  declare(v, how, site) {
    const scope = this.stack[this.stack.length - 1];
    if (scope.get(v.name)?.how === 'arg') return `arg ${v.name} redeclared`;
    const fresh = `__${this.prefix}${this.count++}__`;
    scope.set(v.name, { fresh, how, site, node: v, source: v.text });
    v.name = fresh;
    return null;
  }
}

/** The entries of the closed scope `scope` that a `some` or an `every` declared and no term under `roots` uses. */
export function unusedDeclarations(scope, roots) {
  const declared = [...scope.values()].filter((entry) => entry.how === 'declared' && entry.source !== '_');
  if (declared.length === 0) return [];
  const used = new Set();
  const sites = new Set(declared.map((entry) => entry.node));
  walk(roots, (node) => {
    if (node.kind === 'Var' && !sites.has(node)) used.add(node.name);
  });
  return declared.filter((entry) => !used.has(entry.fresh));
}
