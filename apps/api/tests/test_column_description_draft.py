"""Column description draft cache tests (see app/models/column_description_draft.py).

Cover: 404 before the agent has ever run for a dataset, the GET reflecting the
drafted notes after generate_descriptions/POST /api/column-descriptions runs,
upsert-in-place (NOT a new version, mirrors dataset_familiarity /
task_framing_proposals) across repeated runs, and ownership 404.
"""

from __future__ import annotations

import pytest
from glamli_contracts import ColumnNarrative, ColumnNarratives
from helpers import start_project_session
from sqlalchemy import delete, func, select

from app.core import ids
from app.models.column_description_draft import ColumnDescriptionDraft
from app.models.dataset import Dataset
from app.models.explore_column_narrative_draft import ExploreColumnNarrativeDraft
from app.services import (
    column_descriptions_service,
    explore_column_narratives_service,
    weka_mcp,
)


async def _start(client) -> str:
    return await start_project_session(client)


async def _ready_dataset(db_session, study_session_id: str) -> Dataset:
    ds = Dataset(
        id=ids.new_dataset_id(),
        study_session_id=study_session_id,
        weka_name=f"{study_session_id}_dataset_001",
        original_filename="churn.csv",
        size_bytes=100,
        status="ready",
        num_instances=1000,
        num_attributes=3,
        class_attribute="churned",
        attributes=[
            {"name": "customer_id", "type": "numeric"},
            {"name": "monthly_spend", "type": "numeric"},
            {"name": "churned", "type": "nominal", "values": ["yes", "no"]},
        ],
        summary=None,
        preview=[],
    )
    db_session.add(ds)
    await db_session.commit()
    await db_session.refresh(ds)
    return ds


# Column text is drafted by the shared narratives agent (mirrors
# test_column_descriptions.py); the flat note is grounded-first with a theorized
# backstop (churned below has no grounded fact).
_NARRATIVES = ColumnNarratives(
    narratives=[
        ColumnNarrative(
            column="customer_id",
            grounded="A unique id for each customer.",
            grounded_source="values",
            theorized="Likely an identifier, not a predictor.",
        ),
        ColumnNarrative(
            column="monthly_spend",
            grounded="What the customer pays per month.",
            grounded_source="values",
            theorized="Higher spend may relate to retention.",
        ),
        ColumnNarrative(column="churned", theorized="Whether the customer left."),
    ]
)


class _FakeStructured:
    def __init__(self, result):
        self._result = result

    async def ainvoke(self, _messages):
        return self._result


def _patch(monkeypatch, result=_NARRATIVES) -> None:
    """Drafting delegates to the shared narratives agent, so patch ITS
    structured_model + the WEKA prefetch (same pattern as test_column_descriptions.py)."""
    monkeypatch.setattr(
        explore_column_narratives_service,
        "structured_model",
        lambda schema, *, max_tokens=None: _FakeStructured(result),
    )

    async def fake_call(tool, args):
        if tool == "weka_histogram":
            return {"attribute": "churned", "type": "nominal", "bins": []}
        raise AssertionError(f"unexpected tool {tool}")

    monkeypatch.setattr(weka_mcp, "call_tool", fake_call)


# --- GET: 404 before the agent has ever run -------------------------------------

@pytest.mark.asyncio
async def test_get_404s_when_never_drafted(client, db_session) -> None:
    sid = await _start(client)
    ds = await _ready_dataset(db_session, sid)

    resp = await client.get(f"/api/datasets/{ds.id}/column-descriptions")
    assert resp.status_code == 404


@pytest.mark.asyncio
async def test_get_404_for_unknown_dataset(client) -> None:
    await _start(client)
    resp = await client.get("/api/datasets/dataset_nope/column-descriptions")
    assert resp.status_code == 404


# --- GET reflects the draft after the agent runs --------------------------------

@pytest.mark.asyncio
async def test_get_returns_cached_draft_after_service_run(
    client, db_session, monkeypatch
) -> None:
    _patch(monkeypatch)
    sid = await _start(client)
    ds = await _ready_dataset(db_session, sid)

    await column_descriptions_service.generate_descriptions(
        db_session, dataset=ds, study_session_id=sid
    )

    resp = await client.get(f"/api/datasets/{ds.id}/column-descriptions")
    assert resp.status_code == 200
    body = resp.json()
    assert body["descriptions"]["churned"] == "Whether the customer left."
    assert body["descriptions"]["customer_id"] == "A unique id for each customer."
    # A cache read never carries welcome fields — those only apply to a live LLM call.
    assert body["welcomeCreated"] is False
    assert body["welcomeText"] is None


@pytest.mark.asyncio
async def test_get_returns_cached_draft_after_endpoint_run(
    client, db_session, monkeypatch
) -> None:
    _patch(monkeypatch)
    sid = await _start(client)
    ds = await _ready_dataset(db_session, sid)

    resp = await client.post(
        "/api/column-descriptions",
        json={"datasetId": ds.id, "studySessionId": sid},
    )
    assert resp.status_code == 200

    resp = await client.get(f"/api/datasets/{ds.id}/column-descriptions")
    assert resp.status_code == 200
    assert resp.json()["descriptions"]["churned"] == "Whether the customer left."


# --- upsert-in-place, NOT versioned ---------------------------------------------

@pytest.mark.asyncio
async def test_second_run_upserts_in_place_not_a_new_version(
    client, db_session, monkeypatch
) -> None:
    sid = await _start(client)
    ds = await _ready_dataset(db_session, sid)

    _patch(monkeypatch)
    await column_descriptions_service.generate_descriptions(
        db_session, dataset=ds, study_session_id=sid
    )
    # generate_narratives read-through-caches the structured row per dataset; clear it
    # so the second run re-drafts through the new fake instead of hitting that cache.
    await db_session.execute(
        delete(ExploreColumnNarrativeDraft).where(
            ExploreColumnNarrativeDraft.dataset_id == ds.id
        )
    )
    await db_session.commit()
    _patch(
        monkeypatch,
        result=ColumnNarratives(
            narratives=[
                ColumnNarrative(column="churned", theorized="Updated note for churned."),
            ]
        ),
    )
    await column_descriptions_service.generate_descriptions(
        db_session, dataset=ds, study_session_id=sid
    )

    resp = await client.get(f"/api/datasets/{ds.id}/column-descriptions")
    assert resp.status_code == 200
    body = resp.json()
    assert body["descriptions"] == {"churned": "Updated note for churned."}

    count = await db_session.scalar(
        select(func.count()).select_from(ColumnDescriptionDraft).where(
            ColumnDescriptionDraft.dataset_id == ds.id
        )
    )
    assert count == 1
