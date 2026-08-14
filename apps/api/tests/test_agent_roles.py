"""Role allowlist + MCP guard tests (master §5, §10.1; plan 04 §2).

The safety-critical invariants: path tools are never allowlisted, each role sees
only its tools, and the guard wrapper rejects an out-of-allowlist call even if it
is reached directly.
"""

from __future__ import annotations

import pytest
from langchain_core.tools import StructuredTool

from app.agents.mcp_tools import ToolNotAllowed, _guard
from app.agents.roles import (
    NEVER_ALLOWED,
    ROLE_TOOL_ALLOWLISTS,
    AgentRole,
    assert_no_forbidden_tools,
    is_allowed,
)


def test_no_role_lists_a_forbidden_path_tool():
    # Master §10.1: upload/download/import are never in any allowlist.
    assert_no_forbidden_tools()
    for tools in ROLE_TOOL_ALLOWLISTS.values():
        assert not (tools & NEVER_ALLOWED)


@pytest.mark.parametrize("forbidden", sorted(NEVER_ALLOWED))
def test_forbidden_tools_are_never_allowed_for_any_role(forbidden):
    for role in AgentRole:
        assert not is_allowed(role, forbidden)


def test_eda_checklist_has_read_only_eda_tools_only():
    allow = ROLE_TOOL_ALLOWLISTS[AgentRole.EDA_CHECKLIST]
    assert "weka_histogram" in allow  # an EDA read tool it should have
    assert "weka_train" not in allow  # never a training tool (read-only role)
    assert "weka_predict" not in allow


def test_recovery_role_has_no_tools():
    # The Recovery agent interprets a structured error; it calls no tools (§5.7).
    assert ROLE_TOOL_ALLOWLISTS[AgentRole.RECOVERY] == frozenset()


# --- Guard wrapper ------------------------------------------------------------

def _make_tool(name: str):
    async def _run() -> str:
        return f"ran {name}"

    return StructuredTool.from_function(coroutine=_run, name=name, description=name)


async def test_guard_allows_an_allowlisted_tool():
    # weka_histogram IS in the EDA Checklist allowlist → call passes through.
    tool = _guard(_make_tool("weka_histogram"), AgentRole.EDA_CHECKLIST)
    assert await tool.ainvoke({}) == "ran weka_histogram"


async def test_guard_rejects_a_non_allowlisted_tool():
    # weka_train is NOT in the EDA Checklist allowlist → guard raises, never runs.
    tool = _guard(_make_tool("weka_train"), AgentRole.EDA_CHECKLIST)
    with pytest.raises(ToolNotAllowed) as exc:
        await tool.ainvoke({})
    assert exc.value.tool == "weka_train"
    assert exc.value.role is AgentRole.EDA_CHECKLIST
