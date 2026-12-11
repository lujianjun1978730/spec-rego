# L019-virtual-docs

Virtual documents: a ref that stops above rules (a package as an object), variables in refs over the rule tree,
dynamic dispatch. Weight 5, layer `eval`, parents L007-complete, L009-partial-set and L010-partial-object.

## What it registers

- `hook extent`: `extent(node, ctx)`, the object of every child's document, with no base document under it.
- An interceptor in front of the evaluation of `Ref` nodes (`core/eval.js` `intercept`) that walks a ref into `data`
  over the rule tree and the base document together. Every other ref is left to the evaluation core.

## The walk

- A node holding rules answers with its rule set's value, read through the rule kinds' own evaluators and cached on
  the context; the rest of the ref walks into that value as into any value. A function is no value.
- An object rule set answers one ground key by its `lookup`, so a conflict on another key raises nothing there. A
  child document of the same key with a different value is `object keys must be unique`, as the two are one key of
  one object. Where the ref ends, or its next segment is a variable, the object rule set answers with its whole
  value, its children already part of it.
- A node holding no rules descends to the child of a ground segment. Where the ref ends, its document is the node's
  extent with the base document at that path merged under it at every depth: a rule child's value stands whole, a
  package child's document merges over the base document under it, and a base key no child answers for stands. A
  base document that is no object stands only where no child defines anything.
- A variable segment ranges over the union of the node's children and the base document's keys, in OPA's order of
  keys. Each child is walked only as its key is reached, so a conflicting or recursive rule raises its error then,
  and a rule that defines nothing binds no key.
- A segment that is itself a ref or a call is evaluated as any term, once per value it takes, so the package or
  rule a ref names may be chosen by the documents it reads: `data.test[data.cfg.k]`, `data[input.k].p`.
- A `with data.… as …` replacement shadows the rules at and below the replaced ref: an interceptor on `With`
  literals records each replaced path in the derived context's overrides, the walk reads only the replacement
  there, and a replacement below a rule node stands in that node's value at its own path. Real base keys never
  shadow; they merge under the extent as above.

## Notes

- The whole value of an object rule set is read through its landed evaluator, cached by a cache wrapper installed
  on the context, as L010-partial-object's own ref wrapper does for the core's walk, which this walk stands in
  front of.
- Undefined is no pair, as everywhere: a ref into a path no rule and no base document defines, a ref through a
  scalar, and a ref to a rule that defines nothing are all undefined.
