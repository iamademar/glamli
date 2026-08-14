"""GLAMLI LangGraph workflow (master §6, §7; plan 04 §5).

The graph shell: shared state, node graph, routing, and the bounded-recovery loop.
Node *bodies* are filled in by the slices that own them (06–10); this package wires
the topology and the control flow so those slices plug in without re-deriving it.

FastAPI invokes only the node/subgraph relevant to the current stage — the graph
never auto-runs the whole workflow on every message (master §7).
"""
