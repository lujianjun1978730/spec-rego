// How a result shows a composite key. OPA writes the key's JSON text as Go's encoder does, which escapes `<`, `>`, `&`,
// U+2028 and U+2029 in it, and no such character anywhere else. A key with one of them is given to the result as the
// string it is shown as; the program itself never sees it.

import { afterStages } from '../../core/compile.js';
import { intercept } from '../../core/eval.js';
import { isArray, isObject, isSet, isString, objectOf } from '../../core/value.js';

const ESCAPED = /[<>&\u2028\u2029]/g;

const goString = (text) => (
  JSON.stringify(text).replace(ESCAPED, (ch) => `\\u${ch.charCodeAt(0).toString(16).padStart(4, '0')}`));

// The JSON text Go's encoder gives `value`.
function goText(value) {
  if (isArray(value)) return `[${value.map(goText).join(',')}]`;
  if (isSet(value)) return `[${[...value.values()].map(goText).join(',')}]`;
  if (isObject(value)) {
    const pairs = [...value.entries()].map(([key, v]) => [isString(key) ? key : goText(key), v]);
    return `{${pairs.map(([key, v]) => `${goString(key)}:${goText(v)}`).join(',')}}`;
  }
  if (isString(value)) return goString(value);
  return value?.text ?? String(value);
}

const isComposite = (value) => isArray(value) || isObject(value) || isSet(value);

// Whether a string somewhere in the document `value` has a character Go escapes.
function hasEscaped(value) {
  if (isString(value)) return value.search(ESCAPED) >= 0;
  if (isArray(value)) return value.some(hasEscaped);
  if (isSet(value)) return [...value.values()].some(hasEscaped);
  return isObject(value) && [...value.entries()].some((pair) => pair.some(hasEscaped));
}

const shownAs = new WeakMap();

function shownParts(value) {
  if (!isObject(value)) {
    const items = isArray(value) ? value : [...value.values()];
    const copies = items.map(shown);
    return copies.every((item, i) => item === items[i]) ? value : copies;
  }
  const entries = [...value.entries()];
  const pairs = entries.map(([key, v]) => [isComposite(key) && hasEscaped(key) ? goText(key) : key, shown(v)]);
  return pairs.every(([key, v], i) => key === entries[i][0] && v === entries[i][1]) ? value : objectOf(pairs);
}

// The document `value` as a result shows it, `value` itself when that is how it stands; a set as the array of its
// elements, whose order it keeps.
function shown(value) {
  if (!isComposite(value)) return value;
  if (!shownAs.has(value)) shownAs.set(value, shownParts(value));
  return shownAs.get(value);
}

const ends = new WeakSet();
const tops = new WeakSet();

// The literals of the query: the value of each term is a result's, and so is what its last one leaves bound.
afterStages(({ query }) => {
  for (const { kind, term } of query) if (kind === 'Expr') tops.add(term);
  const last = query.at(-1);
  if (last !== undefined) ends.add(last).add(last.term ?? last);
});

function showBindings(env) {
  return env.names().reduce((e, name) => {
    const value = env.lookup(name);
    return shown(value) === value ? e : e.bind(name, shown(value));
  }, env);
}

intercept('literal', 'Expr', function* showLast(literal, env, next) {
  for (const e of next()) yield ends.has(literal) ? showBindings(e) : e;
});

function* showTop(term, results) {
  for (const [value, env] of results) yield [shown(value), ends.has(term) ? showBindings(env) : env];
}

/** Puts the query's own terms through the above. To be called once every evaluation of a term is registered. */
export function showResults() {
  for (const kind of ['Ref', 'Call', 'Var', 'ArrayTerm', 'ObjectTerm', 'SetTerm']) {
    intercept('node', kind, (term, env, next) => (tops.has(term) ? showTop(term, next()) : next()));
  }
}
