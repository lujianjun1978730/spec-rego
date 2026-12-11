// The `locals` stage (leaf L012-assign), after OPA v1.23.0's rewriteLocalVars. Every local declared by `:=`, by
// `some` or by `every` is renamed apart from every other name; a node keeps its source name in `text`, which is what
// a message or a result's bindings show. Scopes nest as OPA's do: a rule body (its head sees the body's locals), a
// comprehension's body, an `every`'s body, an operand body of `and` and `or`. A reference before a declaration in the
// same body keeps the outer name it had.
//
// A `:=` target is a variable, or an array or object pattern of them (an object's values, never its keys); any other
// term in it is the compile error `cannot assign to <kind>`. A target may declare `input` and `data`, save the whole
// left side of a `:=` in a module's rule: that is `variables must not shadow <name> (use a different variable name)`.
// The stage's other errors are OPA's too: `cannot assign vars inside negated expression`, `arg <x> redeclared`,
// `called function <f> shadowed`, `var <x> assigned before` (a `some … in` whose collection names its own variable)
// and `declared var <x> unused` (a `some` or an `every` variable nothing uses).

import { rewriteChildren, walk } from '../../core/ast-walk.js';
import { CODES, compileErrors } from '../../core/errors.js';
import { ROOT_DOCUMENTS } from '../../core/syntax.js';
import { compare, compareStrings, typeName } from '../../core/value.js';
import { Scopes, unusedDeclarations } from './scopes.js';

const CLOSURES = new Set(['ArrayCompr', 'SetCompr', 'ObjectCompr']);
const KIND_NAMES = {
  Ref: 'ref', Call: 'call', SetTerm: 'set', ArrayCompr: 'arraycomprehension', ObjectCompr: 'objectcomprehension',
  SetCompr: 'setcomprehension', Template: 'templatestring',
};

const isRoot = (term) => term.kind === 'Ref' && term.path.length === 0 && term.head.kind === 'Var' && ROOT_DOCUMENTS.includes(term.head.name);
const callsAssign = (term) => term.infix === ':=' || (term.fn.kind === 'Ref' && term.fn.head.name === 'assign' && term.fn.path.length === 0);
const isAssignment = (node) => node.kind === 'Expr' && node.term.kind === 'Call' && callsAssign(node.term) && node.term.args.length === 2;
const valueName = (term) => (term.kind === 'Scalar' ? typeName(term.value) : (KIND_NAMES[term.kind] ?? term.kind.toLowerCase()));
const headTerms = (node) => [node.term, node.key, node.value].filter((term) => term !== null && term !== undefined);

// An object pattern's values in the order of its keys, as OPA walks an object.
function valuesInKeyOrder(term) {
  const scalarKeys = term.entries.every(([key]) => key.kind === 'Scalar');
  const entries = scalarKeys ? [...term.entries].sort((a, b) => compare(a[0].value, b[0].value)) : term.entries;
  return entries.map((entry) => entry[1]);
}

// The names of the variables under `terms`, outside comprehensions.
function namesIn(terms) {
  const names = new Set();
  walk(terms.filter((term) => term !== null && term !== undefined), (node) => {
    if (node.kind === 'Var') names.add(node.name);
    return !CLOSURES.has(node.kind);
  });
  return names;
}

class Locals {
  constructor(prefix, isQuery) {
    this.isQuery = isQuery;
    this.scopes = new Scopes(prefix);
    this.errors = [];
    this.unused = false;
    this.inHead = false;
    /** The calls a local of their name leaves no function to call: OPA's undefined functions, a later stage's. */
    this.undefined = [];
  }

  fail(node, message) {
    this.errors.push({ line: node.line ?? 0, col: node.col ?? 0, message });
  }

  declare(v, how, site) {
    const refused = this.scopes.declare(v, how, site);
    if (refused !== null) this.fail(v, refused);
  }

  // Runs `run` in a scope of its own (with a rule's `args` in it), then reports, once per compile and only when
  // nothing else is wrong, the `some` and `every` variables of the scope that nothing under `roots()` uses.
  scoped(run, roots, args = []) {
    this.scopes.push(args);
    run();
    const scope = this.scopes.pop();
    if (this.errors.length > 0 || this.unused) return;
    for (const entry of unusedDeclarations(scope, roots())) {
      this.unused = true;
      this.fail(entry.site, `declared var ${entry.source} unused`);
    }
  }

  // The variable a declared root document (`input := 1`) becomes, written where `term` is.
  rootVariable(term, name) {
    return { kind: 'Var', text: term.text, name, line: term.line, col: term.col, start: term.start };
  }

  // The `:=` target `term` of the literal `site`, each variable in it declared; the term that stands in its place.
  // `whole` when the term is the whole left side: only there may a module's rule not name a root document.
  target(term, site, whole = false) {
    if (term.kind === 'Var') this.declare(term, 'assigned', site);
    else if (term.kind === 'ArrayTerm') term.items = term.items.map((item) => this.target(item, site));
    else if (term.kind === 'ObjectTerm') {
      const done = new Map(valuesInKeyOrder(term).map((value) => [value, this.target(value, site)]));
      for (const entry of term.entries) entry[1] = done.get(entry[1]);
    } else if (isRoot(term)) return this.rootTarget(term, site, whole);
    else this.fail(term, `cannot assign to ${valueName(term)}`);
    return term;
  }

  rootTarget(term, site, whole) {
    const { name } = term.head;
    if (whole && !this.isQuery) {
      this.fail(term, `variables must not shadow ${name} (use a different variable name)`);
      return term;
    }
    const v = this.rootVariable(term, name);
    this.declare(v, 'assigned', site);
    return v;
  }

  // The term `node` with every declared name in it rewritten; the node that stands in its place.
  term(node) {
    if (node.kind === 'Var') {
      node.name = this.scopes.lookup(node.name) ?? node.name;
      return node;
    }
    if (isRoot(node)) {
      const name = this.scopes.lookup(node.head.name);
      return name === undefined ? node : this.rootVariable(node, name);
    }
    if (CLOSURES.has(node.kind)) this.closure(node);
    else if (Array.isArray(node.body)) this.nested(node);
    else if (node.kind === 'Call') this.call(node);
    else if (Array.isArray(node.with)) this.modified(node);
    else rewriteChildren(node, (child) => this.term(child));
    return node;
  }

  // Whether a local of the walk's scopes has the name the call `node` calls by.
  shadows(node) {
    const { head } = node.fn;
    return head?.kind === 'Var' && this.scopes.lookup(head.name) !== undefined;
  }

  // A call inside a body's term: its name is a function's, so a local of that name shadows it, and OPA refuses the
  // call. In a rule's head the call is left with no function to call, as OPA finds none there.
  call(node) {
    const { head, path } = node.fn;
    if (this.shadows(node) && this.inHead) node.target = null;
    else if (this.shadows(node)) this.fail(node, `called function ${[head.name, ...path.map((s) => s.value)].join('.')} shadowed`);
    node.args = node.args.map((arg) => this.term(arg));
  }

  // Any other node that holds a body of its own (`not { … }`): the body is a scope, the rest is rewritten as usual.
  nested(node) {
    const rest = { ...node, body: [] };
    if (Array.isArray(node.with)) this.modified(rest);
    else rewriteChildren(rest, (child) => this.term(child));
    Object.assign(node, rest, { body: node.body });
    this.scoped(() => this.body(node.body), () => node.body);
  }

  // A comprehension: its body's locals are its own, and its head sees them.
  closure(node) {
    const run = () => {
      this.body(node.body);
      for (const field of ['term', 'key', 'value']) if (node[field]) node[field] = this.term(node[field]);
    };
    this.scoped(run, () => [...node.body, ...headTerms(node)]);
  }

  // A literal: a `with` target names a document or a function, never a local, so only its value is rewritten (after
  // `input := 1`, `with input as 2` is still the input document's). A literal's own call keeps its name as it is.
  modified(literal) {
    const rest = { ...literal, with: [] };
    if (literal.kind === 'Expr' && literal.term.kind === 'Call') this.statement(literal.term);
    else rewriteChildren(rest, (child) => this.term(child));
    Object.assign(literal, rest, { with: literal.with });
    for (const modifier of literal.with) modifier.value = this.term(modifier.value);
  }

  // A literal's own call (`f(x)`, `x == y`): a local of its name leaves it no function to call, which OPA reports
  // as an undefined function.
  statement(call) {
    if (this.shadows(call)) this.undefined.push(`undefined function ${call.fn.text}`);
    call.args = call.args.map((arg) => this.term(arg));
  }

  assignment(literal) {
    const call = literal.term;
    if (literal.negated) {
      this.fail(literal, 'cannot assign vars inside negated expression');
      return;
    }
    call.args[1] = this.term(call.args[1]);
    for (const modifier of literal.with ?? []) modifier.value = this.term(modifier.value);
    call.args[0] = this.target(call.args[0], literal, true);
  }

  every(node) {
    node.domain = this.term(node.domain);
    const run = () => {
      for (const v of [node.key, node.value]) if (v?.kind === 'Var') this.declare(v, 'declared', node.body[0] ?? node);
      this.body(node.body);
    };
    this.scoped(run, () => node.body);
  }

  someIn(node) {
    const domain = namesIn([node.domain]);
    const repeated = [...namesIn([node.key, node.value])].filter((name) => !name.startsWith('_$') && domain.has(name));
    for (const name of repeated.sort(compareStrings)) this.fail(node, `var ${name} assigned before`);
    if (repeated.length > 0) return;
    node.domain = this.term(node.domain);
    for (const field of ['key', 'value']) if (node[field]) node[field] = this.pattern(node[field], node);
  }

  // A `some … in` key or value: the variables of the pattern are declared, anything else is rewritten.
  pattern(term, site) {
    if (term.kind === 'Var') this.declare(term, 'pattern', site);
    else if (term.kind === 'ArrayTerm') term.items = term.items.map((item) => this.pattern(item, site));
    else if (term.kind === 'ObjectTerm') for (const entry of term.entries) entry[1] = this.pattern(entry[1], site);
    else return this.term(term);
    return term;
  }

  // An `and` or an `or`: an operand body in braces is a scope of its own. A node may mark an operand written without
  // braces (`explicitLeft: false`, `explicitRight: false`): it is no scope, and a `:=` in it is refused, as OPA does.
  logical(node) {
    const word = node.kind === 'And' ? 'and' : 'or';
    for (const [side, flag] of [['left', node.explicitLeft], ['right', node.explicitRight]]) {
      if (flag !== false) this.scoped(() => this.body(node[side]), () => node[side]);
      else {
        for (const literal of node[side]) {
          if (isAssignment(literal)) this.fail(literal, `cannot assign vars inside implicit ${word} operand`);
          else this.literal(literal);
        }
      }
    }
  }

  literal(node) {
    if (isAssignment(node)) this.assignment(node);
    else if (node.kind === 'Some') node.vars.forEach((v) => this.declare(v, 'declared', node));
    else if (node.kind === 'SomeIn') this.someIn(node);
    else if (node.kind === 'Every') this.every(node);
    else if (node.kind === 'And' || node.kind === 'Or') this.logical(node);
    else if (Array.isArray(node.body)) this.nested(node);
    else if (Array.isArray(node.with)) this.modified(node);
    else this.term(node);
  }

  body(literals) {
    for (const literal of literals) this.literal(literal);
  }

  // A rule: its arguments and its body's locals in one scope, which its head sees too.
  rule(rule) {
    const run = () => {
      this.body(rule.body);
      this.inHead = true;
      rule.ref.path = rule.ref.path.map((segment) => this.term(segment));
      if (rule.key !== null && rule.key !== undefined) rule.key = this.term(rule.key);
      if (rule.value !== null && rule.value !== undefined) rule.value = this.term(rule.value);
      this.inHead = false;
    };
    const head = () => [...rule.body, ...rule.ref.path, ...[rule.key, rule.value].filter((term) => term !== null && term !== undefined)];
    this.scoped(run, head, [...namesIn(rule.args ?? [])]);
  }
}

// The file name OPA knows a module by: `module-<i>.rego`, `i` the index its rules carry.
const fileOf = (module) => `module-${module.rules[0]?.module ?? 0}.rego`;

function raise(errors) {
  if (errors.length > 0) throw compileErrors(errors.map(({ message }) => ({ code: CODES.compile, message })));
}

/**
 * The checks of the `locals` stage over `program` ({modules, query}), which they rewrite as they go: hand them a
 * copy. Throws OPA's compile errors of a `:=`, a `some` or an `every`; then, as OPA's later stage does, the type
 * error of a call that a local of its name leaves undefined.
 */
export function rewriteLocals(program) {
  const found = [];
  const locals = new Locals('local', false);
  for (const module of program.modules) {
    for (const rule of module.rules) for (let link = rule; link !== null && link !== undefined; link = link.else) locals.rule(link);
    found.push(...locals.errors.splice(0).map((e) => ({ ...e, file: fileOf(module) })));
  }
  found.sort((a, b) => compareStrings(a.file, b.file) || a.line - b.line || a.col - b.col);
  // OPA looks for shadowed root documents in a stage of its own, before it rewrites the locals.
  raise(found.filter((e) => e.message.startsWith('variables must not shadow')));
  raise(found);
  const query = new Locals('localq', true);
  query.scoped(() => query.body(program.query), () => program.query);
  raise(query.errors);
  const undefinedCalls = [...locals.undefined, ...query.undefined];
  if (undefinedCalls.length > 0) throw compileErrors(undefinedCalls.map((message) => ({ code: CODES.type, message })));
}
