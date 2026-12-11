// The Rego text of terms and refs for L035-type-check's messages: OPA's ast.Term String() and ast.Ref String()
// as the type checker's errors quote them (`undefined ref: x[plus(1, 2)].z`, `undefined function data.test[k]`).
// A call writes in call form, a string segment that is a plain identifier and not a keyword is dotted, every
// other segment is bracketed, and a wildcard variable writes as `_`.

import { KEYWORDS } from '../../core/syntax.js';
import { entriesInOrder, inOrder } from '../../core/term-order.js';
import { textOf } from '../../core/text.js';

const KEYWORD_SET = new Set(KEYWORDS);
const IDENT = /^[A-Za-z_][A-Za-z0-9_]*$/;

/** The source name of variable `name`: a generated wildcard name (`_$<n>`) writes as `_`. */
export const varText = (name) => (name.startsWith('_$') ? '_' : name);

function literalText(lit) {
  switch (lit.kind) {
    case 'Expr':
      return termText(lit.term);
    case 'Some':
      return `some ${lit.vars.map((v) => varText(v.name)).join(', ')}`;
    case 'SomeIn':
    case 'Every': {
      const head = lit.key ? `${termText(lit.key)}, ${termText(lit.value)}` : termText(lit.value);
      const word = lit.kind === 'Every' ? 'every' : 'some';
      const body = lit.kind === 'Every' ? ` { ${lit.body.map(literalText).join('; ')} }` : '';
      return `${word} ${head} in ${termText(lit.domain)}${body}`;
    }
    case 'And':
    case 'Or': {
      const word = lit.kind === 'And' ? 'and' : 'or';
      return `${lit.left.map(literalText).join('; ')} ${word} ${lit.right.map(literalText).join('; ')}`;
    }
    default:
      return lit.text ?? '';
  }
}

/** The Rego text of term `t`, as OPA's ast.Term String() writes it. */
export function termText(t) {
  switch (t.kind) {
    case 'Scalar':
      return textOf(t.value);
    case 'Var':
      return varText(t.name);
    case 'Ref':
      return refText(t);
    case 'Call':
      return `${refText(t.fn)}(${t.args.map(termText).join(', ')})`;
    case 'ArrayTerm':
      return `[${t.items.map(termText).join(', ')}]`;
    case 'SetTerm':
      return t.items.length === 0 ? 'set()' : `{${inOrder(t.items).map(termText).join(', ')}}`;
    case 'ObjectTerm':
      return `{${entriesInOrder(t.entries).map(([k, v]) => `${termText(k)}: ${termText(v)}`).join(', ')}}`;
    case 'ArrayCompr':
      return `[${termText(t.term)} | ${t.body.map(literalText).join('; ')}]`;
    case 'SetCompr':
      return `{${termText(t.term)} | ${t.body.map(literalText).join('; ')}`;
    case 'ObjectCompr':
      return `{${termText(t.key)}: ${termText(t.value)} | ${t.body.map(literalText).join('; ')}`;
    default:
      return t.text ?? '';
  }
}

function segmentText(seg) {
  if (seg.kind === 'Scalar') {
    const v = seg.value;
    return typeof v === 'string' && IDENT.test(v) && !KEYWORD_SET.has(v) ? `.${v}` : `[${textOf(v)}]`;
  }
  return `[${termText(seg)}]`;
}

/** The Rego text of ref `ref`, as OPA's ast.Ref String() writes it. */
export function refText(ref) {
  const head = ref.head.kind === 'Var' ? varText(ref.head.name) : termText(ref.head);
  return head + ref.path.map(segmentText).join('');
}
