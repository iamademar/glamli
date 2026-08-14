"""Build a WEKA ``SubsetByExpression`` expression from structured filter rules.

The Data Preview filter never accepts a raw expression from the client: the
frontend sends structured rules (column/operator/value) and this module compiles
them against the dataset's stored attribute schema. That makes the WEKA
expression injection-proof by construction — column references are emitted as
positional ``ATTi`` indices derived from the schema, values are validated per
attribute type, and single quotes (WEKA's string delimiter) are rejected.

Semantics verified against weka-dev 3.9.6 (the version services/weka-api pins):

- attributes are referenced positionally, ``ATT1``..``ATTn``, 1-based, in the
  stored attribute order;
- there is no ``!=`` — inequality is ``not (ATTi = v)``, which (verified) also
  matches rows where the attribute is missing;
- comparisons never match missing values; only ``ismissing(ATTi)`` reaches them;
- nominal/string equality is ``ATTi is 'value'``, exact and case-sensitive;
- ``and`` binds tighter than ``or``, so every clause is parenthesized.
"""

from __future__ import annotations

import math
from typing import Protocol, Sequence

#: Operators applicable to numeric attributes (plus the *_missing pair).
_NUMERIC_OPS = {"eq", "neq", "gt", "gte", "lt", "lte"}
#: Operators applicable to nominal/string attributes (plus the *_missing pair).
_NOMINAL_OPS = {"is", "is_not"}
#: Operators that take no value and work on any attribute type.
_MISSING_OPS = {"is_missing", "not_missing"}

_COMPARISON = {"eq": "=", "gt": ">", "gte": ">=", "lt": "<", "lte": "<="}


class FilterRuleLike(Protocol):
    # Read-only (property) members so the protocol is covariant in these
    # attribute types: a rule whose `operator` is a narrower Literal (see
    # schemas.datasets.FilterRule) still satisfies the protocol.
    @property
    def column(self) -> str: ...
    @property
    def operator(self) -> str: ...
    @property
    def value(self) -> str | float | None: ...


class InvalidFilterRule(ValueError):
    """A filter rule is inconsistent with the dataset schema (→ HTTP 422)."""


def _format_number(value: str | float) -> str:
    """Numeric literal for the expression: finite, fixed-point (no e-notation —
    WEKA's expression parser is not verified to accept it)."""
    try:
        number = float(value)
    except (TypeError, ValueError):
        raise InvalidFilterRule(f"{value!r} is not a number")
    if not math.isfinite(number):
        raise InvalidFilterRule(f"{value!r} is not a finite number")
    if number == int(number) and abs(number) < 1e15:
        return str(int(number))
    text = f"{number:.12f}".rstrip("0").rstrip(".")
    return text or "0"


def _nominal_literal(rule: FilterRuleLike, values: list | None) -> str:
    value = rule.value
    if not isinstance(value, str) or not value.strip():
        raise InvalidFilterRule(
            f"rule on {rule.column!r} needs a non-empty text value"
        )
    if "'" in value:
        # Single quote is WEKA's string delimiter; there is no sanctioned escape.
        raise InvalidFilterRule(
            f"value for {rule.column!r} may not contain a single quote"
        )
    if values and value not in [str(v) for v in values]:
        raise InvalidFilterRule(
            f"{value!r} is not a known value of {rule.column!r}"
        )
    return f"'{value}'"


def build_subset_expression(
    rules: Sequence[FilterRuleLike],
    mode: str,
    attributes: Sequence[dict],
) -> str:
    """Compile ``rules`` into one SubsetByExpression string.

    ``attributes`` is the dataset's stored WEKA schema (``Dataset.attributes``,
    ``[{name, type, values?}]``) — its order defines the ``ATTi`` indices, so it
    must be the persisted list, not a re-projection. Raises
    :class:`InvalidFilterRule` for any rule the schema can't support.
    """
    if mode not in ("all", "any"):
        raise InvalidFilterRule(f"unknown match mode {mode!r}")

    schema: dict[str, tuple[int, str, list | None]] = {}
    for index, attr in enumerate(attributes, start=1):
        name = attr.get("name")
        if name:
            schema[name] = (index, attr.get("type") or "unknown", attr.get("values"))

    clauses: list[str] = []
    for rule in rules:
        found = schema.get(rule.column)
        if found is None:
            raise InvalidFilterRule(
                f"{rule.column!r} is not an attribute of this dataset"
            )
        index, weka_type, values = found
        att = f"ATT{index}"
        op = rule.operator

        if op in _MISSING_OPS:
            if rule.value is not None:
                raise InvalidFilterRule(f"{op!r} does not take a value")
            clause = f"ismissing({att})"
            clauses.append(f"({clause})" if op == "is_missing" else f"(not {clause})")
        elif op in _NUMERIC_OPS:
            if weka_type != "numeric":
                raise InvalidFilterRule(
                    f"{op!r} needs a numeric column; {rule.column!r} is {weka_type}"
                )
            if rule.value is None:
                raise InvalidFilterRule(f"rule on {rule.column!r} needs a value")
            number = _format_number(rule.value)
            if op == "neq":
                clauses.append(f"(not ({att} = {number}))")
            else:
                clauses.append(f"({att} {_COMPARISON[op]} {number})")
        elif op in _NOMINAL_OPS:
            if weka_type not in ("nominal", "string"):
                raise InvalidFilterRule(
                    f"{op!r} needs a categorical column; {rule.column!r} is {weka_type}"
                )
            literal = _nominal_literal(rule, values)
            if op == "is_not":
                clauses.append(f"(not ({att} is {literal}))")
            else:
                clauses.append(f"({att} is {literal})")
        else:
            raise InvalidFilterRule(f"unknown operator {op!r}")

    if not clauses:
        raise InvalidFilterRule("at least one rule is required")
    return (" and " if mode == "all" else " or ").join(clauses)
