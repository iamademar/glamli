"""GLAMLI agent & LLM layer (master §5, §7; plan 04).

This package is the shared infrastructure every agent slice (06–10) consumes:

- :mod:`app.agents.llm` — the Azure OpenAI (or local stand-in) chat model.
- :mod:`app.agents.model_registry` — the approved semantic-id → WEKA class map.
- :mod:`app.agents.roles` — per-role tool allowlists and active stages (master §5).
- :mod:`app.agents.mcp_tools` — WEKA MCP tool loading + allowlist enforcement.
- :mod:`app.agents.prompts` — versioned, frozen role prompts.
- :mod:`app.agents.telemetry` — agent-run recorder (llm.*/agent.*/mcp.* events).
- :mod:`app.agents.satisfaction` — the offline SPUR-style evaluator.

Every participant-facing agent's explanation tone adapts to the user's
self-reported ``ml_expertise`` (:mod:`app.agents.tone`) — a static 3-way lookup,
not an inferred calibration. There is no LLM-driven expertise classifier.

Plan 04 builds the *shell*: individual agent node bodies and their HTTP endpoints
are filled in by the slices that use them. Nothing here exposes an LLM-controlled
file path or a raw WEKA class name (master §10).
"""
