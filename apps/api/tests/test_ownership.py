"""Cross-user ownership: user B must never see user A's resources (404, not 403,
so ids can't be enumerated), and unauthenticated requests get 401 everywhere.
Covers each way an id reaches the API: path param, JSON body, query string, and
multipart form field."""

from __future__ import annotations

import pytest
from helpers import create_project, sign_up

from app.core import ids
from app.models.dataset import Dataset
from app.models.experiment_plan import ExperimentPlan
from app.models.model_run import ModelRun


async def _session_for(client, *, email: str) -> str:
    await sign_up(client, email=email)
    project = await create_project(client)
    opened = await client.post(f"/api/projects/{project['id']}/open")
    return opened.json()["id"]


async def _seed_artifacts(db_session, sid: str) -> tuple[str, str, str]:
    """Insert a dataset, plan, and run under the given session, returning their ids."""
    did = ids.new_dataset_id()
    db_session.add(
        Dataset(
            id=did,
            study_session_id=sid,
            weka_name=f"{sid}_ds",
            original_filename="iris.csv",
            status="ready",
        )
    )
    await db_session.flush()
    pid = f"{ids.new_experiment_plan_id()}_v1"
    db_session.add(
        ExperimentPlan(
            id=pid,
            dataset_id=did,
            study_session_id=sid,
            version=1,
            task_type="classification",
            target_column="species",
            confirmed=True,
        )
    )
    await db_session.flush()
    rid = ids.new_model_run_id()
    db_session.add(
        ModelRun(
            id=rid,
            experiment_plan_id=pid,
            dataset_id=did,
            study_session_id=sid,
            status="queued",
        )
    )
    await db_session.commit()
    return did, pid, rid


@pytest.mark.asyncio
async def test_foreign_ids_404_across_param_styles(client, db_session) -> None:
    sid_a = await _session_for(client, email="a@example.com")
    did_a, pid_a, rid_a = await _seed_artifacts(db_session, sid_a)

    client.cookies.clear()
    await sign_up(client, email="b@example.com")

    # Path param.
    assert (await client.get(f"/api/study-sessions/{sid_a}")).status_code == 404
    assert (await client.get(f"/api/study-sessions/{sid_a}/workflow")).status_code == 404
    assert (await client.post(f"/api/study-sessions/{sid_a}/complete")).status_code == 404
    # JSON body.
    chat = await client.post("/api/chat", json={"message": "hi", "studySessionId": sid_a})
    assert chat.status_code == 404
    # Query string.
    listed = await client.get("/api/chat-messages", params={"studySessionId": sid_a})
    assert listed.status_code == 404
    # Multipart form field.
    upload = await client.post(
        "/api/datasets/uploads",
        data={"studySessionId": sid_a},
        files={"file": ("iris.csv", b"a,b\n1,2", "text/csv")},
    )
    assert upload.status_code == 404

    # Downstream artifacts resolve through the session chain.
    assert (await client.get(f"/api/datasets/{did_a}")).status_code == 404
    assert (
        await client.get("/api/experiment-plans/latest", params={"datasetId": did_a})
    ).status_code == 404
    assert (await client.post(f"/api/experiment-plans/{pid_a}/confirm")).status_code == 404
    assert (await client.get(f"/api/model-runs/{rid_a}")).status_code == 404
    assert (await client.post(f"/api/model-runs/{rid_a}/cancel")).status_code == 404
    assert (await client.get(f"/api/model-runs/{rid_a}/events")).status_code == 404


@pytest.mark.asyncio
async def test_owner_still_sees_own_resources(client, db_session) -> None:
    sid = await _session_for(client, email="a@example.com")
    did, _pid, rid = await _seed_artifacts(db_session, sid)

    assert (await client.get(f"/api/study-sessions/{sid}")).status_code == 200
    assert (await client.get(f"/api/datasets/{did}")).status_code == 200
    assert (await client.get(f"/api/model-runs/{rid}")).status_code == 200


@pytest.mark.asyncio
async def test_unauthenticated_requests_401(client) -> None:
    cases = [
        ("GET", "/api/study-sessions/session_x"),
        ("GET", "/api/study-sessions/session_x/workflow"),
        ("POST", "/api/study-sessions/session_x/complete"),
        ("GET", "/api/projects"),
        ("POST", "/api/chat"),
        ("GET", "/api/chat-messages?studySessionId=session_x"),
        ("GET", "/api/datasets/dataset_x"),
        ("GET", "/api/datasets/dataset_x/histogram?attribute=a"),
        ("GET", "/api/datasets/dataset_x/task-framing-proposal"),
        ("GET", "/api/datasets/dataset_x/domain-specification"),
        ("GET", "/api/datasets/dataset_x/column-descriptions"),
        ("POST", "/api/eda-checklists"),
        ("POST", "/api/explore-questions"),
        ("POST", "/api/problem-specifications"),
        ("POST", "/api/column-descriptions"),
        ("POST", "/api/feature-explanations"),
        ("POST", "/api/confidence-probes"),
        ("POST", "/api/predictions"),
        ("POST", "/api/experiment-plans"),
        ("GET", "/api/experiment-plans/latest?datasetId=dataset_x"),
        ("POST", "/api/model-runs"),
        ("GET", "/api/model-runs/run_x"),
        ("GET", "/api/model-runs/run_x/events"),
        ("POST", "/api/condition-runs/cr_x/start"),
        ("POST", "/api/tasks/task_x/start"),
        ("POST", "/api/events/batch"),
    ]
    for method, url in cases:
        resp = await client.request(method, url, json={} if method == "POST" else None)
        assert resp.status_code == 401, f"{method} {url} -> {resp.status_code}"

    # Health stays public.
    assert (await client.get("/health")).status_code == 200
