"""Unit tests for the run phase-timing instrumentation (app.services.run_timing)."""

from __future__ import annotations

import logging

import pytest

from app.services.run_timing import NullTimings, RunTimings


def test_phase_accumulates_repeat_entries():
    """The same label entered twice yields one entry with count 2."""
    timings = RunTimings("run_test")
    for _ in range(2):
        with timings.phase("evaluate"):
            pass
    assert set(timings.phases) == {"evaluate"}
    assert timings.phases["evaluate"].count == 2
    assert timings.phases["evaluate"].total_ms >= 0.0


def test_distinct_labels_stay_separate():
    timings = RunTimings("run_test")
    with timings.phase("train:baseline"):
        pass
    with timings.phase("train:random_forest"):
        pass
    assert set(timings.phases) == {"train:baseline", "train:random_forest"}
    assert all(p.count == 1 for p in timings.phases.values())


def test_phase_records_time_even_when_the_block_raises():
    """A failing stage must still be measured, and the error must propagate."""
    timings = RunTimings("run_test")
    with pytest.raises(ValueError):
        with timings.phase("evaluate"):
            raise ValueError("weka blew up")
    assert timings.phases["evaluate"].count == 1


def test_record_accepts_a_premeasured_duration():
    timings = RunTimings("run_test")
    timings.record("model_card:rf", 1500.0)
    timings.record("model_card:rf", 500.0)
    assert timings.phases["model_card:rf"].total_ms == 2000.0
    assert timings.phases["model_card:rf"].count == 2


def test_log_summary_emits_ranked_phases(caplog):
    """Slowest phase first, under a header naming the run and the note."""
    timings = RunTimings("run_abc")
    timings.record("fast", 10.0)
    timings.record("slow", 5000.0)
    with caplog.at_level(logging.INFO, logger="glamli.run_timing"):
        timings.log_summary(note="pipeline")
    messages = [r.getMessage() for r in caplog.records]
    assert any("run_abc" in m and "pipeline" in m for m in messages)
    slow_at = next(i for i, m in enumerate(messages) if "slow" in m)
    fast_at = next(i for i, m in enumerate(messages) if "fast" in m)
    assert slow_at < fast_at, "phases should be logged slowest-first"


def test_log_summary_shares_never_exceed_100_percent(caplog):
    """Durations fed via ``record`` are not bounded by this object's lifetime.

    Guards the denominator: using raw wall-clock there produced shares in the millions.
    """
    timings = RunTimings("run_abc")
    timings.record("slow", 60_000.0)
    with caplog.at_level(logging.INFO, logger="glamli.run_timing"):
        timings.log_summary()
    percentages = [
        float(part.rstrip("%"))
        for record in caplog.records
        for part in record.getMessage().split()
        if part.endswith("%")
    ]
    assert percentages, "expected at least one percentage share in the summary"
    assert all(0.0 <= p <= 100.0 for p in percentages), percentages


def test_log_summary_reports_uninstrumented_remainder(caplog):
    """Wall-clock not covered by any phase is surfaced as 'other'."""
    timings = RunTimings("run_abc")
    timings._started_ms -= 10_000.0  # pretend the run began 10s ago
    timings.record("slow", 1000.0)
    with caplog.at_level(logging.INFO, logger="glamli.run_timing"):
        timings.log_summary()
    assert any("other" in r.getMessage() for r in caplog.records)


def test_log_summary_handles_a_run_with_no_phases(caplog):
    timings = RunTimings("run_empty")
    with caplog.at_level(logging.INFO, logger="glamli.run_timing"):
        timings.log_summary()
    assert any("no phases recorded" in r.getMessage() for r in caplog.records)


def test_null_timings_is_inert(caplog):
    """The no-op variant records nothing and logs nothing, but still yields."""
    timings = NullTimings()
    entered = False
    with timings.phase("evaluate"):
        entered = True
    timings.record("anything", 100.0)
    with caplog.at_level(logging.INFO, logger="glamli.run_timing"):
        timings.log_summary(note="ignored")
    assert entered, "NullTimings.phase must still run its block"
    assert timings.phases == {}
    assert caplog.records == []
