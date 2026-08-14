"""Single-case prediction orchestration + persistence (plan 10, master §5.6, §8 Stage 5).

Scores one participant-entered case against the *real* selected model of a completed
run — or another candidate from its leaderboard the participant chose instead — then
asks the Results Explainer to explain the verified result. Deterministic up to the
explanation: it resolves the chosen (or selected) candidate's persisted
``weka_model_name`` server-side (the client names a candidate only by its semantic
``model_id``, never a raw WEKA model name), builds a WEKA instance from the submitted
inputs, calls ``weka_predict``, and maps the response to a stored ``predictions`` row.

**The two halves run in separate turns.** ``create_prediction`` does the deterministic
WEKA work and commits the row with ``explanation=None``; ``generate_explanation`` fills
the narrative in afterwards, off the request's critical path. WEKA scores one instance in
microseconds, but the Explainer is a multi-second LLM call — awaiting it inline is what
made the Predict stage feel slow (the participant was waiting on Azure OpenAI, not on the
model). The prediction is complete and durable before the Explainer starts, so deferring
it costs nothing and the explanation is still persisted on the same row.

Preprocessing parity is free here: the executor baked the approved preprocessing into
the model as a ``FilteredClassifier`` (see ``executor.run_experiment``), so the model
applies the same transformation to a raw instance at predict time — the inputs are
passed through untouched. The confidence is the model's own class distribution (the max
probability), replacing the prototype's fabricated value.

Alongside the answer, ``create_prediction`` derives two pieces of *deterministic*
evidence for the Predict page (see ``prediction_signals``): **signals**, locating the
submitted values in the run's ``feature_attention`` bins, and **flip hints**, found by
re-scoring the row with one cell perturbed. The hints cost exactly one extra WEKA call
— every perturbation is batched into a single ``weka_predict`` — and both are strictly
best-effort: a failure costs the two panels, never the prediction.
"""

from __future__ import annotations

from glamli_contracts import CandidateResult as CandidateResultContract
from glamli_contracts import FeatureAttention
from glamli_contracts import ModelReport as ModelReportContract
from pydantic import ValidationError
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core import ids
from app.models.dataset import Dataset
from app.models.model_run import CandidateResult, ModelReport
from app.models.prediction import Prediction
from app.services import (
    model_run_service,
    prediction_signals,
    results_explainer_service,
    weka_mcp,
)


class PredictionError(ValueError):
    """The prediction could not be produced (no selected model, or bad inputs)."""

    def __init__(self, message: str, *, code: str = "PREDICTION_INVALID"):
        super().__init__(message)
        self.code = code


async def _resolve_model(
    session: AsyncSession, run_id: str, model_id: str | None
) -> tuple[str, str]:
    """The persisted ``weka_model_name`` (and its candidate's ``model_id``) to predict
    with: the run's selected candidate by default, or the candidate the client named.

    Resolved server-side from the DB — the client can only name a candidate by its
    semantic ``model_id``, never a raw WEKA model name. Raises :class:`PredictionError`
    if the run has no usable selected model, the named ``model_id`` doesn't belong to
    this run, or that candidate failed to train."""
    if model_id is None:
        row = await session.scalar(
            select(CandidateResult).where(
                CandidateResult.model_run_id == run_id,
                CandidateResult.is_selected.is_(True),
            )
        )
        if row is None or not row.weka_model_name:
            raise PredictionError(
                "the completed run has no selected model to predict with",
                code="NO_MODEL",
            )
        return row.weka_model_name, row.model_id

    row = await session.scalar(
        select(CandidateResult).where(
            CandidateResult.model_run_id == run_id,
            CandidateResult.model_id == model_id,
        )
    )
    if row is None:
        raise PredictionError(
            "no such model for this run", code="NO_MODEL"
        )
    if row.failed or not row.weka_model_name:
        raise PredictionError(
            "that model failed to train and cannot predict", code="NO_MODEL"
        )
    return row.weka_model_name, row.model_id


def _valid_attribute_names(dataset: Dataset) -> set[str]:
    return {a.get("name") for a in (dataset.attributes or []) if a.get("name")}


def _instance_from_inputs(
    dataset: Dataset, inputs: dict, target_column: str | None
) -> dict:
    """Build the WEKA instance (attribute name → value) from submitted inputs.

    Inputs are keyed by plain attribute name (the frontend strips its field-key prefix
    before sending). Unknown keys are rejected so a typo cannot silently become a
    missing value; the target column is dropped (it is what we predict). Missing
    attributes are simply omitted — ``weka_predict`` treats an absent key as a missing
    value, which the model handles."""
    valid = _valid_attribute_names(dataset)
    unknown = sorted({k for k in inputs if k not in valid})
    if unknown:
        raise PredictionError(
            f"these input fields are not in the dataset: {', '.join(unknown)}",
            code="UNKNOWN_FIELD",
        )
    return {k: v for k, v in inputs.items() if k != target_column}


def _map_prediction(entry: dict) -> tuple[str | None, float | None, dict | None, float | None]:
    """Split a weka_predict entry into (predicted_class, predicted_value, distribution,
    confidence).

    Nominal class → argmax label + distribution + max probability (the confidence).
    Numeric class → the numeric value, no distribution, no confidence."""
    predicted = entry.get("predictedClass")
    distribution = entry.get("distribution")
    if isinstance(distribution, dict) and distribution:
        confidence = max(float(v) for v in distribution.values())
        return (str(predicted) if predicted is not None else None, None, distribution, confidence)
    # Numeric class: predictedClass is a stringified number with no distribution.
    predicted_value: float | None = None
    if predicted is not None:
        try:
            predicted_value = float(predicted)
        except (TypeError, ValueError):
            predicted_value = None
    return (str(predicted) if predicted is not None else None, predicted_value, None, None)


def _attention_of(report: ModelReport | None) -> FeatureAttention | None:
    """The run's FeatureAttention, or None when it was never derived / can't be parsed.

    Rows completed before the camel-alias dump hold snake_case keys and newer rows hold
    camelCase; validating through the contract accepts both (``populate_by_name``), the
    same tactic ``model_run_service._attention_wire`` uses."""
    if report is None or not report.feature_attention:
        return None
    try:
        return FeatureAttention.model_validate(report.feature_attention)
    except ValidationError:
        return None


async def _derive_evidence(
    session: AsyncSession,
    *,
    model_run_id: str,
    model_name: str,
    inputs: dict,
    instance: dict,
    predicted_class: str | None,
) -> tuple[list[dict], list[dict]]:
    """(signals, flip_hints) for a scored row — deterministic, and never load-bearing.

    Signals come straight from the run's attention bins (pure arithmetic). Flip hints
    need WEKA, but only *one* extra call: every candidate perturbation is scored in a
    single batched ``weka_predict``, since the tool takes an ``instances`` list and the
    Java side caps only on non-emptiness. Response order matches request order and
    carries no index, so ``build_flip_hints`` pairs them positionally and bails on a
    length mismatch rather than mis-attributing a flip.

    Everything here is best-effort by the same rule that governs the explanation: a
    failure in the extras must never damage a prediction the participant already has.
    Note the batch is all-or-nothing — WEKA aborts the whole request on one bad
    instance — which is why ``flip_candidates`` only ever proposes values drawn from
    bins that exist in the training data."""
    if not predicted_class:
        return [], []

    report = await model_run_service.get_report(session, model_run_id)
    attention = _attention_of(report)
    if attention is None:
        return [], []

    signals = [
        s.model_dump(by_alias=True)
        for s in prediction_signals.derive_signals(attention, inputs, predicted_class)
    ]

    candidates = prediction_signals.flip_candidates(attention, inputs, predicted_class)
    if not candidates:
        return signals, []

    probes = [{**instance, column: value} for column, value in candidates]
    result = await weka_mcp.call_tool(
        "weka_predict", {"model": model_name, "instances": probes}
    )
    scored = result.get("predictions") if isinstance(result, dict) else None
    if not isinstance(scored, list):
        return signals, []

    hints = prediction_signals.build_flip_hints(
        candidates, inputs, scored, predicted_class
    )
    return signals, [h.model_dump(by_alias=True) for h in hints]


def _report_contract(
    report: ModelReport,
    candidates: list[CandidateResult],
    used_model_id: str | None = None,
) -> ModelReportContract:
    """Rebuild the validated ModelReport contract from persisted rows (Explainer input).

    ``used_model_id`` names the candidate that actually produced the prediction being
    explained. The persisted report always describes the run's *selected* model, so when
    the participant predicted with a different candidate the Explainer would otherwise be
    handed facts about a model that did not answer — and would faithfully narrate the
    wrong one's accuracy. Re-point the selected-model facts at the candidate that did.
    The leaderboard, confusion matrix and class distribution stay run-level, which is
    correct: they describe the comparison and the data, not the chosen model."""
    selected_model_id = report.selected_model_id
    selected_model_label = report.selected_model_label
    primary_metric_value = report.primary_metric_value
    if used_model_id is not None and used_model_id != report.selected_model_id:
        used = next((c for c in candidates if c.model_id == used_model_id), None)
        if used is not None and used.primary_metric_value is not None:
            selected_model_id = used.model_id
            selected_model_label = used.model_label
            primary_metric_value = float(used.primary_metric_value)

    return ModelReportContract(
        selected_model_id=selected_model_id,
        selected_model_label=selected_model_label,
        primary_metric_name=report.primary_metric_name,
        primary_metric_value=primary_metric_value,
        baseline_metric_value=report.baseline_metric_value,
        candidate_results=[
            CandidateResultContract(
                model_id=c.model_id,
                model_label=c.model_label,
                primary_metric_value=float(c.primary_metric_value or 0.0),
                secondary_metrics=c.secondary_metrics or {},
            )
            for c in candidates
            if not c.failed and c.primary_metric_value is not None
        ],
        confusion_matrix=report.confusion_matrix,
        class_distribution=report.class_distribution,
        residual_summary=report.residual_summary,
        limitations=report.limitations or [],
        warnings=report.warnings or [],
    )


async def create_prediction(
    session: AsyncSession,
    *,
    dataset: Dataset,
    study_session_id: str,
    model_run_id: str,
    inputs: dict,
    target_column: str | None,
    model_id: str | None = None,
) -> Prediction:
    """Score one case against the run's selected model (or the chosen candidate) and
    persist it. Does NOT explain it — see :func:`generate_explanation`.

    Resolves the model server-side (``model_id`` names a candidate from the run's
    leaderboard; omitted, it defaults to the selected/best one), builds the instance
    (rejecting unknown fields), calls ``weka_predict``, maps the result (distribution →
    confidence), and stores a ``predictions`` row. Raises :class:`PredictionError` for a
    missing/invalid model or bad inputs (the route maps to 422), and lets
    ``weka_mcp.WekaMcpError`` bubble for WEKA failures (the route maps to 502 and can
    surface a recovery message).

    The row comes back with ``explanation=None``: the narrative is generated *after* the
    response, by :func:`generate_explanation`. Everything above is deterministic and
    fast (WEKA scores a single instance in microseconds); the Explainer is a multi-second
    LLM call, and making the participant wait for it is what made Predict feel slow. The
    prediction is fully computed and committed before the Explainer ever runs, so nothing
    is lost by deferring it."""
    model_name, resolved_model_id = await _resolve_model(session, model_run_id, model_id)
    instance = _instance_from_inputs(dataset, inputs, target_column)

    result = await weka_mcp.call_tool(
        "weka_predict", {"model": model_name, "instances": [instance]}
    )
    predictions = result.get("predictions") if isinstance(result, dict) else None
    if not predictions:
        raise PredictionError("the model returned no prediction", code="NO_PREDICTION")
    predicted_class, predicted_value, distribution, confidence = _map_prediction(predictions[0])

    # Signals + flip hints. Deterministic, but strictly an extra: any failure here leaves
    # the prediction itself untouched and simply costs the participant the two evidence
    # panels. Only attempted for a nominal target — a numeric one has no class rates to
    # compare bins against and no label for a perturbation to flip.
    signals: list[dict] = []
    flip_hints: list[dict] = []
    if distribution:
        try:
            signals, flip_hints = await _derive_evidence(
                session,
                model_run_id=model_run_id,
                model_name=model_name,
                inputs=inputs,
                instance=instance,
                predicted_class=predicted_class,
            )
        except Exception:
            signals, flip_hints = [], []

    row = Prediction(
        id=ids.new_prediction_id(),
        study_session_id=study_session_id,
        model_run_id=model_run_id,
        model_id=resolved_model_id,
        dataset_id=dataset.id,
        inputs=inputs,
        predicted_class=predicted_class,
        predicted_value=predicted_value,
        distribution=distribution,
        confidence=confidence,
        explanation=None,
        signals=signals,
        flip_hints=flip_hints,
    )
    session.add(row)
    await session.commit()
    await session.refresh(row)
    return row


async def generate_explanation(
    session: AsyncSession,
    *,
    prediction_id: str,
    task_attempt_id: str | None = None,
    participant_code: str | None = None,
) -> None:
    """Explain an already-persisted prediction and write the narrative onto its row.

    Runs *after* the prediction has been returned to the participant (see
    :func:`create_prediction`), so its cost is never on the critical path. Best-effort by
    the same rule the inline version enforced: a failed explanation must never damage a
    prediction the participant already made, so every failure leaves ``explanation`` as
    ``None`` and returns quietly. The failure is not silent to *us* — the Explainer records
    its own ``agent_runs``/``llm_calls`` telemetry with ``status="failed"``.

    Takes its own ``session`` — the caller runs this outside the request, where the
    request-scoped session is already closed."""
    row = await session.get(Prediction, prediction_id)
    if row is None:  # deleted between the response and this task — nothing to explain
        return

    report = await model_run_service.get_report(session, row.model_run_id)
    if report is None:
        return
    candidates = await model_run_service.get_candidates(session, row.model_run_id)

    try:
        explanation = await results_explainer_service.explain_report(
            session,
            report=_report_contract(report, candidates, row.model_id),
            study_session_id=row.study_session_id,
            model_run_id=row.model_run_id,
            prediction={
                "predicted_label": row.predicted_class
                if row.predicted_class is not None
                else str(row.predicted_value),
                "distribution": row.distribution,
                "confidence": row.confidence,
            },
            task_attempt_id=task_attempt_id,
            participant_code=participant_code,
        )
    except Exception:
        return

    row.explanation = explanation.model_dump()
    await session.commit()


def _explanation_wire(explanation: dict | None) -> dict | None:
    """Project the persisted (snake_case) UserExplanation to the camelCase wire shape.

    The stored ``UserExplanation`` dump is snake_case (the contract has no aliases), but
    the rest of the response is camelCase — so camelise it here to keep the wire uniform
    for the frontend."""
    if not explanation:
        return None
    return {
        "summary": explanation.get("summary"),
        "whatWentWell": explanation.get("what_went_well", []),
        "limitations": explanation.get("limitations", []),
        "appropriateUse": explanation.get("appropriate_use"),
        "inappropriateUse": explanation.get("inappropriate_use"),
        "suggestedNextAction": explanation.get("suggested_next_action"),
    }


def to_response(row: Prediction) -> dict:
    """Project a persisted prediction into the PredictionResponse field shape."""
    return {
        "id": row.id,
        "model_run_id": row.model_run_id,
        "model_id": row.model_id,
        "predicted_class": row.predicted_class,
        "predicted_value": row.predicted_value,
        "distribution": row.distribution,
        "confidence": row.confidence,
        "explanation": _explanation_wire(row.explanation),
        # Stored already in the contracts' camelCase dump shape, so they pass straight
        # through; None on rows written before the feature.
        "signals": row.signals or [],
        "flip_hints": row.flip_hints or [],
    }
