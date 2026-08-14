"""Dataset histogram endpoint tests (plan 06, Explore subview).

``weka_mcp.call_tool`` is mocked. Cover: valid attribute pass-through, unknown
attribute → 422 (never proxied), unknown dataset → 404, WEKA failure → 502.
"""

from __future__ import annotations

import pytest
from helpers import start_project_session

from app.core import ids
from app.models.dataset import Dataset
from app.services import weka_mcp


async def _start(client) -> str:
    return await start_project_session(client)


async def _ready_dataset(db_session, sid: str) -> Dataset:
    ds = Dataset(
        id=ids.new_dataset_id(),
        study_session_id=sid,
        weka_name=f"{sid}_dataset_001",
        original_filename="iris.arff",
        size_bytes=100,
        status="ready",
        num_instances=150,
        num_attributes=2,
        class_attribute="class",
        attributes=[
            {"name": "sepallength", "type": "numeric"},
            {"name": "class", "type": "nominal", "values": ["a", "b"]},
        ],
        preview=[],
    )
    db_session.add(ds)
    await db_session.commit()
    return ds


@pytest.mark.asyncio
async def test_valid_attribute_passes_through(client, db_session, monkeypatch) -> None:
    payload = {
        "attribute": "sepallength",
        "type": "numeric",
        "missing": 0,
        "bins": [{"lo": 4.3, "hi": 5.0, "count": 50}],
    }

    async def fake_call(tool, args):
        assert tool == "weka_histogram"
        assert args["attribute"] == "sepallength"
        return payload

    monkeypatch.setattr(weka_mcp, "call_tool", fake_call)
    sid = await _start(client)
    ds = await _ready_dataset(db_session, sid)

    resp = await client.get(f"/api/datasets/{ds.id}/histogram?attribute=sepallength")
    assert resp.status_code == 200
    body = resp.json()
    assert body["type"] == "numeric"
    assert body["bins"][0]["count"] == 50


@pytest.mark.asyncio
async def test_unknown_attribute_is_422(client, db_session, monkeypatch) -> None:
    called = False

    async def fake_call(tool, args):
        nonlocal called
        called = True
        return {}

    monkeypatch.setattr(weka_mcp, "call_tool", fake_call)
    sid = await _start(client)
    ds = await _ready_dataset(db_session, sid)

    resp = await client.get(f"/api/datasets/{ds.id}/histogram?attribute=not_a_column")
    assert resp.status_code == 422
    # Never proxied an unknown attribute to WEKA.
    assert called is False


@pytest.mark.asyncio
async def test_range_is_forwarded_and_tail_counts_returned(
    client, db_session, monkeypatch
) -> None:
    """lo/hi reach WEKA, and the excluded-tail counts survive `extra="ignore"`."""
    seen: dict = {}

    async def fake_call(tool, args):
        seen.update(args)
        return {
            "attribute": "sepallength",
            "type": "numeric",
            "missing": 0,
            "bins": [{"lo": 1.0, "hi": 2.0, "count": 40}],
            "rangeLo": 1.0,
            "rangeHi": 5.0,
            "belowCount": 3,
            "aboveCount": 7,
        }

    monkeypatch.setattr(weka_mcp, "call_tool", fake_call)
    sid = await _start(client)
    ds = await _ready_dataset(db_session, sid)

    resp = await client.get(
        f"/api/datasets/{ds.id}/histogram?attribute=sepallength&lo=1&hi=5"
    )
    assert resp.status_code == 200
    assert seen["lo"] == 1.0
    assert seen["hi"] == 5.0
    body = resp.json()
    # The schema declares these explicitly; without that they'd be dropped silently.
    assert body["aboveCount"] == 7
    assert body["belowCount"] == 3
    assert body["rangeHi"] == 5.0


@pytest.mark.asyncio
async def test_range_is_absent_when_not_requested(client, db_session, monkeypatch) -> None:
    """An unranged request must not grow lo/hi args — the full-range path is unchanged."""
    seen: dict = {}

    async def fake_call(tool, args):
        seen.update(args)
        return {"attribute": "sepallength", "type": "numeric", "bins": []}

    monkeypatch.setattr(weka_mcp, "call_tool", fake_call)
    sid = await _start(client)
    ds = await _ready_dataset(db_session, sid)

    resp = await client.get(f"/api/datasets/{ds.id}/histogram?attribute=sepallength")
    assert resp.status_code == 200
    assert "lo" not in seen and "hi" not in seen


@pytest.mark.parametrize(
    "query",
    [
        "&lo=5",  # hi missing
        "&hi=5",  # lo missing
        "&lo=5&hi=5",  # empty range
        "&lo=9&hi=2",  # inverted
    ],
)
@pytest.mark.asyncio
async def test_bad_range_is_422(client, db_session, monkeypatch, query) -> None:
    called = False

    async def fake_call(tool, args):
        nonlocal called
        called = True
        return {}

    monkeypatch.setattr(weka_mcp, "call_tool", fake_call)
    sid = await _start(client)
    ds = await _ready_dataset(db_session, sid)

    resp = await client.get(
        f"/api/datasets/{ds.id}/histogram?attribute=sepallength{query}"
    )
    assert resp.status_code == 422
    # A malformed range must never reach WEKA.
    assert called is False


@pytest.mark.asyncio
async def test_unknown_dataset_is_404(client) -> None:
    await _start(client)
    resp = await client.get("/api/datasets/dataset_nope/histogram?attribute=x")
    assert resp.status_code == 404


@pytest.mark.asyncio
async def test_weka_failure_is_502(client, db_session, monkeypatch) -> None:
    async def boom(tool, args):
        raise weka_mcp.WekaMcpError("weka-mcp unreachable", tool=tool)

    monkeypatch.setattr(weka_mcp, "call_tool", boom)
    sid = await _start(client)
    ds = await _ready_dataset(db_session, sid)

    resp = await client.get(f"/api/datasets/{ds.id}/histogram?attribute=sepallength")
    assert resp.status_code == 502
