"""Conditional routing for the GLAMLI graph (master §7; plan 04 §5).

Two decisions, both pure functions of state so they are trivially testable in
isolation (master §18 wants machine-checkable agent expectations, and routing is
the deterministic skeleton around the agents):

- :func:`route_after_execute` — after the executor runs, go to **explain** on
  success or **diagnose** on failure (``last_error`` set).
- :func:`route_after_diagnose` — after diagnosis, **retry** while under the
  per-run recovery cap, else **stop**. This is what makes the recovery loop
  bounded (master §5.7, §20).

The string returns are mapped to node names in :mod:`app.graph.workflow`.
"""

from __future__ import annotations

from app.graph.state import MAX_RECOVERY_ATTEMPTS_PER_RUN, GLAMLIState


def route_after_execute(state: GLAMLIState) -> str:
    """``"explain"`` if the run succeeded, ``"diagnose"`` if it failed.

    Failure is signalled by ``last_error`` being set on the state (the executor
    writes a structured error there; master §6)."""
    return "diagnose" if state.get("last_error") else "explain"


def route_after_diagnose(state: GLAMLIState) -> str:
    """``"retry"`` while under the recovery cap, otherwise ``"stop"``.

    ``recovery_attempts`` counts attempts already made in this run. Once it reaches
    :data:`MAX_RECOVERY_ATTEMPTS_PER_RUN`, the loop must end (master §5.7) — we go
    to ``stop`` and the Recovery Agent's ``stop`` message stands."""
    attempts = state.get("recovery_attempts") or 0
    if attempts >= MAX_RECOVERY_ATTEMPTS_PER_RUN:
        return "stop"
    return "retry"
