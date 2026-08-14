"""Run-stage results pre-fetch shared by the persistent chat assistant.

Third companion to :mod:`weka_facts` and :mod:`experiment_configuration_context`: those
ground answers in the dataset's verified schema and in what the participant decided
during Domain/Setup, while this one grounds answers in what actually *happened* when
they ran the experiment — the run's state, and, once it finishes, the verified results
(master §16 grounding policy applies equally: state only what the records contain,
never invent a value).

Without this the assistant on the Run page had no results at all: the only channel
carrying them was the truncated plain-text scrape of the rendered screen, so questions
about a participant's own model were answered from generic knowledge rather than from
their numbers. Every state is rendered explicitly — not started, still running, failed,
cancelled, finished — because "no run yet" and "the run failed" call for opposite
answers, and silence between them invites the model to assume a result exists.

Straight DB reads only, via :mod:`model_run_service`'s existing accessors — no MCP calls
are involved, so (unlike :mod:`weka_facts`) there is no ``AgentRole`` allowlist to
enforce and no ``tool_calls`` telemetry to log, mirroring how ``model_card_service`` and
``experiment_configuration_context`` read prior-stage rows silently.

Deliberately *not* rendered, though the rows carry them: ``residual_points`` (a sampled
cloud of actual/predicted target values — the closest thing to raw rows anywhere in the
chat context, and the assistant's grounding promise is that it sees none), and the
report's ``feature_ranking``, ``learning_curve``, ``confusion_matrix``, ``diagnostics``
and ``feature_attention`` blobs, which the Run page renders itself and which would cost
more context than the prose answers they enable.
"""

from __future__ import annotations

from sqlalchemy.ext.asyncio import AsyncSession

from app.models.model_run import (
    TERMINAL_STATUSES,
    CandidateResult,
    ModelReport,
    ModelRun,
)
from app.services import model_run_service
from app.services.model_card_service import OVERFIT_GAP_THRESHOLD


async def prefetch_facts(
    session: AsyncSession, *, study_session_id: str, dataset_id: str
) -> dict:
    """Gather the latest run for this session+dataset and its results (any may be absent).

    Keyed on both ids because runs are, unlike the dataset-scoped Domain/Setup rows.

    Reads the latest run in *any* status rather than the latest completed one: a
    participant sitting on a failed or still-training run needs an accurate answer about
    that run, not a description of an older success. This also keeps the block coherent —
    pairing one run's status with a different run's report would let the assistant
    describe results that do not belong to the run on screen.
    """
    run = await model_run_service.latest_run(
        session, study_session_id=study_session_id, dataset_id=dataset_id
    )
    if run is None:
        return {"run": None, "report": None, "candidates": []}
    # Both are empty for a run that has not completed, so no status branching is needed
    # here: fetching is this function's job, and interpreting the state is the renderers'.
    report = await model_run_service.get_report(session, run.id)
    candidates = await model_run_service.get_candidates(session, run.id)
    return {"run": run, "report": report, "candidates": candidates}


def _is_in_progress(run: ModelRun) -> bool:
    """True while the run is neither finished nor stopped.

    ``status`` is a bare string column, not an enum, so this asks the negative question
    against :data:`TERMINAL_STATUSES` rather than listing the in-flight names. A status
    added to the executor later then still renders as an accurate "in progress" sentence
    instead of falling through unhandled.
    """
    return run.status not in TERMINAL_STATUSES


def _run_lines(run: ModelRun | None) -> list[str]:
    if run is None:
        return ["The participant has not started a model run yet."]
    lines = [f"- Run id: {run.id}"]
    if _is_in_progress(run):
        lines.append(f"- Status: {run.status} (still running now)")
        if run.status == "queued":
            lines.append("- This run has not been picked up by a worker yet.")
        else:
            lines.append(f"- Current step: {run.stage or '(not recorded)'}")
    else:
        lines.append(f"- Status: {run.status}")
        if run.status == "failed":
            lines.append(f"- Failed at step: {run.stage or '(not recorded)'}")
            lines.append(f"- Error code: {run.error_code or '(none recorded)'}")
            lines.append(f"- Error message: {run.error_message or '(none recorded)'}")
    lines.append(f"- Started: {run.created_at}")
    return lines


def _report_lines(report: ModelReport | None, run: ModelRun | None) -> list[str]:
    """The verified headline result, or a *state-aware* explanation of its absence.

    Takes ``run`` as well as ``report`` so the absence sentence can name the reason:
    "still training", "failed" and "cancelled" call for visibly different answers, and a
    single flat "no results" would let the assistant guess which it was.
    """
    if report is None:
        if run is None:
            return ["No results exist yet, because no run has been started."]
        if _is_in_progress(run):
            return [
                "No results yet — this run is still in progress. Do not describe any "
                "model's performance until it finishes."
            ]
        if run.status == "failed":
            return [
                "No results were produced, because this run failed. Explain the failure "
                "and point the participant back to Setup; do not describe model "
                "performance."
            ]
        if run.status == "cancelled":
            return [
                "No results were produced, because the participant cancelled this run."
            ]
        return ["No results were produced for this run."]
    lines = [
        f"- Selected model: {report.selected_model_label} (id: {report.selected_model_id})",
        f"- Primary metric: {report.primary_metric_name} = {report.primary_metric_value}",
        f"- Baseline {report.primary_metric_name} (the simple comparison model): "
        f"{report.baseline_metric_value}",
    ]
    if report.limitations:
        lines.append(f"- Known limitations: {'; '.join(report.limitations)}")
    if report.warnings:
        lines.append(f"- Warnings from the run: {'; '.join(report.warnings)}")
    return lines


def _candidate_line(candidate: CandidateResult, metric_name: str) -> str:
    rank = f"{candidate.rank}." if candidate.rank is not None else "(unranked)"
    label = f"{candidate.model_label} ({candidate.model_id})"
    if candidate.failed or candidate.primary_metric_value is None:
        # Never render a score for a failed candidate: primary_metric_value is None
        # precisely in this case, and a coerced 0.0 would read as "scored zero".
        return f"- {rank} {label} — FAILED: {candidate.error or '(no error recorded)'}"
    flags = ""
    if candidate.is_selected:
        flags += " [selected]"
    if candidate.is_baseline:
        flags += " [baseline]"
    return f"- {rank} {label} — {metric_name} {candidate.primary_metric_value}{flags}"


def _leaderboard_lines(
    candidates: list[CandidateResult], report: ModelReport | None
) -> list[str]:
    if not candidates:
        return ["No models have been trained yet."]
    metric_name = report.primary_metric_name if report is not None else "score"
    return [
        "Ranked best-first by the primary metric. Every model the run trained is listed, "
        "including any that failed.",
        *(_candidate_line(c, metric_name) for c in candidates),
    ]


def _selected_candidate(
    candidates: list[CandidateResult], report: ModelReport | None
) -> CandidateResult | None:
    """The winning candidate, by flag then by the report's id.

    ``is_selected`` is a default-False boolean, so a partial write would leave every row
    unset and silently drop the generalisation section; falling back to the report's
    ``selected_model_id`` keeps the section present whenever a winner is known at all.
    """
    found = next((c for c in candidates if c.is_selected), None)
    if found is not None:
        return found
    if report is None:
        return None
    return next((c for c in candidates if c.model_id == report.selected_model_id), None)


def _generalization_lines(
    candidates: list[CandidateResult], report: ModelReport | None
) -> list[str]:
    """Fold-level evidence for the winner: does it generalise, or has it memorised?

    Rendered for the selected candidate only. The leaderboard already carries every
    candidate's headline score, the question this answers ("is *my model* overfitting?")
    is about the winner, and repeating the metric caveat below per candidate would
    multiply the likeliest place for the assistant to go wrong.
    """
    if report is None:
        return [
            "No generalisation evidence exists yet, because no run has been completed."
        ]
    candidate = _selected_candidate(candidates, report)
    stats = candidate.cv_variation if candidate is not None else None
    if not isinstance(stats, dict):
        return [
            "This run used a train/test split rather than cross-validation, so there are "
            "no per-fold scores and no train-vs-held-out gap to report."
        ]

    fold_metric = stats.get("metric") or "score"
    lines: list[str] = []
    # The fold metric is fixed to accuracy or RMSE by the WEKA service regardless of the
    # plan's primary metric, so on an f1 or kappa run these numbers are a DIFFERENT
    # quantity from the headline score. Warn only on a genuine mismatch: an unconditional
    # warning would be false on an accuracy run, and the assistant would repeat it.
    if fold_metric.lower() != (report.primary_metric_name or "").lower():
        lines.append(
            f"These fold scores are measured in {fold_metric}, which is NOT the same "
            f"quantity as the primary metric above ({report.primary_metric_name}). Name "
            "the metric below when you discuss these numbers; never present them as the "
            "headline score."
        )
    else:
        lines.append(
            f"These fold scores are measured in {fold_metric}, the same metric as the "
            "headline score above."
        )
    lines.append(f"- Fold metric: {fold_metric}")

    folds = stats.get("folds")
    mean, std = stats.get("mean"), stats.get("std")
    low, high = stats.get("min"), stats.get("max")
    if isinstance(mean, int | float):
        spread = f"- Cross-validated {fold_metric}"
        if folds:
            spread += f" across {folds} folds"
        spread += f": mean {mean}"
        if isinstance(std, int | float):
            spread += f", sd {std}"
        if isinstance(low, int | float) and isinstance(high, int | float):
            spread += f", range {low}–{high}"
        lines.append(spread)

    train_mean, gap = stats.get("trainMean"), stats.get("gap")
    if isinstance(train_mean, int | float) and isinstance(gap, int | float):
        lines.append(f"- Score on rows it trained on: {train_mean}")
        lines.append(f"- Train-minus-held-out gap: {gap}")
        # State the value and the threshold as facts and let the assistant phrase the
        # verdict. The Model Card already writes participant-facing prose from the same
        # gap (model_card_service._computed_overfitting); a second author of that verdict
        # would drift from it. `>=` matches that function exactly so the two can never
        # disagree on a boundary run for the same model.
        side = "over" if gap >= OVERFIT_GAP_THRESHOLD else "under"
        lines.append(
            f"- Glamli treats a gap of {OVERFIT_GAP_THRESHOLD} or more as memorising "
            f"rather than generalising, so this model is {side} that line."
        )
    else:
        lines.append(
            "- Train-vs-held-out comparison: not recorded for this run (it predates that "
            "measurement), so there is no gap to judge."
        )
    return lines


def facts_prompt(facts: dict) -> str:
    """Render the run's state and verified results as a system turn.

    State first (it decides whether any result should be spoken about at all), then the
    headline, then every model tried, then the generalisation evidence. A missing row
    renders an explicit sentence naming *why* it is missing rather than being silently
    omitted — the convention :mod:`experiment_configuration_context` follows, and the
    opposite of ``results_explainer_service._report_facts``, which omits absent fields
    because it only ever runs on a complete report.
    """
    run = facts.get("run")
    report = facts.get("report")
    candidates = facts.get("candidates") or []
    lines = [
        "Run stage — latest run (ModelRun):",
        *_run_lines(run),
        "",
        "Run stage — verified results (ModelReport):",
        *_report_lines(report, run),
        "",
        "Run stage — all models tried (CandidateResult):",
        *_leaderboard_lines(candidates, report),
        "",
        "Run stage — generalisation check on the selected model (CandidateResult.cv_variation):",
        *_generalization_lines(candidates, report),
    ]
    return "\n".join(lines)
