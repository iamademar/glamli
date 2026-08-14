"""Minimal async client for the WEKA MCP server over streamable HTTP.

The MCP server (`services/weka-mcp`) runs the transport in **stateless** mode
(`sessionIdGenerator: undefined`, `enableJsonResponse: true`), so a single
self-contained POST to ``/mcp`` carrying a ``tools/call`` request returns a plain
JSON-RPC body — no ``initialize`` handshake, no session id, no SSE framing. That
makes a hand-rolled httpx client both sufficient and simpler than pulling in the
MCP SDK; the agent layer (Plan 04) will later load the same tools through
``langchain-mcp-adapters`` for LLM use, but read-only server-side calls like the
dataset profile go through here.

Tool-call result shape (verified live against weka-mcp):

    {"jsonrpc": "2.0", "id": ..., "result": {
        "content": [{"type": "text", "text": "<JSON string>"}],
        "isError"?: true}}

A tool-level failure sets ``result.isError`` and the text block is a plain
``"MCP error -32602: ..."`` string (NOT JSON), so we check ``isError`` and treat a
JSON-decode failure of the text as an error as well. Transport / JSON-RPC failures
surface as a top-level ``error`` key or a non-2xx status.

This module only calls **read-only** allowlisted tools. The path-exposing
``weka_upload_dataset`` is intentionally never called from here — FastAPI uploads
bytes directly via :mod:`app.services.weka_api` (master §10.1).
"""

from __future__ import annotations

import json
import uuid

import httpx

from app.config import settings

# Accept both content types: the server replies with JSON (enableJsonResponse),
# but the spec lets a server choose SSE, so we advertise we can take either.
_BASE_HEADERS = {
    "Content-Type": "application/json",
    "Accept": "application/json, text/event-stream",
}


def _headers() -> dict[str, str]:
    """Request headers, including the shared-secret auth header when configured.

    Master §10.6 "authenticate requests from FastAPI where practical" — defense
    in depth on top of weka-mcp's internal-only Container Apps ingress (the
    primary control). Read from settings at call time, not module import time,
    so tests that configure the secret via env vars see it take effect.
    """
    headers = dict(_BASE_HEADERS)
    if settings.weka_mcp_shared_secret:
        headers["X-Internal-Auth"] = settings.weka_mcp_shared_secret
    return headers

# Short connect timeout so a genuine outage fails fast; long read timeout so a
# slow-but-alive computation (e.g. RandomForest cross-validation on a large dataset)
# is allowed to finish. The read budget is configurable via WEKA_MCP_TIMEOUT_SECONDS.
_TIMEOUT = httpx.Timeout(settings.weka_mcp_timeout_seconds, connect=10.0)


class WekaMcpError(RuntimeError):
    """A WEKA MCP tool call failed (transport, JSON-RPC, or tool-level error).

    For a tool-level WEKA failure the enriched error shape (master §10.5) is parsed
    out of the error payload when present: ``error_code`` is the machine-readable
    WEKA code (e.g. ``NOT_NOMINAL_CLASS``), ``user_message`` is the participant-facing
    text, ``recoverable`` says whether an automatic recovery may be attempted, and
    ``allowed_recoveries`` is the set of actions the Recovery agent may choose from.
    These are ``None``/empty for transport or JSON-RPC failures.

    ``code`` remains the numeric JSON-RPC error code (unchanged) to avoid a breaking
    type change; branch on ``error_code`` for WEKA tool codes.
    """

    def __init__(
        self,
        message: str,
        *,
        tool: str | None = None,
        code: int | None = None,
        error_code: str | None = None,
        user_message: str | None = None,
        recoverable: bool | None = None,
        allowed_recoveries: list[str] | None = None,
    ):
        super().__init__(message)
        self.tool = tool
        self.code = code
        self.error_code = error_code
        self.user_message = user_message
        self.recoverable = recoverable
        self.allowed_recoveries = allowed_recoveries or []


def _parse_sse(text: str) -> dict:
    """Extract the JSON object from an SSE ``event: message\\ndata: {...}`` body.

    Only used if a server ignores ``enableJsonResponse`` and streams instead; the
    compose server returns plain JSON, but parsing both keeps us robust.
    """
    for line in text.splitlines():
        line = line.strip()
        if line.startswith("data:"):
            return json.loads(line[len("data:") :].strip())
    raise WekaMcpError("could not parse SSE response body")


def _tool_error(name: str, text: str) -> WekaMcpError:
    """Build a WekaMcpError from a tool-level error text.

    When ``text`` is the enriched WEKA error shape (a JSON object with a ``code``),
    lift ``code``/``userMessage``/``recoverable``/``allowedRecoveries`` onto the
    exception so the Recovery agent can branch without parsing prose. Otherwise fall
    back to the plain-string form (unchanged behaviour).
    """
    try:
        payload = json.loads(text)
    except (json.JSONDecodeError, ValueError):
        payload = None
    if isinstance(payload, dict) and isinstance(payload.get("code"), str):
        message = payload.get("technicalMessage") or payload.get("error") or text
        allowed = payload.get("allowedRecoveries")
        return WekaMcpError(
            f"tool {name!r} failed: {message}",
            tool=name,
            error_code=payload["code"],
            user_message=payload.get("userMessage"),
            recoverable=payload.get("recoverable"),
            allowed_recoveries=list(allowed) if isinstance(allowed, list) else None,
        )
    return WekaMcpError(f"tool {name!r} failed: {text}", tool=name)


async def call_tool(name: str, arguments: dict) -> dict:
    """Call a WEKA MCP tool and return its decoded JSON payload.

    Raises :class:`WekaMcpError` on any transport, protocol, or tool-level
    failure. Caller is responsible for mapping that to an HTTP status.
    """
    body = {
        "jsonrpc": "2.0",
        "id": str(uuid.uuid4()),
        "method": "tools/call",
        "params": {"name": name, "arguments": arguments},
    }

    try:
        async with httpx.AsyncClient(timeout=_TIMEOUT) as client:
            resp = await client.post(settings.weka_mcp_url, json=body, headers=_headers())
    except httpx.TimeoutException as exc:  # the call ran past the read budget
        raise WekaMcpError(
            f"weka-mcp timed out after {settings.weka_mcp_timeout_seconds:.0f}s "
            f"for tool {name!r}: {exc}",
            tool=name,
        ) from exc
    except httpx.HTTPError as exc:  # connect/transport failure — genuinely unreachable
        raise WekaMcpError(f"weka-mcp unreachable: {exc}", tool=name) from exc

    if resp.status_code >= 400:
        raise WekaMcpError(
            f"weka-mcp HTTP {resp.status_code} for tool {name!r}", tool=name
        )

    # Body is JSON (stateless mode) or, defensively, SSE-framed.
    ctype = resp.headers.get("content-type", "")
    try:
        envelope = resp.json() if "application/json" in ctype else _parse_sse(resp.text)
    except (json.JSONDecodeError, ValueError) as exc:
        raise WekaMcpError(f"weka-mcp returned a non-JSON body for {name!r}", tool=name) from exc

    if "error" in envelope:  # JSON-RPC transport-level error
        err = envelope["error"] or {}
        raise WekaMcpError(
            f"weka-mcp JSON-RPC error for {name!r}: {err.get('message')}",
            tool=name,
            code=err.get("code"),
        )

    result = envelope.get("result") or {}
    content = result.get("content") or []
    if not content or "text" not in content[0]:
        raise WekaMcpError(f"weka-mcp returned no content for {name!r}", tool=name)

    text = content[0]["text"]
    # Tool-level error. The MCP server emits the enriched WEKA error shape (master
    # §10.5) as a JSON string for a WekaApiError; older/other errors are a plain
    # string. Parse the structured shape when present so the Recovery agent can branch
    # on ``error_code``/``recoverable``/``allowed_recoveries``.
    if result.get("isError"):
        raise _tool_error(name, text)
    try:
        return json.loads(text)
    except json.JSONDecodeError as exc:
        # An isError-less non-JSON body still means the tool didn't return data.
        raise WekaMcpError(f"tool {name!r} returned non-JSON: {text[:200]}", tool=name) from exc
