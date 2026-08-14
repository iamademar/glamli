"""Enriched MCP error parsing (plan 10, master §10.5).

``weka_mcp._tool_error`` lifts the structured WEKA error shape
(``code``/``userMessage``/``recoverable``/``allowedRecoveries``) off a tool-level
failure so the Recovery agent can branch on it, and degrades to a plain string for a
non-structured error. Pure unit tests — no live MCP.
"""

from __future__ import annotations

import json

from app.services.weka_mcp import WekaMcpError, _tool_error


def test_structured_error_is_parsed():
    text = json.dumps(
        {
            "code": "NOT_NOMINAL_CLASS",
            "technicalMessage": "Unsupported class type: numeric",
            "userMessage": "This task needs a category to predict.",
            "recoverable": True,
            "allowedRecoveries": ["select_another_target", "change_task_type"],
        }
    )
    err = _tool_error("weka_predict", text)
    assert isinstance(err, WekaMcpError)
    assert err.error_code == "NOT_NOMINAL_CLASS"
    assert err.user_message == "This task needs a category to predict."
    assert err.recoverable is True
    assert err.allowed_recoveries == ["select_another_target", "change_task_type"]
    # The technical message is folded into the exception text for logs.
    assert "Unsupported class type" in str(err)


def test_plain_string_error_degrades_gracefully():
    err = _tool_error("weka_train", "MCP error -32602: bad params")
    assert err.error_code is None
    assert err.user_message is None
    assert err.recoverable is None
    assert err.allowed_recoveries == []
    assert "bad params" in str(err)


def test_json_without_a_code_is_treated_as_plain():
    # A JSON object that is not the enriched shape (no string ``code``) is not lifted.
    err = _tool_error("weka_evaluate", json.dumps({"error": "boom"}))
    assert err.error_code is None
    assert err.allowed_recoveries == []
