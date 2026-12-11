# L035-type-check

The type checker (DESIGN.md "Compile stages"): the `functions` and `types` stages, checked the way OPA
v1.23.0 checks them.

## What it registers

- `functions` — every call names a builtin, a function rule, or a `:=`-declared local (the locals stage
  owns that error), and takes the arguments its declaration allows: `undefined function <ref>`,
  `<name>: arity mismatch`, `function <path> has arity <n>, got <m> argument(s)`. Function definitions
  that disagree on arity are `conflicting rules <path> found`, reported first, as OPA reports them.
- `types` — every rule and the query type-check against the catalogue's declarations and the rules'
  inferred types: `<name>: invalid argument(s)`, `<name>: too few/too many arguments`, `match error`,
  `undefined ref: <ref>`, `function <ref> used as reference, not called`.

## How it checks

Rules are checked in dependency order (a rule that reads another rule sees its type; independent rules
keep source order, so `data[1]` is an undefined ref only once a rule has made `data` known), each rule's
head type is inserted into a type tree, and the query is checked last. A rule with a type error is
recorded at type `any`, so its readers do not collect errors of their own. Errors are reported in rule
order, head before body, and within a literal in OPA's order: closure errors, then ref errors, then the
expression's own, with an expression error caused by an unknown type dropped when a closure or ref error
in the same literal already explains it.

The type algebra mirrors OPA's: unions need one member to fit, object types carry static properties and
a dynamic part, an array index selects only when its text is an integer in int64 range, and a set
selection answers the key's own type when the set may hold it. `every` bodies are checked the way OPA
checks them: each literal in isolation, pattern variables at `any`, call results typing nothing.

## Living with the modules stage

The modules stage answers some type questions shallowly while it runs its own families, and a few of its
answers are ones the full checker would not give (a default value joining a rule's union, the singular
`got 1 argument`, a complete rule called as a function). When a modules-stage type error is not a
conflicting-rules error, this leaf sets it aside through the compiler's stage review and answers in
OPA's order instead: undefined functions and arity, then the unsafe and recursion checks the modules
stage may not have reached, then types. The eq-safety slice also runs there: a `=` or `:=` whose sides
cannot match in shape binds nothing, so the variables it alone would bind are unsafe, as OPA's safety
stage reports before its type checker runs.
