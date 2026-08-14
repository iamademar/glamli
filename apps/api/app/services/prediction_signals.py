"""Per-prediction signals and flip candidates, derived from the run's FeatureAttention.

The Predict page shows two things about a single scored row that the model itself cannot
tell us: which of the participant's values line up with the training patterns behind the
answer ("What pushed it this way"), and which single change would produce a different
answer ("Curious what would change it?").

Neither is an attribution of the model's internals — WEKA exposes no per-instance
contributions, and inventing them would be exactly the kind of confident fiction this app
exists to avoid. Instead both are grounded in evidence that already exists:

* **Signals** locate each submitted value in the column's ``AttentionBin`` (the same bins
  the Run page §05 view renders) and compare that bin's rate of the predicted class
  against the class's overall base rate. The claim made is therefore about the *training
  data* — "rows in this bin were 72% `no`, against 41% overall" — never about causation
  and never about this row specifically.
* **Flip candidates** are only *proposals*; nothing here asserts a flip. The caller
  re-scores the perturbed rows through WEKA and keeps the ones that actually changed
  label, so what ultimately reaches the participant is verified rather than predicted.

Everything in this module is pure and synchronous — no I/O, no session, no WEKA — so the
bin-matching arithmetic is testable on its own. ``FeatureAttention`` is ``None`` for runs
completed before the §05 feature and covers only the top few InfoGain columns even when
present, so every entry point degrades to an empty list rather than assuming coverage.
"""

from __future__ import annotations

from glamli_contracts import (
    AttentionBin,
    FeatureAttention,
    FeatureAttentionEntry,
    FlipHint,
    PredictionSignal,
)

# A bin must differ from the base rate by more than this factor to count as pushing the
# prediction either way; inside the band the column is reported as "neutral" and dropped.
# Deliberately loose — a 10% relative difference on a 3-bin split is noise, and a signal
# list padded with noise is worse than a short one.
_DIRECTION_BAND = 0.1

# Bins built from very few training rows produce unstable rates (a 2-row bin is either
# 0% or 100%). The Run page greys these out; here we refuse to build a signal from them.
_MIN_BIN_COUNT = 5


def _as_float(value: object) -> float | None:
    try:
        return float(value)  # type: ignore[arg-type]
    except (TypeError, ValueError):
        return None


def _bin_for_value(entry: FeatureAttentionEntry, value: object) -> AttentionBin | None:
    """The bin a submitted value falls into, or None if it matches none of them.

    Nominal bins match on exact string equality (the same comparison WEKA's nominal
    domain check makes). Numeric bins are half-open ``[lo, hi)`` so adjacent bins cannot
    both claim a boundary value — except the last, which includes its ``hi`` so the
    maximum training value doesn't fall through the end of the range.
    """
    nominal = [b for b in entry.bins if b.kind == "nominal"]
    if nominal:
        text = str(value)
        return next((b for b in nominal if b.value == text), None)

    number = _as_float(value)
    if number is None:
        return None
    numeric = [b for b in entry.bins if b.kind == "numeric"]
    for i, b in enumerate(numeric):
        lo = b.lo if b.lo is not None else float("-inf")
        hi = b.hi if b.hi is not None else float("inf")
        last = i == len(numeric) - 1
        if lo <= number < hi or (last and number == hi):
            return b
    return None


def _classification_rates(
    attention: FeatureAttention, bin_: AttentionBin, predicted_class: str
) -> tuple[float, float] | None:
    """(bin rate, base rate) of the predicted class, or None when either is unavailable."""
    if not bin_.rates or not attention.base_rates:
        return None
    rate = bin_.rates.get(predicted_class)
    base = attention.base_rates.get(predicted_class)
    if rate is None or base is None:
        return None
    return float(rate), float(base)


def _regression_rates(
    attention: FeatureAttention, bin_: AttentionBin
) -> tuple[float, float] | None:
    """(bin target mean, overall target mean) — the regression analogue of class rates."""
    if bin_.target_mean is None or attention.target_mean is None:
        return None
    return float(bin_.target_mean), float(attention.target_mean)


def _direction(rate: float, base: float) -> str:
    """Bucket a bin's rate against the base rate into toward / against / neutral."""
    if base <= 0:
        return "neutral"
    if rate > base * (1 + _DIRECTION_BAND):
        return "toward"
    if rate < base * (1 - _DIRECTION_BAND):
        return "against"
    return "neutral"


def derive_signals(
    attention: FeatureAttention | None,
    inputs: dict,
    predicted_class: str | None,
    *,
    limit: int = 3,
) -> list[PredictionSignal]:
    """The strongest columns lining up with this prediction, most distinctive first.

    ``inputs`` is keyed by plain attribute name (as submitted). Columns the run never
    attended to, values that match no bin, and bins too sparse to be trustworthy are all
    skipped. Neutral columns are dropped rather than padding the list — an empty result
    is a truthful "nothing here stood out", and the frontend simply omits the panel.

    Ordering is by how far the bin departs from the base rate, weighted by the column's
    InfoGain merit, so a large departure on an important column outranks a large
    departure on a marginal one.
    """
    if attention is None or not predicted_class:
        return []

    classification = attention.task_type == "classification"
    scored: list[tuple[float, PredictionSignal]] = []

    for entry in attention.features:
        if entry.attribute not in inputs:
            continue
        value = inputs[entry.attribute]
        if value is None or value == "":
            continue
        bin_ = _bin_for_value(entry, value)
        if bin_ is None or bin_.count < _MIN_BIN_COUNT:
            continue

        pair = (
            _classification_rates(attention, bin_, predicted_class)
            if classification
            else _regression_rates(attention, bin_)
        )
        if pair is None:
            continue
        rate, base = pair

        direction = _direction(rate, base)
        if direction == "neutral":
            continue

        # Merit is absent on regression entries (spread_share carries the weight there),
        # and either may be None on a partial derivation — fall back to 1.0 so a missing
        # weight neither zeroes the score nor outranks a real one.
        weight = entry.merit if entry.merit is not None else entry.spread_share
        strength = abs(rate - base) * (weight if weight is not None else 1.0)

        scored.append(
            (
                strength,
                PredictionSignal(
                    column=entry.attribute,
                    value=str(value),
                    bin_label=bin_.label,
                    direction=direction,  # type: ignore[arg-type]
                    rate=round(rate, 4),
                    base_rate=round(base, 4),
                    merit=entry.merit,
                ),
            )
        )

    scored.sort(key=lambda pair: pair[0], reverse=True)
    return [signal for _, signal in scored[:limit]]


def flip_candidates(
    attention: FeatureAttention | None,
    inputs: dict,
    predicted_class: str | None,
    *,
    limit: int = 6,
) -> list[tuple[str, str]]:
    """``(column, replacement value)`` pairs worth re-scoring to look for a label change.

    These are *proposals only* — the caller sends the perturbed rows to WEKA and keeps
    whichever genuinely changed the answer. Returning a candidate is not a claim that it
    flips anything.

    For each attended column we take the bin that least favours the predicted class and
    propose a value from it: the bin's own value (nominal) or its midpoint (numeric).
    Because every proposal is drawn from a bin that exists in the training data, the
    perturbed instance stays inside the model's nominal domain — which matters, since a
    single off-domain value makes WEKA reject the whole batch.

    Classification only: with no class rates there is no "away from the answer" direction
    to aim a numeric perturbation at, so regression runs return nothing.
    """
    if attention is None or not predicted_class:
        return []
    if attention.task_type != "classification":
        return []

    candidates: list[tuple[float, str, str]] = []

    for entry in attention.features:
        if entry.attribute not in inputs:
            continue
        current = inputs[entry.attribute]
        current_bin = _bin_for_value(entry, current)

        best: tuple[float, str] | None = None
        for bin_ in entry.bins:
            if bin_.count < _MIN_BIN_COUNT or not bin_.rates:
                continue
            # Already sitting in this bin — swapping to it would change nothing.
            if current_bin is not None and bin_.label == current_bin.label:
                continue
            rate = bin_.rates.get(predicted_class)
            if rate is None:
                continue

            if bin_.kind == "nominal":
                if bin_.value is None:
                    continue
                replacement = bin_.value
            else:
                lo, hi = bin_.lo, bin_.hi
                if lo is None and hi is None:
                    continue
                # Midpoint of the bin, or whichever edge is defined for an open end.
                if lo is None:
                    midpoint = float(hi)  # type: ignore[arg-type]
                elif hi is None:
                    midpoint = float(lo)
                else:
                    midpoint = (float(lo) + float(hi)) / 2
                replacement = _format_number(midpoint)

            if str(replacement) == str(current):
                continue
            if best is None or rate < best[0]:
                best = (rate, replacement)

        if best is not None:
            candidates.append((best[0], entry.attribute, best[1]))

    # Lowest rate of the predicted class first — the likeliest to flip.
    candidates.sort(key=lambda triple: triple[0])
    return [(column, value) for _, column, value in candidates[:limit]]


def _format_number(value: float) -> str:
    """Render a numeric perturbation without a pointless trailing ``.0``.

    The value goes back through WEKA as an attribute value, and an integer-valued column
    reads more naturally to the participant as ``45`` than ``45.0``.
    """
    if value == int(value):
        return str(int(value))
    return str(round(value, 4))


def build_flip_hints(
    candidates: list[tuple[str, str]],
    inputs: dict,
    predictions: list[dict],
    predicted_class: str,
) -> list[FlipHint]:
    """Keep only the perturbations WEKA actually returned a different label for.

    ``predictions`` are the scored perturbed rows in the order ``candidates`` was sent —
    ``weka_predict`` preserves request order but attaches no index, so the pairing is
    positional and a length mismatch means the response cannot be trusted to align.
    """
    if len(predictions) != len(candidates):
        return []

    hints: list[FlipHint] = []
    for (column, replacement), entry in zip(candidates, predictions, strict=True):
        if not isinstance(entry, dict):
            continue
        label = entry.get("predictedClass")
        if label is None or str(label) == predicted_class:
            continue
        distribution = entry.get("distribution")
        confidence = (
            max(float(v) for v in distribution.values())
            if isinstance(distribution, dict) and distribution
            else None
        )
        hints.append(
            FlipHint(
                column=column,
                from_value=str(inputs.get(column, "")),
                to_value=str(replacement),
                flips_to=str(label),
                confidence=round(confidence, 4) if confidence is not None else None,
            )
        )
    return hints
