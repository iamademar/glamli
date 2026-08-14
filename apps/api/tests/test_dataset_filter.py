"""Tests for the Data Preview row filter (WEKA SubsetByExpression).

Two layers: pure unit tests for the expression builder (exact emitted strings —
these encode the semantics verified against weka-dev 3.9.6), and endpoint tests
with the WEKA boundary mocked in the ``test_datasets`` style, asserting the MCP
call arguments and the HTTP error mapping.
"""

from __future__ import annotations

import pytest
from helpers import start_project_session

from app.schemas.datasets import FilterRule
from app.services import weka_api, weka_mcp
from app.services.filter_expression import InvalidFilterRule, build_subset_expression

# Stored WEKA schema shape (Dataset.attributes) — order defines ATT indices.
_ATTRS = [
    {"name": "age", "type": "numeric"},
    {"name": "balance", "type": "numeric"},
    {"name": "job", "type": "nominal", "values": ["admin.", "technician"]},
    {"name": "note", "type": "string"},
]


def _rule(column: str, operator: str, value=None) -> FilterRule:
    return FilterRule(column=column, operator=operator, value=value)


# --- expression builder: emitted strings ---------------------------------------

@pytest.mark.parametrize(
    ("operator", "expected"),
    [
        ("eq", "(ATT1 = 30)"),
        ("neq", "(not (ATT1 = 30))"),  # no != in WEKA; negation includes missing rows
        ("gt", "(ATT1 > 30)"),
        ("gte", "(ATT1 >= 30)"),
        ("lt", "(ATT1 < 30)"),
        ("lte", "(ATT1 <= 30)"),
    ],
)
def test_numeric_operators(operator: str, expected: str) -> None:
    assert build_subset_expression([_rule("age", operator, 30)], "all", _ATTRS) == expected


def test_nominal_is_and_is_not() -> None:
    assert (
        build_subset_expression([_rule("job", "is", "admin.")], "all", _ATTRS)
        == "(ATT3 is 'admin.')"
    )
    assert (
        build_subset_expression([_rule("job", "is_not", "admin.")], "all", _ATTRS)
        == "(not (ATT3 is 'admin.'))"
    )


def test_string_attribute_allows_is_without_value_list() -> None:
    assert (
        build_subset_expression([_rule("note", "is", "foo")], "all", _ATTRS)
        == "(ATT4 is 'foo')"
    )


def test_missing_operators_any_type() -> None:
    assert (
        build_subset_expression([_rule("age", "is_missing")], "all", _ATTRS)
        == "(ismissing(ATT1))"
    )
    assert (
        build_subset_expression([_rule("job", "not_missing")], "all", _ATTRS)
        == "(not ismissing(ATT3))"
    )


def test_mode_joins_clauses() -> None:
    rules = [_rule("age", "gt", 30), _rule("job", "is", "admin.")]
    assert (
        build_subset_expression(rules, "all", _ATTRS)
        == "(ATT1 > 30) and (ATT3 is 'admin.')"
    )
    assert (
        build_subset_expression(rules, "any", _ATTRS)
        == "(ATT1 > 30) or (ATT3 is 'admin.')"
    )


def test_numeric_formats_are_plain_fixed_point() -> None:
    # Integral floats collapse to ints; tiny values never use e-notation.
    assert build_subset_expression([_rule("age", "eq", 30.0)], "all", _ATTRS) == "(ATT1 = 30)"
    assert (
        build_subset_expression([_rule("balance", "gt", 0.0000005)], "all", _ATTRS)
        == "(ATT2 > 0.0000005)"
    )
    # String-typed numbers (from text inputs) are accepted.
    assert build_subset_expression([_rule("age", "lt", "25.5")], "all", _ATTRS) == "(ATT1 < 25.5)"


@pytest.mark.parametrize(
    "rules_kwargs",
    [
        ("nope", "eq", 1),  # unknown column
        ("job", "gt", 1),  # numeric op on nominal
        ("age", "is", "x"),  # nominal op on numeric
        ("age", "eq", None),  # value required
        ("age", "is_missing", 1),  # value forbidden
        ("age", "eq", "NaN"),  # non-finite
        ("age", "eq", "inf"),
        ("age", "eq", "abc"),  # not a number
        ("job", "is", "cleaner"),  # not in the stored value set
        ("job", "is", "adm'in"),  # single quote (injection guard)
        ("job", "is", ""),  # empty value
    ],
)
def test_invalid_rules_raise(rules_kwargs) -> None:
    column, operator, value = rules_kwargs
    with pytest.raises(InvalidFilterRule):
        build_subset_expression([_rule(column, operator, value)], "all", _ATTRS)


def test_empty_rules_and_bad_mode_raise() -> None:
    with pytest.raises(InvalidFilterRule):
        build_subset_expression([], "all", _ATTRS)
    with pytest.raises(InvalidFilterRule):
        build_subset_expression([_rule("age", "eq", 1)], "some", _ATTRS)


# --- endpoint ------------------------------------------------------------------

_META = {
    "name": "x",
    "format": "csv",
    "numInstances": 100,
    "classAttribute": "job",
    "attributes": _ATTRS,
}
_SUMMARY = {"attributes": [{"name": "age", "type": "numeric", "numeric": {"min": 18}}]}
_UPLOAD_PREVIEW = {"head": [{"age": 37, "balance": 1123.0, "job": "admin.", "note": "a"}]}

_FILTERED = {
    "dataset": "whatever",
    "numInstances": 42,
    "totalInstances": 100,
    "sampled": 2,
    "numAttributes": 4,
    "attributes": _ATTRS,
    "filtersApplied": ["weka.filters.unsupervised.instance.SubsetByExpression"],
    "head": [
        {"age": 37, "balance": 1123.0, "job": "admin.", "note": None},
        {"age": 45, "balance": None, "job": "technician", "note": "b"},
    ],
}


def _patch_weka(monkeypatch, captured: list | None = None, filtered=None):
    """Upload happy path + transform_preview that records its args.

    The first transform_preview call is the upload's noop preview; later calls
    (the filter endpoint) return ``filtered`` and are appended to ``captured``.
    """

    async def fake_upload(*, name, filename, content):
        return {"name": name, "format": "csv", "numInstances": 100, "numAttributes": 4}

    async def fake_call(tool, args):
        if tool == "weka_get_dataset":
            return _META
        if tool == "weka_dataset_summary":
            return _SUMMARY
        assert tool == "weka_transform_preview"
        if args.get("filters") == [{"filter": "weka.filters.AllFilter", "options": []}]:
            return _UPLOAD_PREVIEW
        if captured is not None:
            captured.append(args)
        return filtered if filtered is not None else _FILTERED

    monkeypatch.setattr(weka_api, "upload_dataset", fake_upload)
    monkeypatch.setattr(weka_mcp, "call_tool", fake_call)


async def _upload(client) -> str:
    sid = await start_project_session(client)
    resp = await client.post(
        "/api/datasets/uploads",
        data={"studySessionId": sid},
        files={"file": ("bank.csv", b"a,b\n1,2", "text/csv")},
    )
    assert resp.status_code == 201, resp.text
    return resp.json()["id"]


@pytest.mark.asyncio
async def test_filter_happy_path(client, monkeypatch) -> None:
    captured: list = []
    _patch_weka(monkeypatch, captured)
    dataset_id = await _upload(client)

    resp = await client.post(
        f"/api/datasets/{dataset_id}/filter",
        json={
            "rules": [
                {"column": "age", "operator": "gte", "value": 30},
                {"column": "job", "operator": "is", "value": "admin."},
            ],
            "mode": "all",
            "limit": 50,
        },
    )
    assert resp.status_code == 200, resp.text

    # The MCP call is exactly the compiled SubsetByExpression preview.
    assert len(captured) == 1
    call = captured[0]
    assert call["filters"] == [
        {
            "filter": "weka.filters.unsupervised.instance.SubsetByExpression",
            "options": ["-E", "(ATT1 >= 30) and (ATT3 is 'admin.')"],
        }
    ]
    assert call["head"] == 50
    assert call["seed"] == 42
    assert call["dataset"].endswith("_dataset_001")

    body = resp.json()
    assert body["matchCount"] == 42
    assert body["totalCount"] == 100
    assert body["sampled"] is True  # 42 matches > 2 returned rows
    # Rows are row-major, aligned to columns, missing → null.
    assert [c["name"] for c in body["columns"]] == ["age", "balance", "job", "note"]
    assert body["rows"] == [[37, 1123.0, "admin.", None], [45, None, "technician", "b"]]
    # Nominal columns carry their value list for the UI dropdown.
    by_name = {c["name"]: c for c in body["columns"]}
    assert by_name["job"]["values"] == ["admin.", "technician"]
    assert by_name["age"].get("values") is None


@pytest.mark.asyncio
async def test_filter_all_matches_returned_is_not_sampled(client, monkeypatch) -> None:
    filtered = dict(_FILTERED, numInstances=2)
    _patch_weka(monkeypatch, filtered=filtered)
    dataset_id = await _upload(client)
    resp = await client.post(
        f"/api/datasets/{dataset_id}/filter",
        json={"rules": [{"column": "age", "operator": "gte", "value": 30}]},
    )
    assert resp.status_code == 200
    assert resp.json()["sampled"] is False


@pytest.mark.asyncio
async def test_filter_unknown_dataset_404(client, monkeypatch) -> None:
    _patch_weka(monkeypatch)
    await start_project_session(client)
    resp = await client.post(
        "/api/datasets/dataset_nope/filter",
        json={"rules": [{"column": "age", "operator": "gte", "value": 30}]},
    )
    assert resp.status_code == 404


@pytest.mark.asyncio
async def test_filter_invalid_rules_422(client, monkeypatch) -> None:
    captured: list = []
    _patch_weka(monkeypatch, captured)
    dataset_id = await _upload(client)

    for rules in (
        [{"column": "nope", "operator": "eq", "value": 1}],
        [{"column": "job", "operator": "is", "value": "adm'in"}],
        [{"column": "job", "operator": "gt", "value": 1}],
    ):
        resp = await client.post(f"/api/datasets/{dataset_id}/filter", json={"rules": rules})
        assert resp.status_code == 422, resp.text
    assert captured == []  # invalid rules never reach WEKA


@pytest.mark.asyncio
async def test_filter_body_validation_422(client, monkeypatch) -> None:
    _patch_weka(monkeypatch)
    dataset_id = await _upload(client)

    ok_rule = {"column": "age", "operator": "gte", "value": 30}
    for body in (
        {"rules": []},  # empty
        {"rules": [ok_rule] * 11},  # too many
        {"rules": [{"column": "age", "operator": "like", "value": 1}]},  # bad operator
        {"rules": [ok_rule], "limit": 500},  # over the preview cap
        {"rules": [ok_rule], "mode": "some"},
    ):
        resp = await client.post(f"/api/datasets/{dataset_id}/filter", json=body)
        assert resp.status_code == 422, resp.text


@pytest.mark.asyncio
async def test_filter_weka_transform_failed_422(client, monkeypatch) -> None:
    _patch_weka(monkeypatch)
    dataset_id = await _upload(client)

    async def boom(tool, args):
        raise weka_mcp.WekaMcpError(
            "filter failed", tool=tool, error_code="TRANSFORM_FAILED"
        )

    monkeypatch.setattr(weka_mcp, "call_tool", boom)
    resp = await client.post(
        f"/api/datasets/{dataset_id}/filter",
        json={"rules": [{"column": "age", "operator": "gte", "value": 30}]},
    )
    assert resp.status_code == 422


@pytest.mark.asyncio
async def test_filter_weka_outage_502(client, monkeypatch) -> None:
    _patch_weka(monkeypatch)
    dataset_id = await _upload(client)

    async def boom(tool, args):
        raise weka_mcp.WekaMcpError("weka-mcp unreachable", tool=tool)

    monkeypatch.setattr(weka_mcp, "call_tool", boom)
    resp = await client.post(
        f"/api/datasets/{dataset_id}/filter",
        json={"rules": [{"column": "age", "operator": "gte", "value": 30}]},
    )
    assert resp.status_code == 502
