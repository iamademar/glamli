"""Tests for the dataset upload slice (plan 05).

The WEKA boundary is mocked: ``weka_api.upload_dataset`` and ``weka_mcp.call_tool``
are patched so these tests assert the orchestration, namespacing, profile mapping,
and HTTP error handling without needing the live WEKA stack. A separate live check
(``scripts``/manual) covers the real end-to-end path.
"""

from __future__ import annotations

import pytest
from helpers import start_project_session

from app.services import dataset_service, weka_api, weka_mcp

# --- fixtures emulating the verified WEKA responses ---------------------------

_META = {
    "name": "x",
    "format": "arff",
    "numInstances": 150,
    "classAttribute": "class",
    "attributes": [
        {"name": "sepallength", "type": "numeric"},
        {"name": "sepalwidth", "type": "numeric"},
        {"name": "flag", "type": "nominal", "values": ["y", "n"]},
        {"name": "class", "type": "nominal", "values": ["a", "b", "c"]},
    ],
}
_SUMMARY = {"attributes": [{"name": "sepallength", "type": "numeric", "numeric": {"min": 4.3}}]}
_PREVIEW = {
    "head": [
        {"sepallength": 5.1, "sepalwidth": 3.5, "flag": "y", "class": "a"},
        {"sepallength": 4.9, "sepalwidth": 3.0, "flag": "n", "class": "b"},
    ]
}


def _patch_weka_ok(monkeypatch) -> None:
    async def fake_upload(*, name, filename, content):
        return {"name": name, "format": "arff", "numInstances": 150, "numAttributes": 4}

    async def fake_call(tool, args):
        return {
            "weka_get_dataset": _META,
            "weka_dataset_summary": _SUMMARY,
            "weka_transform_preview": _PREVIEW,
        }[tool]

    monkeypatch.setattr(weka_api, "upload_dataset", fake_upload)
    monkeypatch.setattr(weka_mcp, "call_tool", fake_call)


async def _start(client) -> str:
    return await start_project_session(client)


# --- namespace generation -----------------------------------------------------

@pytest.mark.asyncio
async def test_weka_name_is_session_scoped_and_increments(client, db_session, monkeypatch) -> None:
    _patch_weka_ok(monkeypatch)
    sid = await _start(client)

    from sqlalchemy import select

    from app.models.dataset import Dataset

    n1 = await dataset_service._next_weka_name(db_session, sid)
    assert n1 == f"{sid}_dataset_001"
    assert "P-DATA" not in n1  # no participant identity in the namespace

    # After a real upload the next name increments.
    await client.post(
        "/api/datasets/uploads",
        data={"studySessionId": sid},
        files={"file": ("iris.arff", b"@relation x\n@data\n", "application/octet-stream")},
    )
    rows = (await db_session.execute(select(Dataset))).scalars().all()
    assert len(rows) == 1
    n2 = await dataset_service._next_weka_name(db_session, sid)
    assert n2 == f"{sid}_dataset_002"


# --- happy path + mapping -----------------------------------------------------

@pytest.mark.asyncio
async def test_upload_returns_real_profile(client, monkeypatch) -> None:
    _patch_weka_ok(monkeypatch)
    sid = await _start(client)
    resp = await client.post(
        "/api/datasets/uploads",
        data={"studySessionId": sid},
        files={"file": ("iris.arff", b"@relation x\n@data\n1", "application/octet-stream")},
    )
    assert resp.status_code == 201, resp.text
    body = resp.json()
    assert body["status"] == "ready"
    assert body["rows"] == 150
    assert body["cols"] == 4  # derived from attribute list, not the missing numAttributes
    assert body["classAttribute"] == "class"
    # type mapping: numeric->numeric, 2-value nominal->boolean, 3-value nominal->categorical
    types = {c["name"]: c["type"] for c in body["columns"]}
    assert types == {
        "sepallength": "numeric",
        "sepalwidth": "numeric",
        "flag": "boolean",
        "class": "categorical",
    }
    # nominal columns carry their value list (filter dropdown); numeric don't
    values = {c["name"]: c.get("values") for c in body["columns"]}
    assert values["flag"] == ["y", "n"]
    assert values["class"] == ["a", "b", "c"]
    assert values["sepallength"] is None
    # WEKA-native type + legal conversions reach the wire (drives the /domain override
    # dropdown). These must serialize as camelCase and NOT be null — the collapsed UI
    # ``type`` alone can't express nominal/string/date conversions.
    weka_types = {c["name"]: c.get("wekaType") for c in body["columns"]}
    assert weka_types == {
        "sepallength": "numeric",
        "sepalwidth": "numeric",
        "flag": "nominal",
        "class": "nominal",
    }
    convertible = {c["name"]: c.get("convertibleTo") for c in body["columns"]}
    assert convertible["sepallength"] == ["nominal", "nominal_binned"]
    assert convertible["flag"] == ["string"]
    # preview is row-major, aligned to column order
    assert body["preview"][0] == [5.1, 3.5, "y", "a"]
    assert "150 rows" in body["blurb"] and "target: class" in body["blurb"]


@pytest.mark.asyncio
async def test_profile_rehydrates_via_get(client, monkeypatch) -> None:
    _patch_weka_ok(monkeypatch)
    sid = await _start(client)
    created = (
        await client.post(
            "/api/datasets/uploads",
            data={"studySessionId": sid},
            files={"file": ("iris.csv", b"a,b\n1,2", "text/csv")},
        )
    ).json()
    got = await client.get(f"/api/datasets/{created['id']}/profile")
    assert got.status_code == 200
    assert got.json()["rows"] == 150
    # bare GET (no /profile) works too
    assert (await client.get(f"/api/datasets/{created['id']}")).status_code == 200


# --- validation + failure cases ----------------------------------------------

@pytest.mark.asyncio
async def test_unsupported_file_type_415(client, monkeypatch) -> None:
    _patch_weka_ok(monkeypatch)
    sid = await _start(client)
    resp = await client.post(
        "/api/datasets/uploads",
        data={"studySessionId": sid},
        files={"file": ("notes.txt", b"hello", "text/plain")},
    )
    assert resp.status_code == 415


@pytest.mark.asyncio
async def test_empty_file_400(client, monkeypatch) -> None:
    _patch_weka_ok(monkeypatch)
    sid = await _start(client)
    resp = await client.post(
        "/api/datasets/uploads",
        data={"studySessionId": sid},
        files={"file": ("iris.csv", b"", "text/csv")},
    )
    assert resp.status_code == 400


@pytest.mark.asyncio
async def test_unknown_session_404(client, monkeypatch) -> None:
    _patch_weka_ok(monkeypatch)
    await _start(client)  # signed in — an unknown session must 404, not 401
    resp = await client.post(
        "/api/datasets/uploads",
        data={"studySessionId": "session_nope"},
        files={"file": ("iris.csv", b"a,b\n1,2", "text/csv")},
    )
    assert resp.status_code == 404


@pytest.mark.asyncio
async def test_weka_unavailable_502_and_status_failed(client, db_session, monkeypatch) -> None:
    """If WEKA registration fails, the upload is 502 and the row is marked failed."""

    async def boom_upload(*, name, filename, content):
        raise weka_api.WekaApiError("weka-api unreachable: connection refused")

    monkeypatch.setattr(weka_api, "upload_dataset", boom_upload)
    sid = await _start(client)
    resp = await client.post(
        "/api/datasets/uploads",
        data={"studySessionId": sid},
        files={"file": ("iris.csv", b"a,b\n1,2", "text/csv")},
    )
    assert resp.status_code == 502

    from sqlalchemy import select

    from app.models.dataset import Dataset

    row = (await db_session.execute(select(Dataset))).scalars().one()
    assert row.status == "failed"
    assert row.error


@pytest.mark.asyncio
async def test_bad_dataset_maps_to_422(client, monkeypatch) -> None:
    """A 4xx from weka-api (e.g. unparseable dataset) is a 422, not a 502."""

    async def bad_upload(*, name, filename, content):
        raise weka_api.WekaApiError("weka-api upload failed (422): INVALID_DATASET", status=422)

    monkeypatch.setattr(weka_api, "upload_dataset", bad_upload)
    sid = await _start(client)
    resp = await client.post(
        "/api/datasets/uploads",
        data={"studySessionId": sid},
        files={"file": ("iris.csv", b"garbage", "text/csv")},
    )
    assert resp.status_code == 422


# --- optional metadata file ---------------------------------------------------

@pytest.mark.asyncio
async def test_metadata_file_is_persisted(client, db_session, monkeypatch) -> None:
    """A .txt/.md metadata file rides in the same upload and lands on the row."""
    _patch_weka_ok(monkeypatch)
    sid = await _start(client)
    resp = await client.post(
        "/api/datasets/uploads",
        data={"studySessionId": sid},
        files={
            "file": ("iris.csv", b"a,b\n1,2", "text/csv"),
            "metadataFile": ("notes.txt", b"churn means customer left within 90 days", "text/plain"),
        },
    )
    assert resp.status_code == 201, resp.text

    from sqlalchemy import select

    from app.models.dataset import Dataset

    row = (await db_session.execute(select(Dataset))).scalars().one()
    assert row.user_metadata == "churn means customer left within 90 days"


@pytest.mark.asyncio
async def test_upload_without_metadata_leaves_column_null(client, db_session, monkeypatch) -> None:
    """Omitting the metadata file keeps behaviour identical — the column stays null."""
    _patch_weka_ok(monkeypatch)
    sid = await _start(client)
    resp = await client.post(
        "/api/datasets/uploads",
        data={"studySessionId": sid},
        files={"file": ("iris.csv", b"a,b\n1,2", "text/csv")},
    )
    assert resp.status_code == 201, resp.text

    from sqlalchemy import select

    from app.models.dataset import Dataset

    row = (await db_session.execute(select(Dataset))).scalars().one()
    assert row.user_metadata is None


@pytest.mark.asyncio
async def test_whitespace_only_metadata_is_treated_as_none(client, db_session, monkeypatch) -> None:
    _patch_weka_ok(monkeypatch)
    sid = await _start(client)
    resp = await client.post(
        "/api/datasets/uploads",
        data={"studySessionId": sid},
        files={
            "file": ("iris.csv", b"a,b\n1,2", "text/csv"),
            "metadataFile": ("notes.md", b"   \n\t  ", "text/markdown"),
        },
    )
    assert resp.status_code == 201, resp.text

    from sqlalchemy import select

    from app.models.dataset import Dataset

    row = (await db_session.execute(select(Dataset))).scalars().one()
    assert row.user_metadata is None


@pytest.mark.asyncio
async def test_names_metadata_file_is_accepted(client, db_session, monkeypatch) -> None:
    """A UCI-style .names notes file is accepted as metadata (not 415)."""
    _patch_weka_ok(monkeypatch)
    sid = await _start(client)
    resp = await client.post(
        "/api/datasets/uploads",
        data={"studySessionId": sid},
        files={
            "file": ("iris.csv", b"a,b\n1,2", "text/csv"),
            "metadataFile": ("iris.names", b"1. Title: Iris\n2. Attribute: sepal length", "text/plain"),
        },
    )
    assert resp.status_code == 201, resp.text

    from sqlalchemy import select

    from app.models.dataset import Dataset

    row = (await db_session.execute(select(Dataset))).scalars().one()
    assert "Iris" in (row.user_metadata or "")


@pytest.mark.asyncio
async def test_unsupported_metadata_file_type_415(client, monkeypatch) -> None:
    """A metadata file with a disallowed extension is rejected before any WEKA work."""
    _patch_weka_ok(monkeypatch)
    sid = await _start(client)
    resp = await client.post(
        "/api/datasets/uploads",
        data={"studySessionId": sid},
        files={
            "file": ("iris.csv", b"a,b\n1,2", "text/csv"),
            "metadataFile": ("dict.pdf", b"%PDF-1.4 binary", "application/pdf"),
        },
    )
    assert resp.status_code == 415


@pytest.mark.asyncio
async def test_mcp_failure_after_upload_is_502(client, db_session, monkeypatch) -> None:
    async def ok_upload(*, name, filename, content):
        return {"name": name, "format": "arff"}

    async def boom_call(tool, args):
        raise weka_mcp.WekaMcpError("tool 'weka_get_dataset' failed", tool=tool)

    monkeypatch.setattr(weka_api, "upload_dataset", ok_upload)
    monkeypatch.setattr(weka_mcp, "call_tool", boom_call)
    sid = await _start(client)
    resp = await client.post(
        "/api/datasets/uploads",
        data={"studySessionId": sid},
        files={"file": ("iris.csv", b"a,b\n1,2", "text/csv")},
    )
    assert resp.status_code == 502
