"""Model Card agent orchestration (mirrors plan 10's Results Explainer).

Per-candidate "model card": a holistic verdict, an optional minority-class
recall stat, and 8 of the 10 classic ML model-card checklist questions
("Stability" and "Fairness/cohorts" are out of scope — no per-fold data and no
cohort infrastructure exist anywhere in the system). Four questions (baseline,
metric fit, generalization, errors) are answered deterministically in Python
from verified, already-persisted facts and handed to the LLM as authoritative
text; the other four (leakage, features, usefulness, documentation) are
narrated by the LLM, still strictly grounded in the same facts block — never
invented. The verdict's status is LLM-chosen except for baseline candidates,
where it is enforced to "baseline_only" regardless of what the LLM picks
(baseline-ness is a hard fact, not an interpretation). Minority-class recall
and the confusion matrix are derived deterministically from the candidate's
own already-persisted evaluation — never LLM-authored. The agent has no tools
(its allowlist is empty, app/agents/roles.py): everything it needs is already
verified and persisted before the card is ever requested.
"""

from __future__ import annotations

from glamli_contracts import (
    FeatureRankEntry,
    MinorityRecallStat,
    ModelCard,
    ModelCardAnswer,
    ModelReport,
    ResidualPoint,
)
from glamli_contracts.agents import VerdictStatus
from pydantic import BaseModel, ValidationError
from sqlalchemy.ext.asyncio import AsyncSession

from app.agents.llm import LLMNotConfigured, llm_model_version, structured_model
from app.agents.prompts import load_prompt, register_prompt_version
from app.agents.roles import AgentRole
from app.agents.telemetry import AgentTelemetry, CorrelationContext, now_ms
from app.agents.tone import tone_for
from app.config import settings
from app.models.domain import DomainSpecification
from app.models.experiment_plan import ExperimentPlan as ExperimentPlanRow
from app.models.model_run import CandidateResult as CandidateResultRow
from app.services import dataset_familiarity_service
from app.services.diagnostics import class_distribution as _class_distribution
from app.services.diagnostics import minority_class_recall as _minority_class_recall
from app.services.experiment_plan_service import (
    DEFAULT_CV_FOLDS,
    DEFAULT_SPLIT_TRAIN_PERCENT,
)


def _as_models[ModelT: BaseModel](
    rows: list[dict] | None, model: type[ModelT]
) -> list[ModelT] | None:
    """Coerce best-effort WEKA passthrough dicts into a closed contract model.

    ``model_copy(update=...)`` does not validate, so these must be real instances or the
    field stays mistyped (and ``model_dump`` warns). A row that fails validation is
    dropped rather than failing the whole card — this is best-effort evidence. Returns
    None for empty/absent input so the modal omits the visual."""
    if not rows:
        return None
    out: list[ModelT] = []
    for row in rows:
        try:
            out.append(model.model_validate(row))
        except ValidationError:
            continue
    return out or None


class ModelCardError(RuntimeError):
    """The Model Card agent produced no valid output (LLM or validation)."""


def _computed_baseline(report: ModelReport, candidate: CandidateResultRow) -> ModelCardAnswer:
    metric = report.primary_metric_name
    value = candidate.primary_metric_value
    baseline_value = report.baseline_metric_value
    if candidate.is_baseline:
        answer = (
            f"This IS the baseline model — every other candidate is compared "
            f"against its {metric} of {baseline_value}."
        )
    elif value is None:
        answer = (
            f"This candidate has no {metric} value to compare against the "
            f"baseline ({metric} = {baseline_value})."
        )
    elif (value > baseline_value) if metric not in ("rmse", "mae") else (value < baseline_value):
        answer = f"Yes — it beat the baseline, {metric} {value} versus {baseline_value}."
    else:
        answer = f"No — it did not beat the baseline, {metric} {value} versus {baseline_value}."
    return ModelCardAnswer(
        answer=answer,
        grounded_in=[f"primary metric: {metric} = {value}", f"baseline {metric} = {baseline_value}"],
        computed=True,
    )


def _computed_metric_fit(plan: ExperimentPlanRow, report: ModelReport) -> ModelCardAnswer:
    metric = report.primary_metric_name
    task_type = plan.task_type or "classification"
    answer = (
        f"{metric} was fixed as the metric before any model was trained, so it "
        "was never picked to flatter a result."
    )
    return ModelCardAnswer(
        answer=answer,
        grounded_in=[f"primary_metric: {metric}", f"task_type: {task_type}"],
        computed=True,
    )


def _computed_generalization(plan: ExperimentPlanRow) -> ModelCardAnswer:
    method = plan.evaluation_method or "cross_validation"
    if method == "cross_validation":
        # Read the fold count off the plan rather than naming one: it is a Setup step-5
        # control, so a hardcoded number misstates any run whose folds were edited.
        folds = plan.cv_folds if plan.cv_folds is not None else DEFAULT_CV_FOLDS
        answer = (
            f"This model was validated with {folds}-fold cross-validation, tested "
            "only on data it never trained on."
        )
        grounded = [f"evaluation_method: {method}", f"cv_folds: {folds}"]
    else:
        train_percent = (
            plan.split_train_percent
            if plan.split_train_percent is not None
            else DEFAULT_SPLIT_TRAIN_PERCENT
        )
        held_out = round(100.0 - train_percent)
        answer = (
            f"This model was validated on a held-out {held_out}% test split it never "
            "trained on."
        )
        grounded = [f"evaluation_method: {method}", f"split_train_percent: {train_percent}"]
    return ModelCardAnswer(
        answer=answer,
        grounded_in=grounded,
        computed=True,
    )


def _raw_matrix(candidate: CandidateResultRow) -> tuple[list[list[int]] | None, list[str] | None]:
    """The candidate's own confusion matrix + class labels, if present.

    Shared by :func:`_computed_errors` and :func:`build_model_card` (which puts
    the same numbers directly on the contract for the frontend's mistakes-
    section table) so both read the same already-persisted evidence once."""
    evaluation = candidate.raw_evaluation or {}
    matrix = evaluation.get("confusionMatrix")
    labels = evaluation.get("classLabels")
    if matrix and labels:
        return matrix, labels
    return None, None


def _computed_errors(candidate: CandidateResultRow, task_type: str) -> ModelCardAnswer:
    if task_type == "regression":
        if candidate.residual_summary:
            answer = f"Residuals (predicted minus actual) summarise as {candidate.residual_summary}."
            grounded = [f"residual summary: {candidate.residual_summary}"]
        elif candidate.is_baseline:
            answer = (
                "As the baseline, its \"errors\" are just the target's natural "
                "spread around one constant prediction."
            )
            grounded = ["candidate is the baseline"]
        else:
            answer = "No residual summary was computed for this candidate."
            grounded = ["residual summary: not available"]
        return ModelCardAnswer(answer=answer, grounded_in=grounded, computed=True)

    matrix, labels = _raw_matrix(candidate)
    if matrix and labels:
        answer = f"Its confusion matrix (order {labels}) is {matrix} — off-diagonal cells are its mistakes."
        grounded = [f"confusion matrix: {matrix}", f"class labels: {labels}"]
        dist = _class_distribution(candidate.raw_evaluation or {})
        if dist:
            grounded.append(f"class distribution: {dist}")
    else:
        answer = "No confusion matrix is available for this candidate."
        grounded = ["confusion matrix: not available"]
    return ModelCardAnswer(answer=answer, grounded_in=grounded, computed=True)


def _computed_cv_variation(candidate: CandidateResultRow) -> ModelCardAnswer | None:
    """Review item 2 — CV variation. States the per-fold spread from ``cv_variation``.

    None when the run wasn't cross-validated (or the block is missing), so the modal
    omits the line rather than showing an empty one."""
    stats = candidate.cv_variation
    if not isinstance(stats, dict) or not stats.get("scores"):
        return None
    metric = stats.get("metric", "score")
    folds = stats.get("folds", len(stats["scores"]))
    lo, hi = stats.get("min"), stats.get("max")
    mean, std = stats.get("mean"), stats.get("std")
    spread = "steady" if (isinstance(std, int | float) and std <= 0.03) else "variable"
    answer = (
        f"Across {folds} folds {metric} ranged {lo}–{hi} (mean {mean}, sd {std}) — "
        f"a {spread} result."
    )
    return ModelCardAnswer(
        answer=answer,
        grounded_in=[f"fold {metric}: mean {mean}, sd {std}, min {lo}, max {hi}"],
        computed=True,
    )


#: Train-vs-CV gap above which a model is called out as memorising rather than
#: generalising. Below it the difference is ordinary fitting slack. Deliberately a round
#: number: this drives one sentence of participant-facing copy, not a decision.
#:
#: Read by three call sites that must agree on where the line sits — this module's
#: Model Card copy, ``run_results_context`` (which states the threshold as a fact to the
#: chat assistant), and the frontend twin ``OVERFIT_GAP_ABS`` in
#: ``apps/web/src/features/run/reviewMetrics.ts``. Change all three or none: a
#: participant reading the Model Card and then asking chat about the same model must not
#: be told two different verdicts on a boundary run.
OVERFIT_GAP_THRESHOLD = 0.05


def _computed_overfitting(candidate: CandidateResultRow) -> ModelCardAnswer | None:
    """Review item 5 — overfitting, from the train-vs-CV gap in ``cv_variation``.

    Each fold's classifier is scored on both the rows it trained on and the held-out
    fold; ``gap`` is how much better it did on what it had already seen (sign-corrected,
    so positive always means "better on seen data" for accuracy and rmse alike). A wide
    gap means the model memorised rather than generalised.

    This replaced a learning curve read at only its two endpoints — the same question,
    but from data the evaluation already produces rather than 40 extra model builds. It
    is available for every candidate now, not just the winner. None when the run wasn't
    cross-validated or the block predates this change."""
    stats = candidate.cv_variation
    if not isinstance(stats, dict):
        return None
    gap = stats.get("gap")
    train_mean = stats.get("trainMean")
    cv_mean = stats.get("mean")
    if (
        not isinstance(gap, int | float)
        or not isinstance(train_mean, int | float)
        or not isinstance(cv_mean, int | float)
    ):
        return None
    metric = stats.get("metric", "score")
    if gap >= OVERFIT_GAP_THRESHOLD:
        answer = (
            f"It scores {metric} {train_mean} on the rows it trained on but {cv_mean} on "
            f"held-out rows (a gap of {round(gap, 4)}) — it has memorised some of the "
            "training data, so expect it to do worse in the real world than on paper."
        )
    else:
        answer = (
            f"It scores {metric} {train_mean} on the rows it trained on and {cv_mean} on "
            f"held-out rows (a gap of {round(gap, 4)}) — a small difference, so it is "
            "learning general patterns rather than memorising."
        )
    return ModelCardAnswer(
        answer=answer,
        grounded_in=[f"train {metric} {train_mean} vs cross-validated {cv_mean} (gap {gap})"],
        computed=True,
    )


def _computed_features(report: ModelReport) -> ModelCardAnswer | None:
    """Review item 5 — what did it learn. Names the top InfoGain-ranked columns from the
    run's ``feature_ranking`` and flags a suspiciously dominant one (possible leakage).

    Model-agnostic (dataset-level), so the same answer applies to every candidate. None
    when no ranking was captured — the caller then leaves the LLM-narrated ``features``
    answer in place (which honestly says none was computed)."""
    ranking = report.feature_ranking
    if not isinstance(ranking, list) or not ranking:
        return None
    ranked = [r for r in ranking if isinstance(r, dict) and r.get("attribute") is not None]
    if not ranked:
        return None
    top = ranked[:3]
    named = ", ".join(f"{r['attribute']} ({r.get('merit')})" for r in top)
    grounded = [
        "feature ranking (InfoGain): "
        + ", ".join(f"{r['attribute']}={r.get('merit')}" for r in top)
    ]
    # Leakage heuristic: one column carrying almost all the information, far above the
    # next, is a classic post-hoc leakage signal worth surfacing (not a hard verdict).
    merits = [m for r in ranked if isinstance(m := r.get("merit"), int | float)]
    dominant = ""
    if len(merits) >= 2 and merits[0] > 0 and merits[1] <= merits[0] * 0.2:
        dominant = (
            f" One column ({ranked[0]['attribute']}) dominates — worth checking it "
            "isn't a giveaway of the answer."
        )
    answer = f"The most informative columns were {named}.{dominant}"
    return ModelCardAnswer(answer=answer, grounded_in=grounded, computed=True)


#: The 6 minimum-review buckets and the ModelCard answer fields under each, in order.
#: Deterministic UI grouping; an answer key is only rendered if that answer exists
#: (cv_variation / overfitting can be None), so a section may show fewer rows.
_REVIEW_SECTIONS: tuple[tuple[str, str, tuple[str, ...]], ...] = (
    ("baseline_vs_simple", "Beats a simple baseline?", ("baseline", "metric_fit")),
    ("unseen_data", "Holds up on unseen data?", ("generalization", "cv_variation")),
    ("mistakes", "What mistakes does it make?", ("errors",)),
    ("by_class", "Where is it weakest?", ("errors",)),
    (
        "learned_and_robustness",
        "What did it learn, and is it robust?",
        ("features", "leakage", "overfitting"),
    ),
    ("usefulness", "Is it good enough to use?", ("usefulness", "documentation")),
)


def _build_review_sections(card: ModelCard):
    """Project the answered card into the 6 minimum-review buckets, dropping answer
    keys whose (optional) answer is absent so the frontend never renders an empty row."""
    from glamli_contracts import ReviewSection

    sections = []
    for key, title, answer_keys in _REVIEW_SECTIONS:
        present = [k for k in answer_keys if getattr(card, k, None) is not None]
        if present:
            sections.append(ReviewSection(key=key, title=title, answer_keys=present))
    return sections


def _computed_verdict_status(candidate: CandidateResultRow) -> VerdictStatus | None:
    """"baseline_only" if this candidate IS the baseline, else None (meaning
    "let the LLM's pick stand"). Enforced post-hoc via model_copy in
    build_model_card, same defence-in-depth pattern as the four ModelCardAnswer
    fields — baseline-ness is a hard fact the LLM must never be allowed to
    override."""
    return "baseline_only" if candidate.is_baseline else None


def _facts_block(
    *,
    candidate: CandidateResultRow,
    report: ModelReport,
    plan: ExperimentPlanRow,
    domain: DomainSpecification | None,
    computed: dict[str, ModelCardAnswer],
    minority_recall: dict | None,
) -> str:
    """Compact, honest facts block — the same 'state only what it contains' rule as
    results_explainer_service._report_facts, extended with the four already-written
    computed answers so the LLM restates rather than reinvents them."""
    lines = [
        "Here is the VERIFIED evidence for ONE candidate model from a completed run. "
        "State only what it contains; never invent numbers, column names, or claims "
        "of feature importance.",
        "",
        f"- Candidate: {candidate.model_label} (id {candidate.model_id}, "
        f"baseline={candidate.is_baseline}, selected={candidate.is_selected})",
        f"- Task type: {plan.task_type}",
        f"- Preprocessing steps applied to all candidates: {plan.preprocessing_steps or []}",
        f"- Preprocessing rationale: {plan.preprocessing_rationale or {}}",
    ]
    if domain is not None and domain.possible_leakage_columns:
        lines.append(
            f"- Columns flagged as POSSIBLE target leakage during setup (user-reviewed, "
            f"not an automated statistical check): {domain.possible_leakage_columns}"
        )
    else:
        lines.append(
            "- No columns were flagged as possible target leakage during setup. Note: "
            "this is based on a user-reviewed list from the setup stage, not an "
            "automated leakage-detection algorithm — no such algorithm exists in this "
            "system."
        )
    if domain is not None and domain.excluded_columns:
        lines.append(f"- Columns excluded from training: {domain.excluded_columns}")
    ranking = report.feature_ranking
    if isinstance(ranking, list) and ranking:
        top = [r for r in ranking if isinstance(r, dict) and r.get("attribute") is not None][:5]
        pretty = ", ".join(f"{r['attribute']}={r.get('merit')}" for r in top)
        lines.append(
            "- Model-agnostic feature ranking (InfoGain over the training columns, "
            f"higher merit = more informative; NOT the trained model's own weights): {pretty}."
        )
    else:
        lines.append(
            "- No automated feature-importance or coefficient ranking was computed for "
            "this run — there is no data to cite for which features mattered most."
        )
    lines.append(
        f"- Every candidate model tried in this run (including failures) is recorded: "
        f"{[c.model_label for c in report.candidate_results]}."
    )
    lines.append(
        "- Model registry and preprocessing catalog are closed, versioned maps, so this "
        "same semantic model id always resolves to the same underlying algorithm on a "
        "later run. Hyperparameters are always the library's defaults — none were tuned."
    )
    if minority_recall:
        lines.append(
            f"- Minority-class recall: of {minority_recall['actual']} actual "
            f"'{minority_recall['class_label']}' cases, this model found "
            f"{minority_recall['found']} and missed {minority_recall['missed']} "
            f"(recall {minority_recall['recall']})."
        )
    lines.append("")
    lines.append(
        "These four answers are ALREADY WRITTEN from verified facts — restate or "
        "lightly rephrase them, never contradict or add a number they do not contain:"
    )
    for key in ("baseline", "metric_fit", "generalization", "errors"):
        lines.append(f"- {key}: {computed[key].answer}")
    if candidate.is_baseline:
        lines.append(
            "- This candidate IS the baseline model. Your verdict status MUST be "
            "consistent with that (the service enforces \"baseline_only\" regardless "
            "of what you write) — narrate the headline/explanation as: this is the "
            "floor other models are compared against, not a model to deploy."
        )
    return "\n".join(lines)


async def build_model_card(
    session: AsyncSession,
    *,
    candidate: CandidateResultRow,
    report: ModelReport,
    plan: ExperimentPlanRow,
    domain: DomainSpecification | None,
    study_session_id: str,
    model_run_id: str,
    stage: str = "run",
) -> ModelCard:
    """Build a ModelCard for ONE candidate.

    Raises :class:`ModelCardError` on LLM/validation failure, and
    ``LLMNotConfigured`` when no model is configured (the caller maps it)."""
    task_type = plan.task_type or "classification"
    minority_recall = (
        _minority_class_recall(candidate.raw_evaluation or {})
        if task_type == "classification"
        else None
    )
    computed = {
        "baseline": _computed_baseline(report, candidate),
        "metric_fit": _computed_metric_fit(plan, report),
        "generalization": _computed_generalization(plan),
        "errors": _computed_errors(candidate, task_type),
    }
    # Review-checklist additions. `features` upgrades from LLM-narrated to computed ONLY
    # when a feature ranking was captured; otherwise the LLM's honest "none computed"
    # answer stands. cv_variation/overfitting are new optional answers (None → the modal
    # omits the line, and _build_review_sections drops the empty key).
    computed_features = _computed_features(report)
    if computed_features is not None:
        computed["features"] = computed_features
    optional_answers = {
        "cv_variation": _computed_cv_variation(candidate),
        "overfitting": _computed_overfitting(candidate),
    }
    forced_status = _computed_verdict_status(candidate)

    ctx = CorrelationContext(
        study_session_id=study_session_id,
        model_run_id=model_run_id,
        agent_role=AgentRole.MODEL_CARD.value,
        stage=stage,
    )
    telemetry = AgentTelemetry(session, ctx)
    await register_prompt_version(session, settings.agent_prompt_version)
    agent_run_id = await telemetry.start_agent_run(prompt_version=settings.agent_prompt_version)

    system = load_prompt("model_card", settings.agent_prompt_version)
    human = _facts_block(
        candidate=candidate, report=report, plan=plan, domain=domain,
        computed=computed, minority_recall=minority_recall,
    )
    tone = await tone_for(session, study_session_id=study_session_id)
    familiarity = await dataset_familiarity_service.familiarity_for(session, dataset_id=plan.dataset_id)
    tone = f"{tone}\n\n{familiarity}"

    started = now_ms()
    try:
        model = structured_model(ModelCard)
        card: ModelCard = await model.ainvoke(
            [("system", system), ("system", tone), ("human", human)]
        )
    except LLMNotConfigured:
        await telemetry.finish_agent_run(
            agent_run_id, status="failed", error_code="LLMNotConfigured"
        )
        raise
    except Exception as exc:
        await telemetry.record_llm_call(
            agent_run_id=agent_run_id,
            model_version=llm_model_version(),
            status="failed",
            structured_output_valid=False,
            latency_ms=int(now_ms() - started),
            error_code=type(exc).__name__,
        )
        await telemetry.finish_agent_run(
            agent_run_id, status="failed", output_valid=False, error_code=type(exc).__name__
        )
        raise ModelCardError(str(exc)) from exc

    # Overwrite every deterministic field with the Python-built value verbatim, so
    # a model that "helpfully" reworded a number (or claimed a status it shouldn't
    # have) can never actually change what's shown — defence in depth on top of
    # the prompt instruction.
    matrix, labels = _raw_matrix(candidate)
    update: dict = dict(computed)
    update.update(optional_answers)
    # Raw evidence for the review visuals (deterministic passthrough): the run-level
    # feature ranking and this candidate's residual point cloud (regression only). The
    # modal fetches only the card, so these must ride on it. Build the typed item models
    # explicitly — model_copy(update=...) does NOT validate, so assigning raw dicts would
    # leave the field mistyped and emit a serialization warning on model_dump. A
    # malformed WEKA row is skipped rather than failing the card (best-effort evidence).
    update["feature_ranking"] = _as_models(report.feature_ranking, FeatureRankEntry)
    update["residual_points"] = _as_models(
        getattr(candidate, "residual_points", None), ResidualPoint
    )
    if forced_status is not None:
        update["verdict"] = card.verdict.model_copy(update={"status": forced_status})
    update["minority_class_recall"] = (
        MinorityRecallStat(**minority_recall) if minority_recall else None
    )
    update["confusion_matrix"] = matrix
    update["class_labels"] = labels
    card = card.model_copy(update=update)
    # The 6-item review grouping is derived from the finished card, so it references
    # only answers that actually exist on it (optional ones may be None).
    card = card.model_copy(update={"review_sections": _build_review_sections(card)})

    await telemetry.record_llm_call(
        agent_run_id=agent_run_id,
        model_version=llm_model_version(),
        status="completed",
        structured_output_valid=True,
        latency_ms=int(now_ms() - started),
    )
    await telemetry.finish_agent_run(agent_run_id, status="completed", output_valid=True)
    return card
