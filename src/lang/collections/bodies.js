// A rule whose body is an object, `p if {"a": input.x}`. The parser reads the `{` after `if` as the start of a body;
// where a `:` follows the first term, the braces are an object's, and the body is that one term.

import { defineSyntax } from '../../core/registry.js';
import { ASSIGN, UNIFY } from '../../core/syntax.js';
import { makeBuiltinRef, tryCommaIn } from '../../parser/expr.js';

const literalOf = (p, start, term) => ({ kind: 'Expr', text: p.text(start), term, negated: false, with: [] });

// The literal that starts at `start`, the parser just past it, as the parser reads one of no leaf's.
function plainLiteral(p, start) {
  const term = tryCommaIn(p, p.parseTerm());
  if (!p.at('=') && !p.at(':=')) return literalOf(p, start, term);
  const op = p.next();
  const args = [term, p.parseTerm()];
  const fn = makeBuiltinRef(op.value === ':=' ? ASSIGN : UNIFY);
  return literalOf(p, start, { kind: 'Call', text: p.text(start), fn, args, target: null, infix: op.value });
}

// Whether an object's first key stands at the parser's place, its `:` after it.
function startsObject(p) {
  try {
    p.parseTerm();
    return p.at(':');
  } catch {
    return false;
  }
}

// Whether the parser stands at the first term of a rule's `if {`, one of an `else` aside: that takes no object.
function opensBody(p) {
  if (p.peek(-1)?.value !== '{' || p.peek(-2)?.value !== 'if' || p.peek(-2).type !== 'keyword') return false;
  let at = -3;
  while (p.peek(at) !== undefined && p.peek(at).value !== 'else' && !p.peek(at).nl) at -= 1;
  return p.peek(at)?.value !== 'else';
}

// Reads a literal that starts with none of the words a leaf owns: the object it opens, when it stands first in `if {`.
// The closing brace is left to the parser, which ends the body with it.
function parseLiteral(p, start) {
  const here = p.mark();
  const first = { ...here, pos: here.pos - 1 };
  p.reset(first);
  if (!opensBody(p)) return plainLiteral(p, start);
  const isObject = startsObject(p);
  p.reset(first);
  if (!isObject) return plainLiteral(p, start);
  p.reset({ ...first, pos: first.pos - 1 });
  const open = p.peek();
  const literal = literalOf(p, open, p.parseTerm());
  const end = p.mark();
  p.reset({ ...end, pos: end.pos - 1 });
  return literal;
}

for (const key of ['string', 'number', 'true', 'false', 'null', 'ident', '[', '-']) defineSyntax('literal', key, parseLiteral);
