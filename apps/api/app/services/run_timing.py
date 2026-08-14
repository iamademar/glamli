"""Phase-level wall-clock timing for a model run (diagnostic instrumentation).

Answers "where does the ~N minutes of a run actually go?" at a coarser grain than the
per-call ``tool_calls`` telemetry rows: those record every WEKA round-trip individually,
but reconstructing "how much of the run was cross-validation vs the learning curve vs
the post-completion model cards" from them means re-deriving which call belonged to
which pipeline phase after the fact.

This is *operational* instrumentation, deliberately separate from the research
telemetry in :mod:`app.agents.telemetry` (master §15): it writes to the logger only,
never to the DB, and nothing in the product reads it. It is safe to leave enabled --
the overhead is one monotonic clock read per phase -- and safe to delete once the
performance question it exists to answer is settled.

Usage::

    timings = RunTimings(run_id)
    async with timings.phase("evaluating"):
        ...
    timings.log_summary()

Phases may be entered repeatedly (the executor trains candidates in a loop); repeat
entries accumulate into a total and a call count for that label.
"""

from __future__ import annotations

import logging
from collections.abc import Iterator
from contextlib import contextmanager
from dataclasses import dataclass, field

from app.agents.telemetry import now_ms

logger = logging.getLogger("glamli.run_timing")


@dataclass
class _Phase:
    """Accumulated wall-clock for one phase label."""

    total_ms: float = 0.0
    count: int = 0


@dataclass
class RunTimings:
    """Accumulates per-phase wall-clock for a single run.

    Not thread-safe and not concurrency-safe: phases are assumed to be entered
    sequentially, which matches the executor's serial pipeline. A phase entered while
    another is open still records correctly (each context manager owns its own start
    stamp), but the totals will then double-count the overlap -- so nest with care and
    read overlapping phases as "time inside", not "share of the run".
    """

    run_id: str
    phases: dict[str, _Phase] = field(default_factory=dict)
    _started_ms: float = field(default_factory=now_ms)

    @contextmanager
    def phase(self, label: str) -> Iterator[None]:
        """Time a block and accumulate it under ``label``.

        Records the elapsed time even when the block raises, so a failed run still
        reports where it spent its time before failing, then re-raises.
        """
        started = now_ms()
        try:
            yield
        finally:
            elapsed = now_ms() - started
            entry = self.phases.setdefault(label, _Phase())
            entry.total_ms += elapsed
            entry.count += 1

    def record(self, label: str, elapsed_ms: float) -> None:
        """Accumulate a pre-measured duration (for callers that time it themselves)."""
        entry = self.phases.setdefault(label, _Phase())
        entry.total_ms += elapsed_ms
        entry.count += 1

    @property
    def elapsed_ms(self) -> float:
        """Total wall-clock since this ``RunTimings`` was constructed."""
        return now_ms() - self._started_ms

    def log_summary(self, *, note: str = "") -> None:
        """Emit one INFO line per phase plus a total, slowest phase first.

        Percentages are of the total elapsed wall-clock, so they will not sum to 100 --
        the difference is un-instrumented time (DB writes, progress commits, the gaps
        between phases), which is itself a useful signal when it is large.
        """
        if not self.phases:
            logger.info(
                "run %s timing: no phases recorded (%.1fs)", self.run_id, self.elapsed_ms / 1000.0
            )
            return
        accounted = sum(e.total_ms for e in self.phases.values())
        # Normally wall-clock >= the sum of the phases. Durations fed in via ``record``
        # are not bounded by this object's lifetime, though, so take whichever is larger
        # as the denominator — otherwise the shares read as absurd percentages.
        total = max(self.elapsed_ms, accounted)
        ranked = sorted(self.phases.items(), key=lambda kv: kv[1].total_ms, reverse=True)
        header = f"run {self.run_id} timing"
        if note:
            header = f"{header} [{note}]"
        logger.info("%s: total %.1fs across %d phases", header, total / 1000.0, len(ranked))
        for label, entry in ranked:
            share = (entry.total_ms / total * 100.0) if total > 0 else 0.0
            per_call = entry.total_ms / entry.count if entry.count else 0.0
            logger.info(
                "  %-28s %8.1fs  %5.1f%%  (%d call%s, %.1fs each)",
                label,
                entry.total_ms / 1000.0,
                share,
                entry.count,
                "" if entry.count == 1 else "s",
                per_call / 1000.0,
            )
        unaccounted = total - accounted
        # Sub-millisecond remainders are rounding noise, not a finding worth a line.
        if unaccounted > 1.0:
            share = (unaccounted / total * 100.0) if total > 0 else 0.0
            logger.info(
                "  %-28s %8.1fs  %5.1f%%  (uninstrumented: DB writes, progress commits)",
                "other",
                unaccounted / 1000.0,
                share,
            )


class NullTimings(RunTimings):
    """A no-op ``RunTimings`` for callers (and tests) that don't want the logging.

    Keeps the executor's timing parameter optional without threading ``None`` checks
    through every phase site.
    """

    def __init__(self) -> None:
        super().__init__(run_id="")

    @contextmanager
    def phase(self, label: str) -> Iterator[None]:
        yield

    def record(self, label: str, elapsed_ms: float) -> None:
        return

    def log_summary(self, *, note: str = "") -> None:
        return
