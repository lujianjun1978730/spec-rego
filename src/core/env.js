// The state of an evaluation (DESIGN.md "Evaluation"). A Context is one query's world: the compiled program, the base
// data and the input, the strict-builtin-errors switch, the cache of rule values and the builtin errors set aside.
// `with` evaluates under a derived Context (other documents, other functions, a fresh cache). An Env is a Context and
// the variable bindings at one point of a body: persistent, so bind() returns a new Env and changes nothing, and a
// backtracking evaluator can keep every Env it was handed.

import { InternalError } from './errors.js';
import { ruleOf } from './registry.js';

class RuleCache {
  #ctx;
  #store = new Map();

  constructor(ctx) {
    this.#ctx = ctx;
  }

  has(rs) {
    if (this.#store.has(rs)) return true;
    if (rs !== null && typeof rs === 'object' && (rs.kind === 'set' || rs.kind === 'complete')) {
      const entry = ruleOf(rs.kind);
      if (entry !== null && typeof entry === 'object' && typeof entry.value === 'function') {
        const val = entry.value(rs, this.#ctx);
        this.#store.set(rs, val);
        return true;
      }
    }
    return false;
  }

  get(rs) {
    return this.#store.get(rs);
  }

  set(rs, val) {
    this.#store.set(rs, val);
    return this;
  }

  delete(rs) {
    return this.#store.delete(rs);
  }

  clear() {
    this.#store.clear();
  }

  get size() {
    return this.#store.size;
  }
}

export class Context {
  /**
   * `program` the compiled program (core/compile.js); `data` the base document (a RegoObject); `input` the input
   * document, or undefined when there is none; `strict` whether a builtin's error stops the query
   * (`--strict-builtin-errors`); `overrides` what `with` replaced (null, or the with leaves' own record).
   */
  constructor({ program, data, input, strict = false, overrides = null, builtinErrors = [] }) {
    this.program = program;
    this.data = data;
    this.input = input;
    this.strict = strict;
    this.overrides = overrides;
    this.cache = new RuleCache(this);
    this.builtinErrors = builtinErrors;
  }

  /** A Context like this one with `changes` applied and an empty cache; builtin errors are still collected here. */
  derive(changes) {
    const { program, data, input, strict, overrides, builtinErrors } = this;
    return new Context({ program, data, input, strict, overrides, ...changes, builtinErrors });
  }
}

class Frame {
  constructor(name, value, next) {
    this.name = name;
    this.value = value;
    this.next = next;
    Object.freeze(this);
  }
}

export class Env {
  constructor(ctx, frame = null) {
    this.ctx = ctx;
    this.frame = frame;
    Object.freeze(this);
  }

  /** The Env of `ctx` with nothing bound. */
  static of(ctx) {
    return new Env(ctx);
  }

  /** The value bound to `name`, or undefined when it is unbound. */
  lookup(name) {
    for (let f = this.frame; f !== null; f = f.next) if (f.name === name) return f.value;
    return undefined;
  }

  /** Whether `name` is bound. */
  isBound(name) {
    return this.lookup(name) !== undefined;
  }

  /** This Env with `name` bound to `value` (a Rego value). */
  bind(name, value) {
    if (value === undefined) throw new InternalError(`${name} bound to undefined`);
    return new Env(this.ctx, new Frame(name, value, this.frame));
  }

  /** These bindings under another Context. */
  withContext(ctx) {
    return new Env(ctx, this.frame);
  }

  /** Every bound name, each once, innermost first. */
  names() {
    const out = [];
    for (let f = this.frame; f !== null; f = f.next) if (!out.includes(f.name)) out.push(f.name);
    return out;
  }
}
