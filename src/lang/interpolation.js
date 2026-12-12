// L036-interpolation: Template strings `$"…{expr}…"` and `` $`…` ``: values as text, escapes, undefined parts.
// Its row is in DESIGN.md "Leaves".
//
// The lexeme scans the whole template into one `template` token whose value is {multiline, parts}: literal
// strings (escapes decoded, `\{` a literal brace in both forms) alternating with the source text of each
// `{expr}`. The term syntax then parses each expression source as a one-literal query and keeps its term, so
// a part is any term OPA allows there (a call, an infix, a comprehension, a nested template); `=`, `:=`,
// `not`, `some` and `every` are refused with OPA's messages, and a trailing `with` rides on a wrapping
// internal.template_string call for the evaluator below to apply. Evaluation renders each part in order: a
// string as itself, any other value in its Rego text (core/text.js), and a part with no value (undefined,
// or a builtin error strict mode does not raise) as `<undefined>`, the template itself always defined.

import { evalLiteral, evaluate } from '../core/eval.js';
import { CODES, RegoError, regoError } from '../core/errors.js';
import { defineBuiltin, defineLexeme, defineMatch, defineNode, defineSyntax } from '../core/registry.js';
import { textOf } from '../core/text.js';
import { parseQuery } from '../parser/parser.js';

const ESCAPES = { '"': '"', '\\': '\\', '/': '/', b: '\b', f: '\f', n: '\n', r: '\r', t: '\t' };
const HEX4 = /^[0-9a-fA-F]{4}$/;

function fail(message) {
  throw regoError(CODES.parse, message);
}

// The scanner helpers below walk the lexer's scanner over a template and everything nested in its
// expressions, without interpreting it: strings, raw strings and nested templates are skipped whole, so a
// brace inside one never opens or closes an expression.

function skipQuoted(s) {
  s.advance(); // opening "
  while (!s.eof()) {
    const ch = s.peek();
    if (ch === '"') {
      s.advance();
      return;
    }
    if (ch === '\n') fail('non-terminated string');
    s.advance();
    if (ch === '\\') {
      if (s.eof()) break;
      s.advance();
    }
  }
  fail('non-terminated string');
}

function skipRaw(s) {
  s.advance(); // opening `
  while (!s.eof()) {
    if (s.advance() === '`') return;
  }
  fail('non-terminated string');
}

function skipTemplate(s) {
  s.advance(); // $
  const quote = s.advance(); // " or `
  while (!s.eof()) {
    const ch = s.peek();
    if (ch === quote) {
      s.advance();
      return;
    }
    if (quote === '"' && ch === '\n') fail('non-terminated string');
    if (ch === '\\' && s.peek(1) === '{') {
      s.advance();
      s.advance();
    } else if (quote === '"' && ch === '\\') {
      s.advance();
      if (!s.eof()) s.advance();
    } else if (ch === '{') {
      skipExpression(s);
    } else {
      s.advance();
    }
  }
  fail('non-terminated string');
}

// s is at the `{` opening an expression; leaves it just past the matching `}`.
function skipExpression(s) {
  let depth = 0;
  while (!s.eof()) {
    const ch = s.peek();
    if (ch === '"') skipQuoted(s);
    else if (ch === '`') skipRaw(s);
    else if (ch === '$' && (s.peek(1) === '"' || s.peek(1) === '`')) skipTemplate(s);
    else if (ch === '#') {
      while (!s.eof() && s.peek() !== '\n') s.advance();
    } else {
      s.advance();
      if (ch === '{') depth += 1;
      else if (ch === '}') {
        depth -= 1;
        if (depth === 0) return;
      }
    }
  }
  fail('non-terminated string');
}

function readEscape(s) {
  if (s.eof()) fail('non-terminated string');
  const ch = s.advance();
  if (ESCAPES[ch] !== undefined) return ESCAPES[ch];
  if (ch !== 'u') fail('illegal escape sequence');
  const hex = s.source.slice(s.pos, s.pos + 4);
  if (!HEX4.test(hex)) fail('illegal escape sequence');
  for (let i = 0; i < 4; i += 1) s.advance();
  return String.fromCharCode(parseInt(hex, 16));
}

function lexTemplate(s, nl) {
  const { pos: start, line, col } = s;
  s.advance(); // $
  const quote = s.advance(); // " or `
  const multiline = quote === '`';
  const parts = [];
  let literal = '';
  const flush = () => {
    if (literal !== '' || parts.length === 0) parts.push(literal);
    literal = '';
  };
  for (;;) {
    if (s.eof()) fail('non-terminated string');
    const ch = s.peek();
    if (ch === quote) {
      s.advance();
      flush();
      const value = { multiline, parts };
      return { type: 'template', value, text: s.source.slice(start, s.pos), start, end: s.pos, line, col, nl };
    }
    if (!multiline && ch === '\n') fail('non-terminated string');
    if (ch === '\\' && s.peek(1) === '{') {
      s.advance();
      s.advance();
      literal += '{';
    } else if (!multiline && ch === '\\') {
      s.advance();
      literal += readEscape(s);
    } else if (ch === '{') {
      const exprStart = s.pos;
      skipExpression(s);
      const source = s.source.slice(exprStart + 1, s.pos - 1);
      if (source.trim() === '') fail('empty template-string expression');
      flush();
      parts.push({ expr: source });
    } else {
      const at = s.pos;
      s.advance();
      literal += s.source.slice(at, s.pos);
    }
  }
}

// A part's expression source parsed as a query of one literal. Wildcards are renamed apart per part, as
// each source parses on its own and would otherwise reuse the same `_$0`.
function renameWildcards(node, tag) {
  if (Array.isArray(node)) return node.map((item) => renameWildcards(item, tag));
  if (node === null || typeof node !== 'object') return node;
  if (node.kind === undefined && node.target === undefined) return node; // a scalar's value, e.g. a RegoNumber
  const out = {};
  for (const [key, value] of Object.entries(node)) out[key] = renameWildcards(value, tag);
  if (out.kind === 'Var' && /^_\$\d+$/.test(out.name)) out.name = `_$t${tag}_${out.name.slice(2)}`;
  return out;
}

const REFUSED = {
  Some: "unexpected 'some' in template-string expression",
  SomeIn: "unexpected 'some' in template-string expression",
  Every: "unexpected 'every' in template-string expression",
};

function parsePart(source, tag) {
  const literals = parseQuery(source);
  if (literals.length !== 1) fail('unexpected expression in template-string expression');
  const [literal] = renameWildcards(literals, tag);
  if (literal.negated) fail("unexpected negation ('not') in template-string expression");
  if (REFUSED[literal.kind] !== undefined) fail(REFUSED[literal.kind]);
  if (literal.kind !== 'Expr') fail('unexpected expression in template-string expression');
  const { term } = literal;
  if (term.kind === 'Call' && term.infix === '=') {
    fail("unexpected unification ('=') in template-string expression");
  }
  if (term.kind === 'Call' && term.infix === ':=') {
    fail("unexpected assignment (':=') in template-string expression");
  }
  if (literal.with.length === 0) return term;
  return {
    kind: 'Call',
    text: source,
    fn: { kind: 'Ref', text: 'internal.template_string', head: { kind: 'Var', name: 'internal', text: 'internal' }, path: [{ kind: 'Scalar', value: 'template_string', text: 'template_string' }] },
    args: [{ kind: 'ArrayTerm', text: source, items: [term] }],
    target: null,
    infix: null,
    with: literal.with,
  };
}

function parseTemplate(p, tok) {
  const parts = tok.value.parts.map((part, i) => (typeof part === 'string' ? part : parsePart(part.expr, `${tok.start}_${i}`)));
  return { kind: 'Template', text: tok.text, parts, multiline: tok.value.multiline };
}

const render = (value) => (typeof value === 'string' ? value : textOf(value));

// The [text, env] pairs of one expression part: its value rendered, or `<undefined>` with the env
// unchanged when it has none. A part carrying `with` modifiers is evaluated as a literal that binds its
// value to a name no source can write, so the modifiers apply exactly as a body's do.
function* partValues(part, env) {
  let any = false;
  try {
    yield* partValuesInner(part, env, () => { any = true; });
  } catch (err) {
    const builtin = err instanceof RegoError
      && (err.code === CODES.evalBuiltin || err.code === CODES.evalType);
    if (!builtin || env.ctx.strict) throw err;
  }
  if (!any) yield ['<undefined>', env];
}

function* partValuesInner(part, env, mark) {
  if (part.with?.length > 0) {
    const name = '_$template_value';
    const bind = {
      kind: 'Call',
      text: part.text,
      fn: { kind: 'Ref', text: 'eq', head: { kind: 'Var', name: 'eq', text: 'eq' }, path: [] },
      args: [part.args[0].items[0], { kind: 'Var', name, text: '_' }],
      target: { kind: 'builtin', name: 'eq' },
      infix: '=',
    };
    const literal = { kind: 'Expr', text: part.text, term: bind, negated: false, with: part.with };
    for (const e of evalLiteral(literal, env)) {
      mark();
      yield [render(e.lookup(name)), env];
    }
  } else {
    for (const [value, e] of evaluate(part, env)) {
      mark();
      yield [render(value), e];
    }
  }
}

function* evalTemplate(node, env, index = 0, acc = '') {
  if (index === node.parts.length) {
    yield [acc, env];
    return;
  }
  const part = node.parts[index];
  if (typeof part === 'string') {
    yield* evalTemplate(node, env, index + 1, acc + part);
    return;
  }
  for (const [text, e] of partValues(part, env)) {
    yield* evalTemplate(node, e, index + 1, acc + text);
  }
}

// A template as a pattern (a function argument): the literal parts anchor the value, an evaluated part
// must render as the text at its place, and an unbound variable part captures the substring between its
// anchors, shortest first, as OPA's rewritten equality binds it once the body has spoken for it.
function* matchTemplate(node, value, env, index = 0, pos = 0) {
  if (typeof value !== 'string') return;
  if (index === node.parts.length) {
    if (pos === value.length) yield env;
    return;
  }
  const part = node.parts[index];
  if (typeof part === 'string') {
    if (value.startsWith(part, pos)) yield* matchTemplate(node, value, env, index + 1, pos + part.length);
    return;
  }
  if (part.kind === 'Var' && env.lookup(part.name) === undefined) {
    for (let end = pos; end <= value.length; end += 1) {
      yield* matchTemplate(node, value, env.bind(part.name, value.slice(pos, end)), index + 1, end);
    }
    return;
  }
  for (const [text, e] of partValues(part, env)) {
    if (value.startsWith(text, pos)) yield* matchTemplate(node, value, e, index + 1, pos + text.length);
  }
}

defineLexeme('$', lexTemplate);
defineSyntax('term', 'template', parseTemplate);
defineNode('Template', evalTemplate);
defineMatch('Template', matchTemplate);
defineBuiltin('internal.template_string', {
  fn: (vals) => vals[0].map(render).join(''),
});
