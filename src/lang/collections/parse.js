// The composite terms' syntax. Elements are separated by commas, one more allowed after the last and one before the
// first. A `|` after a first element that is a term of its own, no operator in it and no comma before it, makes the
// composite a comprehension, the registry's `comprehension` entry's to read; what follows it being no body but a list,
// `[a | b, c]`, the `|` is the operator after all.

import { CODES } from '../../core/errors.js';
import { syntaxOf } from '../../core/registry.js';
import { TERM_POWER } from '../../core/syntax.js';

// The comprehension of the one `kind` whose first element is read and whose `|` is the current token, or null when a
// list goes on there instead.
function comprehension(p, kind, first, open) {
  p.next();
  const parse = syntaxOf('comprehension', kind);
  if (parse === undefined) p.fail(`unexpected | after the first element of ${kind}`);
  try {
    return parse(p, first, open);
  } catch (err) {
    if (err.code !== CODES.parse || !p.at(',')) throw err;
    return null;
  }
}

/**
 * Reads the first element of a composite: {first}, or {term}, the whole comprehension
 * `comprehend(first)` made of it. `ends` are the tokens an element may stand before.
 */
function leading(p, ends, comprehend) {
  const mark = p.mark();
  const first = p.parseTerm(TERM_POWER);
  if (ends.some((end) => p.at(end))) return { first };
  const term = comprehend !== null && p.at('|') ? comprehend(first) : null;
  if (term !== null) return { term };
  p.reset(mark);
  return { first: p.parseTerm() };
}

// The elements `read` reads after `first` up to the token `close`, which is consumed.
function elements(p, first, close, read) {
  const items = [first];
  while (!p.accept(close)) {
    p.expect(',');
    if (!p.at(close)) items.push(read());
  }
  return items;
}

/** `[a, b]`, its `[` the token `open`. */
export function parseArray(p, open) {
  const node = (items) => ({ kind: 'ArrayTerm', text: p.text(open), items });
  if (p.accept(']')) return node([]);
  const listed = p.accept(',');
  const { first, term } = leading(p, [',', ']'], listed ? null : (head) => comprehension(p, 'array', head, open));
  return term ?? node(elements(p, first, ']', () => p.parseTerm()));
}

function parseEntry(p) {
  const key = p.parseTerm();
  p.expect(':');
  return [key, p.parseTerm()];
}

// The object or object comprehension whose first key is `key`, the `:` after it the current token.
function parseObject(p, open, key, listed) {
  p.expect(':');
  const comprehend = listed ? null : (value) => comprehension(p, 'object', [key, value], open);
  const { first, term } = leading(p, [',', '}'], comprehend);
  if (term !== undefined) return term;
  const entries = elements(p, [key, first], '}', () => parseEntry(p));
  return { kind: 'ObjectTerm', text: p.text(open), entries };
}

/** `{}`, `{k: v}` or `{a, b}`, its `{` the token `open`. */
export function parseBraces(p, open) {
  if (p.accept('}')) return { kind: 'ObjectTerm', text: p.text(open), entries: [] };
  const listed = p.accept(',');
  const { first, term } = leading(p, [',', '}', ':'], listed ? null : (head) => comprehension(p, 'set', head, open));
  if (term !== undefined) return term;
  if (p.at(':')) return parseObject(p, open, first, listed);
  const items = elements(p, first, '}', () => p.parseTerm());
  return { kind: 'SetTerm', text: p.text(open), items };
}

/** `set()`, its `set` the token `open`. */
export function parseEmptySet(p, open) {
  if (p.peek().start !== open.end) p.fail('unexpected set');
  p.expect('(');
  p.expect(')');
  return { kind: 'SetTerm', text: p.text(open), items: [] };
}
