"""Unit tests for the per-column type-override translator (:mod:`app.services.type_override`).

Pure, no DB/WEKA: exercises the conversion table, the -R / -C scoping by 1-based WEKA
attribute index, the guards (target column, illegal conversion), and no-op handling.
"""

from __future__ import annotations

import pytest

from app.services import type_override as t

ATTRS = [
    {"name": "id", "type": "numeric"},
    {"name": "age", "type": "numeric"},
    {"name": "plan", "type": "nominal", "values": ["a", "b", "c"]},
    {"name": "note", "type": "string"},
    {"name": "churned", "type": "nominal", "values": ["yes", "no"]},
]


def test_legal_conversions_are_weka_faithful():
    assert t.legal_conversions("numeric") == ["nominal", "nominal_binned"]
    assert t.legal_conversions("string") == ["nominal"]
    assert t.legal_conversions("nominal") == ["string"]
    # date has no supported single-filter conversion; nominal->numeric is deliberately
    # excluded (OrdinalToNumeric emits rank indices, not parsed values).
    assert t.legal_conversions("date") == []
    assert "numeric" not in t.legal_conversions("nominal")


def test_numeric_to_nominal_is_scoped_by_1based_index():
    specs = t.override_filters(
        ATTRS, [{"name": "age", "typeOverride": "nominal"}], target_column="churned"
    )
    assert specs == [
        {
            "filter": "weka.filters.unsupervised.attribute.NumericToNominal",
            "options": ["-R", "2"],  # age is the 2nd attribute
        }
    ]


def test_binned_uses_discretize_with_bin_count():
    specs = t.override_filters(
        ATTRS,
        [{"name": "age", "typeOverride": "nominal_binned", "bins": 5}],
        target_column="churned",
    )
    assert specs == [
        {
            "filter": "weka.filters.unsupervised.attribute.Discretize",
            "options": ["-B", "5", "-R", "2"],
        }
    ]


def test_binned_defaults_bins_when_unspecified():
    specs = t.override_filters(
        ATTRS, [{"name": "age", "typeOverride": "nominal_binned"}], target_column=None
    )
    assert specs[0]["options"] == ["-B", str(t.DEFAULT_BINS), "-R", "2"]


def test_binned_width_strategy_matches_the_absent_field_default():
    # Explicit "width" must be byte-identical to omitting the field, or upgrading a spec
    # would silently change an existing user's model.
    explicit = t.override_filters(
        ATTRS,
        [{"name": "age", "typeOverride": "nominal_binned", "bin_strategy": "width", "bins": 10}],
        target_column="churned",
    )
    implicit = t.override_filters(
        ATTRS, [{"name": "age", "typeOverride": "nominal_binned"}], target_column="churned"
    )
    assert explicit == implicit


def test_binned_equal_frequency_adds_F_flag():
    specs = t.override_filters(
        ATTRS,
        [{"name": "age", "typeOverride": "nominal_binned", "bin_strategy": "freq", "bins": 6}],
        target_column="churned",
    )
    assert specs == [
        {
            "filter": "weka.filters.unsupervised.attribute.Discretize",
            "options": ["-F", "-B", "6", "-R", "2"],
        }
    ]


def test_binned_auto_emits_O_without_B():
    # -O optimises the count itself and IGNORES -B; sending both would mislead the reader
    # of the spec about what WEKA actually did.
    specs = t.override_filters(
        ATTRS,
        [{"name": "age", "typeOverride": "nominal_binned", "bin_auto": True, "bins": 15}],
        target_column="churned",
    )
    assert specs == [
        {
            "filter": "weka.filters.unsupervised.attribute.Discretize",
            "options": ["-O", "-R", "2"],
        }
    ]


def test_binned_auto_is_ignored_for_equal_frequency():
    # -O is equal-width only (per the jar's -h), so -F wins and -B is honoured.
    specs = t.override_filters(
        ATTRS,
        [
            {
                "name": "age",
                "typeOverride": "nominal_binned",
                "bin_strategy": "freq",
                "bin_auto": True,
                "bins": 4,
            }
        ],
        target_column="churned",
    )
    assert specs[0]["options"] == ["-F", "-B", "4", "-R", "2"]
    assert "-O" not in specs[0]["options"]


def test_binned_supervised_uses_supervised_class_and_no_bin_options():
    # supervised.attribute.Discretize has neither -B nor -O; it derives the count from
    # the class attribute. Emitting either would make WEKA reject the options.
    specs = t.override_filters(
        ATTRS,
        [
            {
                "name": "age",
                "typeOverride": "nominal_binned",
                "bin_strategy": "supervised",
                "bins": 12,
                "bin_auto": True,
            }
        ],
        target_column="churned",
    )
    assert specs == [
        {
            "filter": "weka.filters.supervised.attribute.Discretize",
            "options": ["-R", "2"],
        }
    ]


def test_merge_min_chains_a_second_filter_after_the_cast():
    specs = t.override_filters(
        ATTRS,
        [{"name": "age", "typeOverride": "nominal", "merge_min": 25}],
        target_column="churned",
    )
    assert specs == [
        {
            "filter": "weka.filters.unsupervised.attribute.NumericToNominal",
            "options": ["-R", "2"],
        },
        {
            "filter": "weka.filters.unsupervised.attribute.MergeInfrequentNominalValues",
            "options": ["-N", "25", "-R", "2"],
        },
    ]


def test_merge_min_zero_is_off():
    specs = t.override_filters(
        ATTRS,
        [{"name": "age", "typeOverride": "nominal", "merge_min": 0}],
        target_column="churned",
    )
    assert len(specs) == 1
    assert specs[0]["filter"].endswith("NumericToNominal")


def test_merge_min_also_applies_to_string_to_nominal():
    specs = t.override_filters(
        ATTRS,
        [{"name": "note", "typeOverride": "nominal", "mergeMin": 3}],
        target_column="churned",
    )
    assert [s["filter"].rsplit(".", 1)[-1] for s in specs] == [
        "StringToNominal",
        "MergeInfrequentNominalValues",
    ]


def test_supervised_strategy_requires_a_nominal_target():
    with pytest.raises(t.IllegalTypeOverride, match="categorical target"):
        t.validate_override(
            ATTRS,
            name="age",
            target="nominal_binned",
            target_column="id",
            options={"bin_strategy": "supervised"},
            target_type="numeric",
        )


def test_supervised_strategy_accepts_a_nominal_target():
    t.validate_override(
        ATTRS,
        name="age",
        target="nominal_binned",
        target_column="churned",
        options={"bin_strategy": "supervised"},
        target_type="nominal",
    )


@pytest.mark.parametrize("bad", [1, 21, 0, -3, "abc", True])
def test_out_of_range_bin_count_is_rejected(bad):
    with pytest.raises(t.IllegalTypeOverride, match="bin count"):
        t.validate_override(
            ATTRS,
            name="age",
            target="nominal_binned",
            target_column="churned",
            options={"bins": bad},
            target_type="nominal",
        )


def test_unknown_bin_strategy_is_rejected():
    with pytest.raises(t.IllegalTypeOverride, match="unknown binning strategy"):
        t.validate_override(
            ATTRS,
            name="age",
            target="nominal_binned",
            target_column="churned",
            options={"bin_strategy": "quantile"},
            target_type="nominal",
        )


def test_negative_merge_threshold_is_rejected():
    with pytest.raises(t.IllegalTypeOverride, match="rare-value threshold"):
        t.validate_override(
            ATTRS,
            name="age",
            target="nominal",
            target_column="churned",
            options={"merge_min": -1},
            target_type="nominal",
        )


def test_stored_garbage_options_fall_back_rather_than_failing_a_run():
    # override_filters runs on the worker against an already-validated spec. A value that
    # somehow drifted out of range must not kill the run — it falls back to the default.
    specs = t.override_filters(
        ATTRS,
        [{"name": "age", "typeOverride": "nominal_binned", "bins": "junk", "bin_strategy": "?"}],
        target_column="churned",
    )
    assert specs[0]["options"] == ["-B", str(t.DEFAULT_BINS), "-R", "2"]


def test_nominal_to_string_uses_C_flag_not_R():
    # NominalToString scopes with -C (verified against the WEKA jar), unlike the others.
    specs = t.override_filters(
        ATTRS, [{"name": "plan", "typeOverride": "string"}], target_column="churned"
    )
    assert specs == [
        {
            "filter": "weka.filters.unsupervised.attribute.NominalToString",
            "options": ["-C", "3"],
        }
    ]


def test_string_to_nominal():
    specs = t.override_filters(
        ATTRS, [{"name": "note", "typeOverride": "nominal"}], target_column="churned"
    )
    assert specs == [
        {
            "filter": "weka.filters.unsupervised.attribute.StringToNominal",
            "options": ["-R", "4"],
        }
    ]


def test_noop_override_is_skipped():
    # plan is already nominal; overriding to nominal yields no filter.
    specs = t.override_filters(
        ATTRS, [{"name": "plan", "typeOverride": "nominal"}], target_column="churned"
    )
    assert specs == []


def test_missing_and_empty_overrides_are_skipped():
    specs = t.override_filters(
        ATTRS,
        [{"name": "id"}, {"name": "age", "typeOverride": None}],
        target_column="churned",
    )
    assert specs == []


def test_reads_persisted_snake_case_key():
    # Domain-spec rows persist the override as ``type_override`` (Pydantic model_dump uses
    # the field name), NOT the camelCase wire alias. override_filters must honour both, or
    # the whole feature is a silent no-op at execution time.
    specs = t.override_filters(
        ATTRS,
        [{"name": "age", "role": "feature", "type_override": "nominal"}],
        target_column="churned",
    )
    assert specs == [
        {"filter": "weka.filters.unsupervised.attribute.NumericToNominal", "options": ["-R", "2"]}
    ]


def test_multiple_overrides_preserve_column_order():
    specs = t.override_filters(
        ATTRS,
        [
            {"name": "age", "typeOverride": "nominal"},
            {"name": "note", "typeOverride": "nominal"},
        ],
        target_column="churned",
    )
    assert [s["options"][-1] for s in specs] == ["2", "4"]


def test_target_column_override_is_rejected():
    with pytest.raises(t.IllegalTypeOverride, match="target column"):
        t.validate_override(
            ATTRS, name="churned", target="string", target_column="churned"
        )


def test_illegal_conversion_is_rejected_with_allowed_list():
    with pytest.raises(t.IllegalTypeOverride, match="numeric to date"):
        t.validate_override(ATTRS, name="age", target="date", target_column="churned")


def test_nominal_to_numeric_is_not_offered():
    # Explicitly asserts the deferred conversion stays rejected.
    with pytest.raises(t.IllegalTypeOverride):
        t.validate_override(ATTRS, name="plan", target="numeric", target_column=None)


def test_unknown_column_is_rejected():
    with pytest.raises(t.IllegalTypeOverride, match="unknown column"):
        t.validate_override(ATTRS, name="ghost", target="nominal", target_column=None)


def test_remove_filter_scopes_excluded_columns_by_1based_index():
    # id is attr 1, note is attr 4 → sorted, comma-joined 1-based range "1,4".
    assert t.remove_filter(ATTRS, ["note", "id"], target_column="churned") == [
        {"filter": "weka.filters.unsupervised.attribute.Remove", "options": ["-R", "1,4"]}
    ]


def test_remove_filter_never_removes_the_target():
    # Excluding the target would delete the label; it is skipped.
    assert t.remove_filter(ATTRS, ["churned"], target_column="churned") == []
    # ...and when mixed with a real exclusion, only the real one is in the range.
    assert t.remove_filter(ATTRS, ["churned", "age"], target_column="churned") == [
        {"filter": "weka.filters.unsupervised.attribute.Remove", "options": ["-R", "2"]}
    ]


def test_remove_filter_skips_unknown_and_dedupes():
    # Names absent from the schema are skipped (validation ran at save time); duplicates
    # collapse. Only ``age`` (attr 2) survives.
    assert t.remove_filter(ATTRS, ["ghost", "age", "age"], target_column="churned") == [
        {"filter": "weka.filters.unsupervised.attribute.Remove", "options": ["-R", "2"]}
    ]


def test_remove_filter_empty_input_yields_no_filter():
    assert t.remove_filter(ATTRS, [], target_column="churned") == []
    assert t.remove_filter(ATTRS, None, target_column="churned") == []
    # Only-unknown / only-target inputs also collapse to no filter (omit the key).
    assert t.remove_filter(ATTRS, ["ghost"], target_column="churned") == []
