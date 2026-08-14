"""Per-column attribute *type conversion* — a faithful translation of WEKA's own
attribute-type filters (master §5.5).

The ``/domain`` page lets a user override a column's detected type (e.g. treat a
numeric code column as nominal). This module is the single source of truth that turns
such an override into a concrete ``weka.filters.*`` spec, scoped to the one column via
WEKA's ``-R`` range option. The executor prepends these to the FilteredClassifier chain
at train time (:mod:`app.services.executor`), so the cast is reproduced on raw inputs at
predict time — same parity guarantee as the approved preprocessing steps.

Only conversions that WEKA performs *the way a user expects* are offered:

* numeric → nominal            → ``NumericToNominal``     (each distinct value a category)
* numeric → nominal (binned)   → ``Discretize``          (binning strategy is user-selectable)
* string  → nominal            → ``StringToNominal``
* nominal → string            → ``NominalToString``      (note: uses ``-C``, not ``-R``)

**Binning options.** ``nominal_binned`` accepts ``bins`` (``-B``), ``bin_strategy`` and
``bin_auto`` (``-O``). The three strategies map to genuinely different WEKA behaviour, and
the option sets are NOT interchangeable — all verified against the bundled jar's ``-h``:

* ``width`` (default)  → ``unsupervised.attribute.Discretize -B n``   equal-width intervals
* ``freq``             → ``unsupervised.attribute.Discretize -F -B n`` equal-frequency
* ``supervised``       → ``supervised.attribute.Discretize``           cut points from the class

``-O`` (optimise the bin count by leave-one-out entropy) is documented **equal-width only**
and *ignores* ``-B``, so it is emitted without ``-B`` and never together with ``-F``. The
supervised filter has **no ``-B`` and no ``-O``** at all — it derives the bin count from the
target — so neither is emitted for it, and it requires a nominal (classification) target.

**Rare-value merging.** Any conversion *to* nominal accepts ``merge_min``, which appends a
``MergeInfrequentNominalValues -N`` filter after the cast. ``-N`` is a *minimum row count*
for a value to survive, not a target category count. This makes a single column's override
resolve to **two** filter specs; the executor's flat spec list becomes a WEKA ``MultiFilter``
automatically, so ordering (cast first, then merge) is preserved.

The authoritative per-column type is the WEKA-detected ``type`` stored on
``dataset.attributes`` (``[{name, type, values?}]``), never the frontend's collapsed
``ColumnType``. Type strings are WEKA-native: ``numeric | nominal | string | date``.

**nominal → numeric is deliberately NOT offered.** WEKA's ``OrdinalToNumeric`` emits the
category's *rank index* (nominal ``{10,20,30}`` → ``{1,0,2}``), not the parsed label
value — verified empirically against the bundled jar. There is no built-in WEKA filter
that parses numeric-looking labels back to their values, so offering it would silently
corrupt data rather than translate intent. It can be added here later if the rank-index
semantics are ever acceptable.
"""

from __future__ import annotations

from collections.abc import Callable

#: Default bin count for the binned numeric → nominal conversion (WEKA ``-B``).
DEFAULT_BINS = 10

#: Inclusive bounds for a user-supplied bin count. Mirrors the ``/domain`` slider range;
#: enforced here too so a hand-crafted payload can't reach WEKA with a nonsense ``-B``.
MIN_BINS = 2
MAX_BINS = 20

#: How the cut points for a binned numeric → nominal cast are chosen. ``width`` is the
#: historical (and absent-field) default, so an old spec keeps producing equal-width bins.
BIN_STRATEGIES = ("width", "freq", "supervised")
DEFAULT_BIN_STRATEGY = "width"


class IllegalTypeOverride(ValueError):
    """A requested type override is not a conversion the engine can perform."""


def _merge_filter(index: int, col: dict) -> list[dict]:
    """The optional ``MergeInfrequentNominalValues`` spec for a cast-to-nominal column.

    ``merge_min`` is WEKA's ``-N``: the minimum number of rows a value must appear in to
    survive as its own category; rarer values collapse into one merged category. Returns
    [] when unset or 0 ("off"), so the default stays a pure cast with no second filter.
    """
    raw = col.get("merge_min", col.get("mergeMin"))
    merge_min = _as_int(raw)
    if not merge_min or merge_min <= 0:
        return []
    return [
        {
            "filter": "weka.filters.unsupervised.attribute.MergeInfrequentNominalValues",
            "options": ["-N", str(merge_min), "-R", str(index)],
        }
    ]


def _as_int(raw: object) -> int | None:
    """``raw`` as a positive-or-zero int, or None if it isn't one. Accepts ints and digit
    strings (stored JSON round-trips either), rejecting bools — ``isinstance(True, int)``
    is True in Python and would otherwise read as the bin count 1."""
    if isinstance(raw, bool) or raw is None:
        return None
    if isinstance(raw, int):
        return raw
    if isinstance(raw, str) and raw.isdigit():
        return int(raw)
    return None


def _bin_strategy(col: dict) -> str:
    strategy = col.get("bin_strategy") or col.get("binStrategy")
    return strategy if strategy in BIN_STRATEGIES else DEFAULT_BIN_STRATEGY


def _numeric_to_nominal(index: int, col: dict) -> list[dict]:
    return [
        {
            "filter": "weka.filters.unsupervised.attribute.NumericToNominal",
            "options": ["-R", str(index)],
        },
        *_merge_filter(index, col),
    ]


def _numeric_to_nominal_binned(index: int, col: dict) -> list[dict]:
    """Resolve the binned cast, whose option set differs per strategy (see module docs)."""
    strategy = _bin_strategy(col)

    # The supervised discretiser derives its bin count from the class attribute; it has
    # neither -B nor -O, so emitting either would make WEKA reject the options outright.
    if strategy == "supervised":
        return [
            {
                "filter": "weka.filters.supervised.attribute.Discretize",
                "options": ["-R", str(index)],
            }
        ]

    bins = _as_int(col.get("bins")) or DEFAULT_BINS
    # -O optimises the count itself and ignores -B, so the two are never sent together.
    # It is equal-width only, hence unreachable once -F is in play.
    if strategy == "width" and bool(col.get("bin_auto") or col.get("binAuto")):
        return [
            {
                "filter": "weka.filters.unsupervised.attribute.Discretize",
                "options": ["-O", "-R", str(index)],
            }
        ]

    options = ["-F"] if strategy == "freq" else []
    options += ["-B", str(bins), "-R", str(index)]
    return [
        {"filter": "weka.filters.unsupervised.attribute.Discretize", "options": options}
    ]


def _string_to_nominal(index: int, col: dict) -> list[dict]:
    return [
        {
            "filter": "weka.filters.unsupervised.attribute.StringToNominal",
            "options": ["-R", str(index)],
        },
        *_merge_filter(index, col),
    ]


def _nominal_to_string(index: int, _col: dict) -> list[dict]:
    # NominalToString scopes with -C (verified via `weka.filters...NominalToString -h`),
    # NOT the -R other attribute filters use.
    return [
        {
            "filter": "weka.filters.unsupervised.attribute.NominalToString",
            "options": ["-C", str(index)],
        }
    ]


#: (source WEKA type, target override) -> builder(index, col) -> [{filter, options}, …].
#: ``index`` is the column's 1-based position in ``dataset.attributes`` (WEKA order),
#: which is what ``-R`` / ``-C`` expect. Keyed by the *real* detected type so a
#: no-op override (target == source) is naturally absent and skipped. Builders return a
#: *list* because a cast-to-nominal may append a rare-value merge filter (see
#: :func:`_merge_filter`); most return a single-element list.
_CONVERSIONS: dict[tuple[str, str], Callable[[int, dict], list[dict]]] = {
    ("numeric", "nominal"): _numeric_to_nominal,
    ("numeric", "nominal_binned"): _numeric_to_nominal_binned,
    ("string", "nominal"): _string_to_nominal,
    ("nominal", "string"): _nominal_to_string,
}


def legal_conversions(source_type: str) -> list[str]:
    """The override targets reachable from ``source_type`` (a WEKA-native type).

    Used by the API/UI so the ``/domain`` dropdown only offers conversions the engine
    can actually perform. Returns [] for types with no supported conversion (e.g. date).
    """
    return [target for (src, target), _ in _CONVERSIONS.items() if src == source_type]


def attr_index(attributes: list[dict], name: str) -> int | None:
    """1-based WEKA attribute index for ``name`` in ``dataset.attributes`` order.

    Returns None if the column is absent. This is the single source of truth for
    name → WEKA-attribute-order lookups: it backs the ``-R``/``-C`` filter ranges here
    and the executor's train-time ``classIndex`` resolution (which subtracts 1 for the
    0-based WEKA API), so casts and the class index always agree on attribute order.
    """
    for i, a in enumerate(attributes, start=1):
        if a.get("name") == name:
            return i
    return None


def _override_of(col: dict) -> str | None:
    """The requested override target on a column entry, under either casing.

    Persisted domain-spec columns store ``type_override`` (Pydantic ``model_dump`` uses
    the field name), while wire/request payloads use ``typeOverride`` (the alias). Accept
    both so this works whether the caller passes a stored row or a fresh request column.
    """
    return col.get("type_override") or col.get("typeOverride")


def validate_override(
    attributes: list[dict],
    *,
    name: str,
    target: str,
    target_column: str | None,
    options: dict | None = None,
    target_type: str | None = None,
) -> None:
    """Raise :class:`IllegalTypeOverride` if ``name`` cannot be cast to ``target``.

    ``attributes`` is ``dataset.attributes`` (``[{name, type, values?}]``). ``target`` is
    the requested WEKA-native override. ``target_column`` is the plan's prediction target
    — overriding its type would silently change the task, so it is forbidden in v1.

    ``options`` is the column entry carrying the optional binning/merge fields; when given
    they are validated too, so an un-runnable combination can never be confirmed.
    ``target_type`` is the WEKA type of ``target_column``, needed only to reject the
    supervised binning strategy against a non-nominal target (the caller already resolves
    it for its own task-type check, so it is passed in rather than re-derived).
    """
    idx = attr_index(attributes, name)
    if idx is None:
        # Name validity is already enforced by domain_spec_service; belt-and-suspenders.
        raise IllegalTypeOverride(f"unknown column: {name}")
    attr = attributes[idx - 1]
    source = attr.get("type")
    if target == source:
        return  # no-op override; nothing to validate or apply
    if target_column is not None and name == target_column:
        raise IllegalTypeOverride(
            f"cannot change the type of the target column '{name}'; "
            "it would change the prediction task"
        )
    if (source, target) not in _CONVERSIONS:
        allowed = legal_conversions(source) if source else []
        raise IllegalTypeOverride(
            f"cannot convert column '{name}' from {source} to {target}"
            + (f" (allowed: {', '.join(allowed)})" if allowed else "")
        )
    if options:
        _validate_options(
            name=name, target=target, options=options, target_type=target_type
        )


def _validate_options(
    *, name: str, target: str, options: dict, target_type: str | None
) -> None:
    """Validate the optional binning / merge fields on one column entry.

    Absent fields are always legal — they mean "keep the historical default" — so this
    only rejects values that are present and wrong. Each message names the real cause,
    because the alternative is an opaque failure deep inside WEKA at train time.
    """
    raw_bins = options.get("bins")
    if raw_bins is not None:
        bins = _as_int(raw_bins)
        if bins is None or not (MIN_BINS <= bins <= MAX_BINS):
            raise IllegalTypeOverride(
                f"column '{name}': bin count must be between {MIN_BINS} and {MAX_BINS}, "
                f"got {raw_bins!r}"
            )

    raw_merge = options.get("merge_min", options.get("mergeMin"))
    if raw_merge is not None:
        merge_min = _as_int(raw_merge)
        if merge_min is None or merge_min < 0:
            raise IllegalTypeOverride(
                f"column '{name}': the rare-value threshold must be zero or more, "
                f"got {raw_merge!r}"
            )

    strategy = options.get("bin_strategy", options.get("binStrategy"))
    if strategy is None:
        return
    if strategy not in BIN_STRATEGIES:
        raise IllegalTypeOverride(
            f"column '{name}': unknown binning strategy {strategy!r} "
            f"(allowed: {', '.join(BIN_STRATEGIES)})"
        )
    if strategy != DEFAULT_BIN_STRATEGY and target != "nominal_binned":
        raise IllegalTypeOverride(
            f"column '{name}': a binning strategy only applies to a binned conversion"
        )
    # supervised.attribute.Discretize reads the class attribute to place its cut points,
    # so a numeric (or absent) target makes it fail at train time. Reject it here, where
    # the message can say why, rather than surfacing a raw WEKA error on the run.
    if strategy == "supervised" and target_type != "nominal":
        raise IllegalTypeOverride(
            f"column '{name}': the target-guided binning strategy needs a categorical "
            "target column to learn its cut points from, but this task's target is "
            + (target_type or "not set")
        )


def remove_filter(
    attributes: list[dict],
    excluded_columns: list[str] | None,
    *,
    target_column: str | None,
) -> list[dict]:
    """Resolve the plan's ``excluded_columns`` into a single WEKA ``Remove`` filter spec.

    ``excluded_columns`` are the plain column names the user chose to keep out of the
    model (domain-spec ``excluded_columns`` / ``role == "excluded"``). Each is resolved to
    its 1-based ``dataset.attributes`` index via :func:`attr_index` — the same source of
    truth the type-cast filters and the class index use — and collected into one
    ``weka.filters.unsupervised.attribute.Remove`` spec scoped with ``-R``.

    The executor prepends the result to the FilteredClassifier chain, so the columns are
    dropped inside cross-validation and baked out of the saved model, giving predict-time
    parity for free (a raw instance can still carry the dropped columns; WEKA ignores
    them).

    Returns ``[]`` (no filter, so the caller omits the key) when there is nothing to
    remove. The target column is never removed — excluding it would delete the label the
    model trains against — so it is skipped defensively even though ``_validate_plan``
    already forbids it. Unknown names (absent from ``attributes``) are skipped rather than
    raised: validation runs at plan-save time, and a stored plan must never fail a run
    over a name that drifted out of the schema.
    """
    if not excluded_columns:
        return []
    indices: list[int] = []
    for name in excluded_columns:
        if name == target_column:
            continue
        idx = attr_index(attributes, name)
        if idx is None:
            continue
        indices.append(idx)
    if not indices:
        return []
    ranges = ",".join(str(i) for i in sorted(set(indices)))
    return [
        {
            "filter": "weka.filters.unsupervised.attribute.Remove",
            "options": ["-R", ranges],
        }
    ]


def override_filters(
    attributes: list[dict],
    columns: list[dict],
    *,
    target_column: str | None,
) -> list[dict]:
    """Resolve confirmed per-column type overrides into scoped WEKA filter specs.

    ``columns`` are the domain-spec column entries (``[{name, type_override?, ...}]`` as
    persisted, or ``typeOverride`` on the wire — both are accepted). Each entry whose
    override differs from the column's real detected type yields one
    ``{"filter": ..., "options": [...]}`` spec scoped to that column — or *two*, when a
    cast to nominal also carries a ``merge_min`` rare-value threshold. No-op overrides are
    skipped; illegal ones raise :class:`IllegalTypeOverride` (validation should have caught
    these at save time, but the executor re-checks rather than trust stored data).

    Option fields are NOT re-validated here: this runs on the worker against a spec that
    passed :func:`validate_override` at save time, and a run must not die over a stored
    value. Out-of-range numbers fall back to their defaults via :func:`_as_int`, and an
    unrecognised strategy falls back to equal-width via :func:`_bin_strategy`.

    Returned in ``columns`` order, which is stable; the caller prepends them to the
    preprocessing chain so casts run before steps like one-hot encoding.
    """
    specs: list[dict] = []
    for col in columns:
        target = _override_of(col)
        if not target:
            continue
        name = col.get("name")
        if not isinstance(name, str):
            raise IllegalTypeOverride(f"column entry has no usable name: {col!r}")
        idx = attr_index(attributes, name)
        if idx is None:
            raise IllegalTypeOverride(f"unknown column: {name}")
        source = attributes[idx - 1].get("type")
        if not isinstance(source, str):
            raise IllegalTypeOverride(f"column '{name}' has no detected type")
        if target == source:
            continue  # no-op
        validate_override(
            attributes, name=name, target=target, target_column=target_column
        )
        builder = _CONVERSIONS[(source, target)]
        specs.extend(builder(idx, col))
    return specs
