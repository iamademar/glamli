"""Load WEKA MCP tools for an agent and enforce its role allowlist (plan 04 §2).

The agent layer binds WEKA tools to the LLM through ``langchain-mcp-adapters``
(:class:`MultiServerMCPClient` over the same stateless streamable-HTTP transport
the read-only :mod:`app.services.weka_mcp` client uses). But binding the *full*
48-tool registry to a model would let it call anything; the study requires each
role to see only the tools master §5 grants it (plan 04 §2).

So loading is two steps:

1. Load all tools the MCP server advertises (``load_mcp_tools``).
2. Keep only the ones in the role's allowlist (:mod:`app.agents.roles`), and wrap
   each so an *attempted* call to a non-allowlisted tool is rejected and logged as
   ``mcp.tool_rejected`` rather than executed.

The defence is layered: a non-allowlisted tool is never bound (so the model can't
normally reach it), and the guard wrapper rejects it even if a call slips through
(e.g. a hallucinated tool name routed by name). The path-exposing tools
(``weka_upload_dataset`` etc.) are in neither any allowlist nor — by construction —
the bound set.

``MultiServerMCPClient`` is created per call: the transport is stateless, so there
is no session to pool, and this keeps event-loop binding simple under FastAPI.
"""

from __future__ import annotations

from langchain_core.tools import BaseTool, StructuredTool

from app.agents.roles import NEVER_ALLOWED, AgentRole, allowlist_for, is_allowed
from app.config import settings


class ToolNotAllowed(RuntimeError):
    """A tool call was attempted that the agent's role does not permit.

    Carries enough context for the caller to record an ``mcp.tool_rejected`` event
    (master §11). Raised by the guard wrapper, never swallowed silently.
    """

    def __init__(self, *, role: AgentRole, tool: str):
        super().__init__(
            f"tool {tool!r} is not in the allowlist for role {role.value!r}"
        )
        self.role = role
        self.tool = tool


def _mcp_connection() -> dict:
    """The connection spec for the WEKA MCP server, from settings.

    HTTP (streamable) in compose; stdio is reserved for local dev but not yet
    wired here (the compose server is the supported path). Returns the dict shape
    ``MultiServerMCPClient`` expects.
    """
    if settings.weka_mcp_transport == "stdio":  # pragma: no cover - dev-only path
        raise NotImplementedError(
            "stdio MCP transport is not wired in the agent layer yet; use "
            "WEKA_MCP_TRANSPORT=http against the compose weka-mcp server."
        )
    return {"weka": {"url": settings.weka_mcp_url, "transport": "streamable_http"}}


async def load_all_tools() -> list[BaseTool]:
    """Load every tool the WEKA MCP server advertises (unfiltered).

    Used by startup checks (e.g. resolving the approved model registry against the
    real tool set) and as the input to :func:`load_role_tools`.
    """
    from langchain_mcp_adapters.client import MultiServerMCPClient

    client = MultiServerMCPClient(_mcp_connection())
    return await client.get_tools(server_name="weka")


def _guard(tool: BaseTool, role: AgentRole) -> BaseTool:
    """Wrap ``tool`` so a call is rejected unless the role allows it.

    Belt-and-braces: we only ever bind allowlisted tools, but if a call reaches a
    forbidden or non-allowlisted tool by any route, raise :class:`ToolNotAllowed`
    so the caller logs ``mcp.tool_rejected`` instead of the tool running.

    MCP-adapted tools are ``StructuredTool`` instances (verified: they carry
    ``coroutine``/``func``); a non-StructuredTool is returned unguarded since it has
    no such hook — the allowlist filter in :func:`load_role_tools` is the primary
    gate regardless.
    """
    if not isinstance(tool, StructuredTool):  # pragma: no cover - MCP tools are Structured
        return tool

    original_coroutine = tool.coroutine
    original_func = tool.func

    def _check() -> None:
        if not is_allowed(role, tool.name):
            raise ToolNotAllowed(role=role, tool=tool.name)

    if original_coroutine is not None:

        async def _aguarded(*args, **kwargs):
            _check()
            return await original_coroutine(*args, **kwargs)

        tool.coroutine = _aguarded

    if original_func is not None:

        def _guarded(*args, **kwargs):
            _check()
            return original_func(*args, **kwargs)

        tool.func = _guarded

    return tool


async def load_role_tools(role: AgentRole) -> list[BaseTool]:
    """Load the WEKA MCP tools ``role`` is permitted to use, guarded.

    The returned tools are safe to bind to the LLM: the set is already filtered to
    the role allowlist, and each is wrapped so an out-of-allowlist call raises
    :class:`ToolNotAllowed`. A role with an empty allowlist (e.g. Recovery) gets an
    empty list — correct, it is not a tool-calling agent.
    """
    allow = allowlist_for(role)
    if not allow:
        return []

    all_tools = await load_all_tools()
    selected = [
        _guard(t, role)
        for t in all_tools
        if t.name in allow and t.name not in NEVER_ALLOWED
    ]
    return selected
