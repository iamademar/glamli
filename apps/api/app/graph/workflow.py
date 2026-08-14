"""Assemble the GLAMLI workflow graph (master §7; plan 04 §5).

This builds the *topology* only — the node names, edges, and the bounded-recovery
loop — with placeholder node bodies. Each placeholder raises
:class:`NodeNotImplemented` naming the slice that fills it (06–10), so an attempt
to actually run an unfinished node fails loudly rather than silently no-oping. The
graph still **compiles**, so its structure (nodes present, success/failure
branches, the bounded retry loop) is testable now (master §18), and slices later
swap a placeholder for a real node without touching the wiring.

Topology (master §7):

    Task Framing → Data Analysis → Plan Experiment → Validate Plan → Execute
        success → Explain Results → END
        failure → Diagnose Error → (retry → Execute) | (stop → END)

FastAPI does not run this whole graph per message; it invokes the node/subgraph for
the current stage (master §7). The compiled graph is the shared definition those
stage handlers target.
"""

from __future__ import annotations

from langgraph.graph import END, START, StateGraph

from app.graph.routing import route_after_diagnose, route_after_execute
from app.graph.state import GLAMLIState

# Node names — referenced by stage handlers and tests; keep stable.
TASK_FRAMING = "task_framing"
DATA_ANALYSIS = "data_analysis"
PLAN_EXPERIMENT = "plan_experiment"
VALIDATE_PLAN = "validate_plan"
EXECUTE = "execute"
EXPLAIN = "explain"
DIAGNOSE = "diagnose"


class NodeNotImplemented(NotImplementedError):
    """A graph node body has not been implemented by its slice yet."""


def _placeholder(name: str, slice_ref: str):
    """Build a node body that fails loudly until its slice fills it in."""

    async def _node(state: GLAMLIState) -> GLAMLIState:
        raise NodeNotImplemented(
            f"graph node {name!r} is a plan-04 shell stub; implemented by {slice_ref}"
        )

    _node.__name__ = f"node_{name}"
    return _node


def build_graph() -> StateGraph:
    """Return the (uncompiled) GLAMLI ``StateGraph`` with placeholder nodes.

    Returned uncompiled so a slice can override a node (``add_node`` again) before
    compiling. Use :func:`compile_graph` for a ready-to-run graph in tests."""
    g: StateGraph = StateGraph(GLAMLIState)

    # Nodes — bodies filled by their slices.
    g.add_node(TASK_FRAMING, _placeholder(TASK_FRAMING, "slice 07 (Domain)"))
    g.add_node(DATA_ANALYSIS, _placeholder(DATA_ANALYSIS, "slice 06 (Explore)"))
    g.add_node(PLAN_EXPERIMENT, _placeholder(PLAN_EXPERIMENT, "slice 08 (Setup)"))
    g.add_node(VALIDATE_PLAN, _placeholder(VALIDATE_PLAN, "slice 08 (Setup)"))
    g.add_node(EXECUTE, _placeholder(EXECUTE, "slice 09 (Run/worker)"))
    g.add_node(EXPLAIN, _placeholder(EXPLAIN, "slice 10 (Predict/Results)"))
    g.add_node(DIAGNOSE, _placeholder(DIAGNOSE, "slice 09/10 (Recovery)"))

    # Linear spine.
    g.add_edge(START, TASK_FRAMING)
    g.add_edge(TASK_FRAMING, DATA_ANALYSIS)
    g.add_edge(DATA_ANALYSIS, PLAN_EXPERIMENT)
    g.add_edge(PLAN_EXPERIMENT, VALIDATE_PLAN)
    g.add_edge(VALIDATE_PLAN, EXECUTE)

    # Success vs failure after execution.
    g.add_conditional_edges(
        EXECUTE,
        route_after_execute,
        {"explain": EXPLAIN, "diagnose": DIAGNOSE},
    )
    g.add_edge(EXPLAIN, END)

    # Bounded recovery loop: retry re-enters Execute; stop ends the run.
    g.add_conditional_edges(
        DIAGNOSE,
        route_after_diagnose,
        {"retry": EXECUTE, "stop": END},
    )

    return g


def compile_graph():
    """Compile the GLAMLI graph (no checkpointer; the slices configure one)."""
    return build_graph().compile()
