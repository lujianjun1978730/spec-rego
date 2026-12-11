// The term checker of L035-type-check: a type environment over the type tree, the type of every term, and
// the checking of every call against its declaration. The semantics follow OPA v1.23.0's v1/ast/check.go
// (Apache-2.0, Copyright The OPA Authors); the code is this leaf's own. Errors are recorded per literal in
// three buckets (closures, refs, the expression itself) as OPA's CheckBody orders them.

import { catalogueEntry } from '../../core/catalogue.js';
import { entriesInOrder } from '../../core/term-order.js';
import { keyOf, typeName } from '../../core/value.js';
import { patternVars } from '../modules/safety.js';
import { refText } from './text.js';
import { checkRef, checkRefLeaf, getByRef, putPath } from './tree.js';
import {
  A, B, arrayType, isNilType, keysOf, objectType, or, scalarType, setType, valuesOf,
} from './types.js';
import { constValue, fromCore, isConstantTerm, selectRef, unifies } from './types-ops.js';
import { checkBody } from './body.js';
import { err } from './shared.js';
import { memberOperand, unify1, unify2 } from './unify.js';
/** A type environment: the type tree layers, the variable types in scope, and the errors found so far. */
export class Env {
  constructor(layers, shared) {
    this.layers = layers;
    this.vars = new Map();
    this.declared = new Set();
    this.errors = [];
    this.buckets = null;
    this.bucketStack = [];
    this.isolated = false;
    this.shared = shared ?? { callTypes: new Map(), comprTypes: new Map(), checkedRefs: new Set() };
  }

  varType(name) {
    return this.vars.get(name) ?? null;
  }

  setVar(name, tpe) {
    if (tpe === null) this.vars.delete(name);
    else this.vars.set(name, tpe);
  }

  refError(message) {
    this.buckets.ref.push(err(message));
  }

  child() {
    const env = new Env(this.layers, this.shared);
    env.vars = new Map(this.vars);
    env.declared = new Set(this.declared);
    env.errors = this.errors;
    return env;
  }

  isolatedEnv(pattern) {
    const env = new Env(this.layers, this.shared);
    env.errors = this.errors;
    env.declared = new Set(this.declared);
    env.isolated = true;
    for (const v of pattern) env.vars.set(v, A);
    return env;
  }

  beginLiteral() {
    this.bucketStack.push(this.buckets);
    this.buckets = { closure: [], ref: [], expr: [] };
  }
  endLiteral() {
    const b = this.buckets;
    this.buckets = this.bucketStack.pop() ?? null;
    const explained = b.closure.length > 0 || b.ref.length > 0;
    this.errors.push(...b.closure, ...b.ref, ...b.expr.filter((e) => !(explained && e.nilCaused)));
  }
  exprError(e) {
    this.buckets.expr.push(e);
  }

  termType(term) {
    switch (term.kind) {
      case 'Scalar':
        return scalarType(term.value);
      case 'Var':
        return this.varType(term.name);
      case 'Ref':
        return this.refType(term);
      case 'Call':
        return this.callType(term);
      case 'ArrayTerm':
        return arrayType(term.items.map((t) => this.termType(t)), null);
      case 'SetTerm': {
        let of = null;
        for (const t of term.items) of = or(of, this.termType(t));
        return setType(of);
      }
      case 'ObjectTerm':
        return this.objectTermType(term);
      case 'ArrayCompr':
      case 'SetCompr':
      case 'ObjectCompr':
        return this.comprType(term);
      case 'Template':
        for (const p of term.parts) if (typeof p !== 'string') this.termType(p);
        return { kind: 'string' };
      default:
        return null;
    }
  }

  objectTermType(term) {
    const props = new Map();
    let dynamic = null;
    for (const [k, v] of entriesInOrder(term.entries)) {
      if (isConstantTerm(k) && jsonKeyable(constValue(k))) {
        props.set(keyOf(constValue(k)), { key: constValue(k), value: this.termType(v) });
      } else {
        dynamic = { key: this.termType(k), value: this.termType(v) };
      }
    }
    return objectType([...props.values()], dynamic);
  }

  refType(ref) {
    if (ref.head.kind !== 'Var') {
      const headType = this.termType(ref.head);
      const tpe = selectRef(headType, ref.path);
      if (!this.shared.checkedRefs.has(ref)) {
        this.shared.checkedRefs.add(ref);
        if (tpe !== null && tpe.kind === 'function') {
          this.refError(`function ${refText(ref)} used as reference, not called`);
        } else {
          checkRefLeaf(this, headType, ref.path, 0, refText(ref));
        }
      }
      return tpe;
    }
    if (!this.shared.checkedRefs.has(ref)) {
      this.shared.checkedRefs.add(ref);
      checkRef(this, ref);
    }
    return getByRef(this, ref);
  }

  comprType(term) {
    const cached = this.shared.comprTypes.get(term);
    if (cached !== undefined) return cached;
    const inner = this.child();
    inner.errors = [];
    checkBody(inner, term.body);
    inner.beginLiteral();
    let tpe;
    if (term.kind === 'ArrayCompr') tpe = arrayType([], inner.termType(term.term));
    else if (term.kind === 'SetCompr') tpe = setType(inner.termType(term.term));
    else tpe = objectType([], { key: inner.termType(term.key), value: inner.termType(term.value) });
    inner.endLiteral();
    this.buckets.closure.push(...inner.errors);
    this.shared.comprTypes.set(term, tpe);
    return tpe;
  }

  callType(call) {
    const cached = this.shared.callTypes.get(call);
    if (cached !== undefined) return this.isolated ? null : cached;
    const argTypes = call.args.map((a) => this.termType(a));
    const tpe = this.checkCall(call, argTypes);
    this.shared.callTypes.set(call, tpe);
    return this.isolated ? null : tpe;
  }

  checkCall(call, argTypes) {
    const { target } = call;
    if (target === null) {
      if (!(call.fn.path.length === 0 && this.declared.has(call.fn.head.name))) {
        this.exprError(err(`undefined function ${refText(call.fn)}`));
      }
      return null;
    }
    if (target.kind === 'builtin') return this.checkBuiltin(call, argTypes, target.name);
    return this.checkFunctionCall(call, argTypes);
  }

  checkBuiltin(call, argTypes, name) {
    if (name === 'eq') return this.checkEq(call, argTypes, false);
    if (name === 'assign') return this.checkEq(call, argTypes, true);
    const decl = catalogueEntry(name).decl;
    const fargs = decl.args.map(fromCore);
    const result = fromCore(decl.result);
    if (name === 'internal.member_2' || name === 'internal.member_3') {
      this.checkMember(call, argTypes, name === 'internal.member_3');
    }
    return this.checkArgs(call, argTypes, name, fargs, result);
  }

  checkEq(call, argTypes, isAssign) {
    if (call.args.length !== 2) {
      this.exprError(err(`eq: ${call.args.length < 2 ? 'too few' : 'too many'} arguments`));
      return null;
    }
    let [typeA, typeB] = argTypes;
    if (isAssign) {
      const vars = [];
      patternVars(call.args[0], vars);
      for (const v of vars) this.vars.delete(v);
      typeA = this.termType(call.args[0]);
    }
    if (!unify2(this, call.args[0], typeA, call.args[1], typeB)) {
      this.exprError(err('match error', isNilType(typeA) || isNilType(typeB)));
      return null;
    }
    return B;
  }

  checkMember(call, argTypes, withKey) {
    const arity = withKey ? 3 : 2;
    if (call.args.length < arity) return;
    const collection = argTypes[arity - 1];
    const values = valuesOf(collection);
    if (values === null) return;
    const bad = (term, tpe) => {
      if (!memberOperand(this, term, tpe)) this.exprError(err('match error', isNilType(this.termType(term))));
    };
    if (withKey) bad(call.args[0], keysOf(collection));
    bad(call.args[arity - 2], values);
  }

  checkFunctionCall(call, argTypes) {
    const name = refText(call.fn);
    const ftpe = getByRef(this, call.fn);
    if (ftpe === null) {
      this.exprError(err(`undefined function ${name}`));
      return null;
    }
    if (ftpe.kind === 'any' && ftpe.of.length === 0) return null;
    if (ftpe.kind !== 'function') {
      this.exprError(err(`undefined function ${name}`));
      return null;
    }
    return this.checkArgs(call, argTypes, name, ftpe.args, ftpe.result);
  }

  checkArgs(call, argTypes, name, fargs, result) {
    const all = result === null ? fargs : [...fargs, result];
    if (call.args.length > all.length) {
      this.exprError(err(`${name}: too many arguments`));
      return null;
    }
    if (call.args.length < fargs.length) {
      this.exprError(err(`${name}: too few arguments`));
      return null;
    }
    for (let i = 0; i < call.args.length; i++) {
      const pre = argTypes[i];
      if (pre !== null && !isNilType(pre) && !unifies(pre, all[i])) {
        this.exprError(err(`${name}: invalid argument(s)`, argTypes.some(isNilType)));
        return null;
      }
      if (!unify1(this, call.args[i], all[i], false)) {
        const post = call.args.map((a) => this.termType(a));
        this.exprError(err(`${name}: invalid argument(s)`, post.some(isNilType)));
        return null;
      }
    }
    return call.args.length > fargs.length ? B : result;
  }

  withEnv(mods) {
    const layer = { key: null, value: null, children: new Map() };
    let layered = false;
    for (const m of mods) {
      const valueType = this.termType(m.value);
      const targetType = m.target.head.kind === 'Var' ? getByRef(this, m.target) : null;
      if (targetType !== null && targetType.kind === 'function') {
        if (valueType !== null && valueType.kind === 'function' && !unifies(targetType, valueType)) {
          this.exprError(err(`${refText(m.target)}: arity mismatch`));
        }
        continue;
      }
      let tpe = A;
      if (targetType !== null && m.target.path.every((s) => s.kind === 'Scalar')) {
        const merged = or(targetType, valueType);
        if (merged !== null) tpe = merged;
      }
      const values = m.target.path.map((s) => s.value);
      putPath(layer, [targetHeadKey(m.target), ...values.map(keyOf)], tpe);
      layered = true;
    }
    if (!layered) return this;
    const env = this.child();
    env.layers = [...this.layers, layer];
    env.vars = this.vars;
    env.buckets = this.buckets;
    return env;
  }
}

const targetHeadKey = (target) => `v:${target.head.name}`;

function jsonKeyable(v) {
  if (v === null || typeof v === 'string' || typeof v === 'boolean' || typeName(v) === 'number') return true;
  if (Array.isArray(v)) return v.every(jsonKeyable);
  return typeName(v) === 'set' ? v.values().every(jsonKeyable) : v.entries().every(([k, val]) => jsonKeyable(k) && jsonKeyable(val));
}

