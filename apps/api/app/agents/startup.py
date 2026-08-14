"""Agent-layer startup checks (plan 04 §3 acceptance).

Run once at boot. Both checks are **non-fatal**: the app must start even when no
LLM and no WEKA are configured (the Plan 03 guarantee), so a failure here is logged
loudly but does not stop the server. A real deployment treats a WARNING here as a
release blocker.

1. :func:`check_role_allowlists` — assert no role lists a forbidden path tool
   (pure, always runs).
2. :func:`check_model_registry` — resolve every approved model id against the live
   ``weka_list_algorithms`` (needs weka-mcp; skipped with a log if unreachable).
"""

from __future__ import annotations

import json
import logging

from app.agents import model_registry
from app.agents.mcp_tools import load_all_tools
from app.agents.roles import assert_no_forbidden_tools

logger = logging.getLogger(__name__)


def check_role_allowlists() -> None:
    """Fail-fast invariant: no role exposes a path tool (master §10.1)."""
    assert_no_forbidden_tools()
    logger.info("agent role allowlists OK (no forbidden path tools)")


async def check_model_registry() -> list[str]:
    """Validate the approved model registry against live ``weka_list_algorithms``.

    Returns the list of approved classes NOT offered by WEKA (empty = all good).
    Logs and returns ``[]`` if weka-mcp is unreachable — boot must not depend on
    WEKA being up. A non-empty result is a configuration error (plan 04 §3).
    """
    try:
        tools = await load_all_tools()
    except Exception:
        logger.warning(
            "could not reach weka-mcp to validate the model registry; skipping "
            "(run the check once weka-mcp is up)"
        )
        return []

    tool_names = {t.name for t in tools}
    if "weka_list_algorithms" not in tool_names:
        logger.warning("weka_list_algorithms not advertised by weka-mcp; skipping check")
        return []

    # Invoke the discovery tool to get the offered classifier classes.
    list_tool = next(t for t in tools if t.name == "weka_list_algorithms")
    try:
        result = await list_tool.ainvoke({})
    except Exception:
        logger.warning("weka_list_algorithms call failed; skipping registry check")
        return []

    available = _extract_class_names(result)
    missing = model_registry.validate_against_algorithms(available)
    if missing:
        logger.error(
            "approved model registry references classes WEKA does not offer: %s",
            missing,
        )
    else:
        logger.info("approved model registry validated against weka_list_algorithms")
    return missing


def _extract_class_names(result: object) -> set[str]:
    """Pull WEKA class names out of a weka_list_algorithms result, shape-tolerant.

    Invoked through a LangChain tool, the result is the MCP content envelope —
    ``[{"type": "text", "text": "<JSON string>"}]`` — so the real payload (e.g.
    ``{"classifiers": {"functions": ["weka.classifiers.functions.Logistic", …]}}``)
    is a JSON *string* nested in a ``text`` block. We unwrap that, then walk
    whatever structure we get and collect anything that looks like a ``weka.*``
    class name. A bare string that is itself JSON is also parsed, so this tolerates
    both the enveloped and the already-decoded shapes.
    """
    found: set[str] = set()

    def _walk(node: object) -> None:
        if isinstance(node, str):
            stripped = node.strip()
            if stripped.startswith("weka."):
                found.add(stripped)
            elif stripped.startswith(("{", "[")):
                # A nested JSON string (the MCP text block, or a re-encoded list).
                try:
                    _walk(json.loads(stripped))
                except json.JSONDecodeError:
                    pass
        elif isinstance(node, dict):
            for v in node.values():
                _walk(v)
        elif isinstance(node, (list, tuple)):
            for v in node:
                _walk(v)

    _walk(result)
    return found
