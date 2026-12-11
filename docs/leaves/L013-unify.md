# L013-unify

Unification `=` and destructuring `:=`.

`eq` unifies its two terms pair by pair: unbound variables on either side bind, arrays and objects destructure
as patterns, refs and calls evaluate. A pair of two unbound sides waits until another pair binds one
(`[x, y] = [y, 1]` binds both); a variable met by a composite term is bound to the composite built from fresh
variables unified with its elements, so a waiting pair inside it can still bind. Object keys evaluate when
their pair is reached — a key variable never binds by unification — and of two entries with one key the last
value term stands. A set's elements never bind an unbound variable.

A pair whose sides differ in kind, an array pair of different lengths and an object pair of different key
sets are OPA's `match error` (`rego_type_error`), not a plain failure — except under a ref into the base data
or input, where the branch simply does not match, and under a rule ref, where the error stands only when every
branch mismatches. Two empty sets are that error when their pair is reached by unifying terms
(`[set()] = [set()]`), and compare equal when reached from a known value (`x = [set()]`); how a variable's
value was bound decides which (`s := set(); s = set()` errors, `x = data.a; x = [1]` is undefined). A ref at
the top of an `eq` unifies strictly, its value descending pair by pair.

`match` of array, object and set terms is the same unification against a known value without the error, which
is what destructuring `:=` uses. OPA's safety judgement of `eq` — pair by pair, iterated to a fixpoint — is
applied as a review of the seed's unsafe-variable refusal, so `{"a": x, "b": 1} = {"a": 1, "b": y}` is safe.
