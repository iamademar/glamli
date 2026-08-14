"""Unit tests for the per-prediction signal / flip-candidate derivation.

Everything under test is pure — no session, no WEKA — so these exercise the bin-matching
arithmetic directly. The end-to-end path (batched perturbation call, persistence, wire
shape) is covered in ``test_predictions_api.py``.
"""

from __future__ import annotations

from glamli_contracts import AttentionBin, FeatureAttention, FeatureAttentionEntry

from app.services import prediction_signals


def _nominal_bin(value: str, count: int, rates: dict[str, float]) -> AttentionBin:
    return AttentionBin(
        label=value, kind="nominal", value=value, count=count, rates=rates
    )


def _numeric_bin(
    label: str, lo: float, hi: float, count: int, rates: dict[str, float] | None = None,
    target_mean: float | None = None,
) -> AttentionBin:
    return AttentionBin(
        label=label,
        kind="numeric",
        lo=lo,
        hi=hi,
        count=count,
        rates=rates,
        target_mean=target_mean,
    )


def _classification() -> FeatureAttention:
    """A two-class run: 'no' is the 70% majority, 'yes' the 30% minority."""
    return FeatureAttention(
        task_type="classification",
        class_labels=["no", "yes"],
        focus_class="yes",
        base_rates={"no": 0.7, "yes": 0.3},
        features=[
            FeatureAttentionEntry(
                attribute="poutcome",
                index=0,
                merit=0.40,
                bins=[
                    # 'unknown' strongly over-represents 'no'.
                    _nominal_bin("unknown", 800, {"no": 0.92, "yes": 0.08}),
                    # 'success' strongly over-represents 'yes'.
                    _nominal_bin("success", 120, {"no": 0.35, "yes": 0.65}),
                ],
            ),
            FeatureAttentionEntry(
                attribute="duration",
                index=1,
                merit=0.20,
                bins=[
                    _numeric_bin("Under 4 min", 0.0, 240.0, 600, {"no": 0.85, "yes": 0.15}),
                    _numeric_bin("Over 4 min", 240.0, 600.0, 300, {"no": 0.40, "yes": 0.60}),
                ],
            ),
            FeatureAttentionEntry(
                attribute="housing",
                index=2,
                merit=0.05,
                # Sits inside the neutral band — same as the base rate.
                bins=[_nominal_bin("yes", 500, {"no": 0.70, "yes": 0.30})],
            ),
        ],
    )


class TestDeriveSignals:
    def test_matches_nominal_value_and_reports_direction(self) -> None:
        attention = _classification()
        signals = prediction_signals.derive_signals(
            attention, {"poutcome": "unknown"}, "no"
        )
        assert len(signals) == 1
        signal = signals[0]
        assert signal.column == "poutcome"
        assert signal.value == "unknown"
        assert signal.bin_label == "unknown"
        # The bin is 92% 'no' against a 70% base rate — it pushes toward the answer.
        assert signal.direction == "toward"
        assert signal.rate == 0.92
        assert signal.base_rate == 0.7
        assert signal.merit == 0.40

    def test_reports_against_when_bin_under_represents_the_answer(self) -> None:
        attention = _classification()
        signals = prediction_signals.derive_signals(
            attention, {"poutcome": "success"}, "no"
        )
        # 35% 'no' in-bin against a 70% base rate.
        assert [s.direction for s in signals] == ["against"]

    def test_numeric_bins_are_half_open_and_the_last_includes_its_upper_edge(self) -> None:
        attention = _classification()

        # 240 is the boundary: it belongs to the SECOND bin, not the first.
        boundary = prediction_signals.derive_signals(
            attention, {"duration": 240}, "yes"
        )
        assert boundary[0].bin_label == "Over 4 min"

        # 239 falls in the first bin.
        below = prediction_signals.derive_signals(attention, {"duration": 239}, "yes")
        assert below[0].bin_label == "Under 4 min"

        # 600 is the very top of the last bin — inclusive, so it must not fall through.
        top = prediction_signals.derive_signals(attention, {"duration": 600}, "yes")
        assert top and top[0].bin_label == "Over 4 min"

    def test_numeric_values_arriving_as_strings_still_match(self) -> None:
        # The frontend sends whatever the participant typed; a numeric cell can arrive
        # as a string without the match silently failing.
        attention = _classification()
        signals = prediction_signals.derive_signals(
            attention, {"duration": "300"}, "yes"
        )
        assert signals and signals[0].bin_label == "Over 4 min"

    def test_neutral_columns_are_dropped(self) -> None:
        attention = _classification()
        signals = prediction_signals.derive_signals(attention, {"housing": "yes"}, "no")
        # In-bin rate equals the base rate — nothing to report, so nothing is reported.
        assert signals == []

    def test_orders_by_departure_weighted_by_merit_and_respects_the_limit(self) -> None:
        attention = _classification()
        signals = prediction_signals.derive_signals(
            attention,
            {"poutcome": "unknown", "duration": 100, "housing": "yes"},
            "no",
            limit=2,
        )
        # poutcome: |0.92-0.7| * 0.40 = 0.088; duration: |0.85-0.7| * 0.20 = 0.030.
        assert [s.column for s in signals] == ["poutcome", "duration"]

    def test_sparse_bins_are_refused(self) -> None:
        attention = FeatureAttention(
            task_type="classification",
            class_labels=["no", "yes"],
            base_rates={"no": 0.7, "yes": 0.3},
            features=[
                FeatureAttentionEntry(
                    attribute="job",
                    index=0,
                    merit=0.5,
                    # Two rows: the 100% rate is an artefact, not evidence.
                    bins=[_nominal_bin("student", 2, {"no": 0.0, "yes": 1.0})],
                )
            ],
        )
        assert prediction_signals.derive_signals(attention, {"job": "student"}, "yes") == []

    def test_unmatched_and_absent_values_are_skipped(self) -> None:
        attention = _classification()
        # A value outside every bin, and a column the run never attended to.
        assert prediction_signals.derive_signals(
            attention, {"poutcome": "other", "unattended": "x"}, "no"
        ) == []
        # Blank cells contribute nothing.
        assert prediction_signals.derive_signals(attention, {"poutcome": ""}, "no") == []

    def test_regression_compares_bin_mean_against_overall_mean(self) -> None:
        attention = FeatureAttention(
            task_type="regression",
            target_mean=1000.0,
            features=[
                FeatureAttentionEntry(
                    attribute="floor_area",
                    index=0,
                    spread_share=0.38,
                    bins=[_numeric_bin("Over 80", 80.0, 120.0, 40, target_mean=2000.0)],
                )
            ],
        )
        signals = prediction_signals.derive_signals(
            attention, {"floor_area": 100}, "1850.0"
        )
        assert len(signals) == 1
        assert signals[0].direction == "toward"
        assert signals[0].rate == 2000.0
        assert signals[0].base_rate == 1000.0

    def test_degrades_to_empty_without_attention_or_a_class(self) -> None:
        assert prediction_signals.derive_signals(None, {"a": 1}, "no") == []
        assert prediction_signals.derive_signals(_classification(), {"a": 1}, None) == []


class TestFlipCandidates:
    def test_proposes_the_bin_least_favouring_the_predicted_class(self) -> None:
        attention = _classification()
        candidates = prediction_signals.flip_candidates(
            attention, {"poutcome": "unknown"}, "no"
        )
        assert ("poutcome", "success") in candidates

    def test_numeric_proposals_are_the_bin_midpoint(self) -> None:
        attention = _classification()
        candidates = dict(
            prediction_signals.flip_candidates(attention, {"duration": 100}, "no")
        )
        # The 'Over 4 min' bin [240, 600) is only 40% 'no' — midpoint 420.
        assert candidates["duration"] == "420"

    def test_skips_the_bin_the_value_is_already_in(self) -> None:
        attention = _classification()
        candidates = dict(
            prediction_signals.flip_candidates(attention, {"poutcome": "success"}, "yes")
        )
        # 'success' is where the value already sits, so the only proposal is the other bin.
        assert candidates["poutcome"] == "unknown"

    def test_orders_likeliest_first_and_respects_the_limit(self) -> None:
        attention = _classification()
        candidates = prediction_signals.flip_candidates(
            attention, {"poutcome": "unknown", "duration": 100}, "no", limit=1
        )
        # duration's best bin is 40% 'no'; poutcome's is 35% — poutcome wins.
        assert candidates == [("poutcome", "success")]

    def test_regression_and_missing_attention_produce_nothing(self) -> None:
        regression = FeatureAttention(
            task_type="regression",
            target_mean=1000.0,
            features=[
                FeatureAttentionEntry(
                    attribute="floor_area",
                    index=0,
                    spread_share=0.4,
                    bins=[_numeric_bin("Over 80", 80.0, 120.0, 40, target_mean=2000.0)],
                )
            ],
        )
        assert prediction_signals.flip_candidates(regression, {"floor_area": 100}, "1850") == []
        assert prediction_signals.flip_candidates(None, {"a": 1}, "no") == []


class TestBuildFlipHints:
    def test_keeps_only_perturbations_that_changed_the_label(self) -> None:
        candidates = [("poutcome", "success"), ("duration", "420")]
        scored = [
            {"predictedClass": "yes", "distribution": {"no": 0.36, "yes": 0.64}},
            {"predictedClass": "no", "distribution": {"no": 0.55, "yes": 0.45}},
        ]
        hints = prediction_signals.build_flip_hints(
            candidates, {"poutcome": "unknown", "duration": 100}, scored, "no"
        )
        assert len(hints) == 1
        assert hints[0].column == "poutcome"
        assert hints[0].from_value == "unknown"
        assert hints[0].to_value == "success"
        assert hints[0].flips_to == "yes"
        assert hints[0].confidence == 0.64

    def test_a_length_mismatch_is_refused_rather_than_mis_paired(self) -> None:
        # Positional pairing is the only link between request and response, so a short
        # response must yield nothing rather than attribute a flip to the wrong column.
        candidates = [("poutcome", "success"), ("duration", "420")]
        scored = [{"predictedClass": "yes"}]
        assert prediction_signals.build_flip_hints(candidates, {}, scored, "no") == []

    def test_handles_a_missing_distribution(self) -> None:
        hints = prediction_signals.build_flip_hints(
            [("poutcome", "success")], {"poutcome": "unknown"}, [{"predictedClass": "yes"}], "no"
        )
        assert len(hints) == 1
        assert hints[0].confidence is None
