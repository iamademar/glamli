"""Results Explainer agent tests (plan 10, master §5.6).

The LLM (``structured_model``) is mocked; the agent's only input is a verified
``ModelReport``. Locks: valid ``UserExplanation`` output, the telemetry trail
(``agent_runs``/``llm_calls`` completed + valid), and that a model/validation failure
is recorded as a failed run rather than swallowed.
"""

from __future__ import annotations

import pytest
from glamli_contracts import CandidateResult, ModelReport, UserExplanation
from sqlalchemy import select

from app.core import ids
from app.models.agent_telemetry import AgentRun, LlmCall
from app.models.participant import Participant
from app.models.study import StudySession
from app.services import results_explainer_service

pytestmark = pytest.mark.asyncio


_REPORT = ModelReport(
    selected_model_id="ensemble",
    selected_model_label="Random forest",
    primary_metric_name="accuracy",
    primary_metric_value=0.88,
    baseline_metric_value=0.60,
    candidate_results=[
        CandidateResult(model_id="baseline", model_label="Baseline", primary_metric_value=0.60, secondary_metrics={}),
        CandidateResult(model_id="ensemble", model_label="Random forest", primary_metric_value=0.88, secondary_metrics={}),
    ],
    confusion_matrix=[[50, 5], [4, 41]],
    class_distribution={"no": 55, "yes": 45},
    residual_summary=None,
    limitations=["small minority class"],
    warnings=[],
)

_EXPLANATION = UserExplanation(
    summary="The random forest beat the baseline on accuracy.",
    what_went_well=["It scored 0.88 accuracy vs the baseline's 0.60."],
    limitations=["The 'yes' class is a minority, so it may miss some cases."],
    appropriate_use="Use it to prioritise, not to make final decisions alone.",
    inappropriate_use="Do not treat its output as a guarantee about new data.",
    suggested_next_action="Review the cases it is least sure about.",
)


class _FakeStructured:
    def __init__(self, result):
        self._result = result

    async def ainvoke(self, _messages):
        return self._result


class _Boom:
    async def ainvoke(self, _messages):
        raise RuntimeError("model exploded")


async def _seed(session) -> str:
    pcode = f"P{ids.new_participant_id()[-6:]}"
    session.add(Participant(id=ids.new_participant_id(), participant_code=pcode))
    await session.flush()
    sid = ids.new_session_id()
    session.add(
        StudySession(
            id=sid, participant_code=pcode, condition="GLAMLI",
            application_version="t", prompt_version="t",
        )
    )
    await session.commit()
    return sid


async def test_valid_explanation_and_telemetry(db_session, monkeypatch):
    monkeypatch.setattr(
        results_explainer_service, "structured_model", lambda schema: _FakeStructured(_EXPLANATION)
    )
    sid = await _seed(db_session)

    result = await results_explainer_service.explain_report(
        db_session, report=_REPORT, study_session_id=sid, model_run_id="modelrun_x",
    )
    assert isinstance(result, UserExplanation)
    assert "baseline" in result.summary.lower()

    run = await db_session.scalar(
        select(AgentRun).where(AgentRun.study_session_id == sid)
    )
    assert run is not None
    assert run.status == "completed"
    assert run.output_valid is True
    assert run.agent_role == "results_explainer"
    call = await db_session.scalar(select(LlmCall).where(LlmCall.agent_run_id == run.id))
    assert call is not None and call.status == "completed"
    assert call.structured_output_valid is True


async def test_explanation_for_a_single_prediction_includes_the_case(db_session, monkeypatch):
    captured = {}

    class _Capture:
        async def ainvoke(self, messages):
            captured["human"] = messages[-1][1]
            return _EXPLANATION

    monkeypatch.setattr(results_explainer_service, "structured_model", lambda schema: _Capture())
    sid = await _seed(db_session)

    await results_explainer_service.explain_report(
        db_session, report=_REPORT, study_session_id=sid, model_run_id="modelrun_x",
        prediction={"predicted_label": "yes", "distribution": {"no": 0.3, "yes": 0.7}, "confidence": 0.7},
    )
    # The single-case block is appended so the agent explains this prediction, not just
    # the overall report.
    assert "Predicted: yes" in captured["human"]
    assert "0.7" in captured["human"]


async def test_model_failure_is_recorded_as_failed_run(db_session, monkeypatch):
    monkeypatch.setattr(results_explainer_service, "structured_model", lambda schema: _Boom())
    sid = await _seed(db_session)

    with pytest.raises(results_explainer_service.ResultsExplainerError):
        await results_explainer_service.explain_report(
            db_session, report=_REPORT, study_session_id=sid, model_run_id="modelrun_x",
        )

    run = await db_session.scalar(select(AgentRun).where(AgentRun.study_session_id == sid))
    assert run is not None
    assert run.status == "failed"
    assert run.output_valid is False
