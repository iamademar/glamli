"""LangGraph shell + routing tests (master §7; plan 04 §5).

The graph compiles with all nodes present, the success/failure branch is correct,
and the recovery loop is bounded by the per-run cap.
"""

from __future__ import annotations

import pytest

from app.graph.routing import route_after_diagnose, route_after_execute
from app.graph.state import MAX_RECOVERY_ATTEMPTS_PER_RUN
from app.graph.workflow import (
    DATA_ANALYSIS,
    DIAGNOSE,
    EXECUTE,
    EXPLAIN,
    PLAN_EXPERIMENT,
    TASK_FRAMING,
    VALIDATE_PLAN,
    NodeNotImplemented,
    build_graph,
    compile_graph,
)


def test_graph_compiles_with_all_nodes():
    g = compile_graph().get_graph()
    nodes = {n for n in g.nodes if n not in ("__start__", "__end__")}
    assert nodes == {
        TASK_FRAMING,
        DATA_ANALYSIS,
        PLAN_EXPERIMENT,
        VALIDATE_PLAN,
        EXECUTE,
        EXPLAIN,
        DIAGNOSE,
    }


def test_route_after_execute_success_goes_to_explain():
    assert route_after_execute({"last_error": None}) == "explain"


def test_route_after_execute_failure_goes_to_diagnose():
    assert route_after_execute({"last_error": {"code": "TRAIN_FAILED"}}) == "diagnose"


def test_recovery_loop_retries_under_cap():
    assert route_after_diagnose({"recovery_attempts": 0}) == "retry"
    assert route_after_diagnose({"recovery_attempts": MAX_RECOVERY_ATTEMPTS_PER_RUN - 1}) == "retry"


def test_recovery_loop_stops_at_cap():
    # Bounded loop (master §5.7, §20): once the cap is reached, stop, never retry.
    assert route_after_diagnose({"recovery_attempts": MAX_RECOVERY_ATTEMPTS_PER_RUN}) == "stop"
    assert route_after_diagnose({"recovery_attempts": MAX_RECOVERY_ATTEMPTS_PER_RUN + 1}) == "stop"


async def test_placeholder_node_fails_loudly():
    # A shell node must not silently no-op; running it before its slice fills it in
    # raises NodeNotImplemented naming the responsible slice.
    g = build_graph()
    node = g.nodes[EXECUTE].runnable  # the placeholder callable
    with pytest.raises(NodeNotImplemented):
        await node.ainvoke({})
