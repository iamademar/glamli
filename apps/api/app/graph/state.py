"""The LangGraph shared state and the bounded-recovery limits (master §6, §5.7).

``GLAMLIState`` is the single source of truth in ``packages/contracts``; we re-export
it so the graph code imports it from one place, and we add only the recovery-loop
constants that the routing layer needs. Agents write validated objects into this
state rather than conversing with each other (master §6).
"""

from __future__ import annotations

from glamli_contracts import GLAMLIState

__all__ = [
    "GLAMLIState",
    "MAX_RETRIES_PER_OPERATION",
    "MAX_RECOVERY_ATTEMPTS_PER_RUN",
]

#: Hard recovery limits (master §5.7). The worker enforces the per-operation
#: retry; the graph's routing enforces the per-run cap so the recovery loop is
#: bounded and can never spin (master §20 "no unlimited agent loop").
MAX_RETRIES_PER_OPERATION = 1
MAX_RECOVERY_ATTEMPTS_PER_RUN = 2
