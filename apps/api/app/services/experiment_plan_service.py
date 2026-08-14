"""Experiment Planner orchestration + persistence (plan 08, master §5.4, §8 Stage 3, §12).

The Setup-stage agent. It *proposes* a constrained, reviewable experiment plan for a
confirmed problem specification: approved preprocessing, candidate model categories
(semantic ids only), an evaluation method, metrics appropriate to the task type, the
plain-language rationale, and the plan's limitations. The user keeps the final say
(this is a proposal, not a commitment) and confirms it before the Run stage unlocks.

Two halves live here, mirroring how slice 07 splits Task Framing:

* **propose_plan** — the LLM agent. Like Dataset Orientation it grounds the plan in
  *live* WEKA capability reads through the Experiment Planner allowlist
  (``weka_list_algorithms`` / ``weka_list_filters`` / ``weka_filter_metadata``), each
  logged as a ``tool_calls`` row; a rejected/failed tool returns ``None`` and the plan
  proceeds (grounding is best-effort, not fatal). The confirmed task type / target and
  the approved semantic ids for that task type are stated in the human turn so the LLM
  only ever emits ids from the closed registry (master §5.4). The frozen
  ``experiment_planner/v1`` system prompt is untouched.

* **save_plan / confirm_plan / get_latest** — deterministic, NO LLM. Validation is
  strict (master §5.4): a target / excluded column not in the real schema, a
  preprocessing step outside :func:`executor.approved_preprocessing`, a candidate id
  outside :func:`model_registry.approved_ids`, an unsupported evaluation method, or a
  metric that does not match the task type rejects the whole save
  (:class:`InvalidPlan` → the route maps to 422). Each ``save_plan`` inserts a new
  immutable ``experiment_plans`` row; ``confirmed`` starts False and is flipped in place
  by :func:`confirm_plan` — the one column the Run-stage gate reads.
"""

from __future__ import annotations

import logging

from glamli_contracts import ExperimentPlan, ModelPresetOffer, PreprocessingReason
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.agents import metrics, model_registry
from app.agents.llm import LLMNotConfigured, llm_model_version, structured_model
from app.agents.prompts import load_prompt, register_prompt_version
from app.agents.roles import AgentRole
from app.agents.telemetry import AgentTelemetry, CorrelationContext, now_ms
from app.agents.tone import tone_for
from app.config import settings
from app.core import ids
from app.models.dataset import Dataset
from app.models.experiment_plan import ExperimentPlan as ExperimentPlanRow
from app.services import dataset_familiarity_service, executor, weka_facts, weka_mcp

logger = logging.getLogger(__name__)

# The approved metric vocabulary lives in app.agents.metrics — the single WEKA-anchored
# table shared by the validator, the executor, and the planner prompt. This service
# normalises the LLM's free-text metric names to those canonical ids at save time.
_EVALUATION_METHODS = frozenset({"cross_validation", "percentage_split"})

# Defaults for the evaluation parameters (Setup step-5 editor). The Experiment Planner
# LLM never proposes these — they are not part of the glamli_contracts.ExperimentPlan
# structured-output schema — so every newly proposed plan and every legacy row (NULL
# columns) falls back to these same values.
#
# Five folds, not ten: both are standard choices, and on a mid-sized dataset the metric
# they report differs by far less than the gaps between candidates on the leaderboard.
# Ten doubles the model builds — the dominant cost of a run — for an estimate that does
# not change which model wins. A participant who wants the tighter fold-spread estimate
# can raise it in the Setup step-5 editor; the executor honours whatever the row carries.
DEFAULT_CV_FOLDS = 5
DEFAULT_SPLIT_SEED = 42
DEFAULT_SPLIT_TRAIN_PERCENT = 66.0
DEFAULT_SPLIT_PRESERVE_ORDER = False

# The capability reads the planner grounds itself in. Each is allowlisted for
# EXPERIMENT_PLANNER (app/agents/roles.py) and takes no arguments; a rejected/failed
# call returns None and the plan proceeds without that fact.
_GROUNDING_TOOLS = ("weka_list_algorithms", "weka_list_filters", "weka_filter_metadata")


class ExperimentPlanError(RuntimeError):
    """The Experiment Planner agent produced no valid output (LLM or validation)."""


class InvalidPlan(ValueError):
    """A plan cited a bad column, an unapproved model id, or a mismatched metric."""


def _facts(dataset: Dataset) -> dict:
    """The verified-fact context for the planner, from the stored profile only.

    Same field set ``weka_facts.facts_prompt`` consumes; the live capability reads are
    folded in separately by :func:`_human_prompt`."""
    return {
        "weka_name": dataset.weka_name,
        "attributes": dataset.attributes,
        "class_attribute": dataset.class_attribute,
        "num_instances": dataset.num_instances,
        "summary": dataset.summary,
        "original_filename": dataset.original_filename,
        "user_metadata": dataset.user_metadata,
    }


def _human_prompt(
    dataset: Dataset,
    *,
    task_type: str,
    target_column: str,
    approved_ids: list[str],
    capabilities: dict[str, object],
    business_question: str | None,
) -> str:
    """The facts block + live capabilities + the planning task ask.

    States the confirmed task type / target and the approved semantic ids so the LLM
    only chooses model categories from the closed registry (master §5.4)."""
    parts = [
        weka_facts.facts_prompt(_facts(dataset)),
        "",
        f"The confirmed problem is a {task_type} task predicting the column "
        f"'{target_column}'.",
        "",
        "Design one constrained experiment plan for this problem. Choose approved "
        "preprocessing steps and candidate model categories, an evaluation method "
        "(cross_validation or percentage_split), and metrics appropriate to the task "
        "type. Always include the baseline model so the result is interpretable, and "
        "state the plan's limitations before it runs.",
    ]
    # Grounding reads (e.g. weka_list_algorithms) return RAW WEKA classpaths like
    # "weka.classifiers.functions.Logistic" for background/context only. These are
    # placed BEFORE the model-id instructions (not after) so the approved semantic-id
    # constraint is the last, most salient thing the model reads before it has to
    # choose ids — otherwise the raw classpath list (much larger and textually similar
    # to several semantic ids, e.g. Logistic vs. linear_model) can bleed into the
    # answer instead of the semantic id.
    for tool_name in _GROUNDING_TOOLS:
        result = capabilities.get(tool_name)
        if result is not None:
            parts += ["", f"WEKA {tool_name} reports (background only — see the rules "
                      f"below for what you may actually write in your answer): {result}"]
    parts += [
        "",
        "Choose preprocessing steps ONLY by these exact ids (the engine applies only "
        "these; any other id is dropped): "
        + "; ".join(
            f"{sid} ({spec['description']})"
            for sid, spec in executor.PREPROCESSING_STEPS.items()
        )
        + ". Include only steps the data actually needs, or none at all. For EVERY step "
        "you choose, add an entry to preprocessing_rationale mapping the step id to one "
        "plain sentence that names the specific columns or data issue making it "
        "necessary for THIS dataset. Only include ids you actually chose.",
        "",
        "Choose candidate models ONLY by their semantic id from this closed list — do "
        "NOT use a raw WEKA class name (like 'Logistic' or 'J48') anywhere in your "
        "answer, even if you saw one in the grounding reads above; always translate it "
        "to the matching semantic id below: "
        + ", ".join(approved_ids)
        + ".",
        "",
        "Also propose exactly three named preset alternatives in model_presets, each "
        "using ONLY ids from the same approved set above and always including baseline: "
        "'recommended_starter' (must list the same models as candidate_model_ids), "
        "'explainability_first' (models whose decisions are easy for a beginner to "
        "read, e.g. trees, rule learners, simple linear/Bayes models — avoid black-box "
        "models here), and 'accuracy_oriented' (models that typically maximise the "
        "primary metric, even if harder to explain, e.g. ensembles, boosting, SVMs). "
        "Keep each preset to 3-6 models, and use ONLY the semantic ids listed above — "
        "never a raw WEKA class name.",
        "",
        "Choose metrics ONLY by these exact ids (the engine computes only these): "
        + ", ".join(metrics.approved_metrics(task_type))  # type: ignore[arg-type]
        + ". Set primary_metric to one of them; never invent a metric name.",
    ]
    if business_question:
        parts += ["", f"The participant's question: {business_question}"]
    return "\n".join(parts)


async def _ground_capabilities(
    session: AsyncSession,
    telemetry: AgentTelemetry,
    agent_run_id: str,
) -> dict[str, object]:
    """Live-read the planner's allowlisted capability tools (best-effort).

    Each call is allowlist-checked + logged by ``weka_facts.call_tool``; a rejected or
    failed tool yields ``None`` and is simply omitted from the grounding context."""
    capabilities: dict[str, object] = {}
    for tool_name in _GROUNDING_TOOLS:
        capabilities[tool_name] = await weka_facts.call_tool(
            session,
            telemetry,
            agent_run_id,
            tool_name,
            {},
            role=AgentRole.EXPERIMENT_PLANNER,
        )
    return capabilities


async def propose_plan(
    session: AsyncSession,
    *,
    dataset: Dataset,
    study_session_id: str,
    task_type: str,
    target_column: str,
    task_attempt_id: str | None = None,
    participant_code: str | None = None,
    business_question: str | None = None,
    stage: str = "setup",
) -> ExperimentPlan:
    """Run the Experiment Planner agent over ``dataset``; return the proposed plan.

    Grounds the plan in live WEKA capability reads (each a ``tool_calls`` row) and
    records full agent/llm telemetry (no ``chat_messages`` row — this is a structured
    proposal surface). Raises :class:`ExperimentPlanError` on LLM/validation failure
    (the route maps it), ``LLMNotConfigured`` if no model is configured (→502), and
    lets ``weka_mcp.WekaMcpError`` bubble for transport failures (the route maps 502)."""
    ctx = CorrelationContext(
        participant_code=participant_code,
        study_session_id=study_session_id,
        task_attempt_id=task_attempt_id,
        agent_role=AgentRole.EXPERIMENT_PLANNER.value,
        stage=stage,
    )
    telemetry = AgentTelemetry(session, ctx)
    await register_prompt_version(session, settings.agent_prompt_version)
    agent_run_id = await telemetry.start_agent_run(
        prompt_version=settings.agent_prompt_version
    )

    capabilities = await _ground_capabilities(session, telemetry, agent_run_id)

    system = load_prompt("experiment_planner", settings.agent_prompt_version)
    # Constrained ids this dataset cannot run (e.g. SGD on a 3-class target) are kept
    # out of the prompt's closed list entirely, so the LLM cannot recommend a model
    # the Setup editor would grey out.
    ineligible = model_ineligibility(dataset, target_column)
    human = _human_prompt(
        dataset,
        task_type=task_type,
        target_column=target_column,
        approved_ids=[
            m
            for m in model_registry.approved_ids(task_type)  # type: ignore[arg-type]
            if m not in ineligible
        ],
        capabilities=capabilities,
        business_question=business_question,
    )
    tone = await tone_for(session, study_session_id=study_session_id)
    familiarity = await dataset_familiarity_service.familiarity_for(session, dataset_id=dataset.id)
    tone = f"{tone}\n\n{familiarity}"

    started = now_ms()
    try:
        model = structured_model(ExperimentPlan)
        plan: ExperimentPlan = await model.ainvoke(
            [
                ("system", system),
                ("system", tone),
                ("human", human),
            ]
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
        raise ExperimentPlanError(str(exc)) from exc

    await telemetry.record_llm_call(
        agent_run_id=agent_run_id,
        model_version=llm_model_version(),
        status="completed",
        structured_output_valid=True,
        latency_ms=int(now_ms() - started),
    )
    await telemetry.finish_agent_run(agent_run_id, status="completed", output_valid=True)

    # Best-effort recovery for a leaked raw WEKA class name (e.g. "logistic" instead
    # of "linear_model") before the stricter checks below — see normalize_id's
    # docstring for why this is a known failure mode, not a made-up edge case.
    # Ineligible ids (the prompt never offered them, but the LLM may still slip) are
    # dropped rather than hard-failing the proposal: _validate_plan would 422 the
    # whole plan for what is really a recoverable slip. A preset emptied by the drop
    # fails _valid_presets below and is replaced by the static defaults.
    def _eligible(ids: list[str]) -> list[str]:
        normalized = model_registry.normalize_ids(task_type, ids)  # type: ignore[arg-type]
        dropped = [m for m in normalized if m in ineligible]
        if dropped:
            logger.warning(
                "experiment planner proposed dataset-ineligible model ids %s; dropping",
                dropped,
            )
        return [m for m in normalized if m not in ineligible]

    plan = plan.model_copy(
        update={
            "candidate_model_ids": _eligible(plan.candidate_model_ids),
            "model_presets": [
                preset.model_copy(update={"model_ids": _eligible(preset.model_ids)})
                for preset in plan.model_presets
            ],
        }
    )

    if not _valid_presets(plan.model_presets, task_type, plan.candidate_model_ids):
        logger.warning(
            "experiment planner produced invalid model_presets for task_type=%s; "
            "substituting the static default presets",
            task_type,
        )
        plan = plan.model_copy(
            update={"model_presets": _default_presets(task_type, plan.candidate_model_ids)}
        )
    return plan


def _valid_presets(
    presets: list[ModelPresetOffer], task_type: str, candidate_model_ids: list[str]
) -> bool:
    """True iff ``presets`` has exactly the 3 required, distinct preset names, each
    with a non-empty ``model_ids`` drawn only from the approved registry for
    ``task_type``. Does NOT require ``recommended_starter`` to exactly match
    ``candidate_model_ids`` (the LLM may drift slightly) — that's a quality nicety,
    not a correctness requirement; only registry membership is load-bearing here."""
    if len(presets) != len(model_registry.PRESET_NAMES):
        return False
    names = {p.name for p in presets}
    if names != set(model_registry.PRESET_NAMES):
        return False
    approved = set(model_registry.approved_ids(task_type))  # type: ignore[arg-type]
    return all(p.model_ids and set(p.model_ids) <= approved for p in presets)


def _default_presets(task_type: str, candidate_model_ids: list[str]) -> list[ModelPresetOffer]:
    """The static fallback preset set for ``task_type`` (used when the LLM's proposal
    fails :func:`_valid_presets`). The starter preset uses the LLM's own
    ``candidate_model_ids`` (its actual single recommendation) rather than the static
    default, so it stays consistent with what the plan otherwise recommends."""
    defaults = model_registry.DEFAULT_PRESETS[task_type]
    return [
        ModelPresetOffer(
            name=name,  # type: ignore[arg-type]
            model_ids=(
                candidate_model_ids if name == "recommended_starter" else defaults[name]
            ),
            description=model_registry.DEFAULT_PRESET_DESCRIPTIONS[name],
        )
        for name in model_registry.PRESET_NAMES
    ]


def _valid_names(dataset: Dataset) -> set[str]:
    return {a.get("name") for a in (dataset.attributes or [])}


def _attr_type(dataset: Dataset, name: str) -> str | None:
    """The WEKA-detected type of column ``name`` (``numeric``/``nominal``/…), or None."""
    for a in dataset.attributes or []:
        if a.get("name") == name:
            return a.get("type")
    return None


def _target_class_count(dataset: Dataset, target_column: str | None) -> int | None:
    """How many nominal values the target column has, or None when unknown (a numeric
    target, an unknown column, or a schema row without ``values``)."""
    if not target_column:
        return None
    for a in dataset.attributes or []:
        if a.get("name") == target_column:
            values = a.get("values")
            return len(values) if isinstance(values, list) else None
    return None


def _inputs_are_counts(dataset: Dataset, target_column: str | None) -> bool:
    """True iff every non-target column is numeric and, where the stored per-attribute
    summary knows a minimum, non-negative — the shape ``NaiveBayesMultinomial`` accepts.

    Deliberately judged against the RAW schema (exclusions and preprocessing are
    plan-version-dependent and can change after the options are fetched), and fails
    closed: no attributes, or a nominal input, means "not count data". A summary that
    is missing or lacks a ``numeric.min`` for a column does not disqualify it — the
    numeric-type check is the load-bearing one; the minimum is a best-effort extra.
    """
    inputs = [a for a in (dataset.attributes or []) if a.get("name") != target_column]
    if not inputs or any(a.get("type") != "numeric" for a in inputs):
        return False
    minima: dict[str | None, float] = {}
    for stat in dataset.summary or []:
        if not isinstance(stat, dict):
            continue
        numeric = stat.get("numeric")
        if isinstance(numeric, dict) and isinstance(numeric.get("min"), int | float):
            minima[stat.get("name")] = numeric["min"]
    return all(minima.get(a.get("name"), 0) >= 0 for a in inputs)


def model_ineligibility(dataset: Dataset, target_column: str | None) -> dict[str, str]:
    """Semantic id → participant-facing reason, for the few registry ids whose
    dataset-conditional constraint (``model_registry.MODEL_CONSTRAINTS``) this dataset
    fails. Empty for unconstrained ids and for datasets that satisfy every constraint.
    Drives the greyed-out Setup options, the planner prompt's id list, and the
    :func:`_validate_plan` rejection — one computation, three consumers."""
    target_classes = _target_class_count(dataset, target_column)
    counts = _inputs_are_counts(dataset, target_column)
    out: dict[str, str] = {}
    for model_id in model_registry.MODEL_CONSTRAINTS:
        reason = model_registry.ineligibility_reason(
            model_id, target_class_count=target_classes, inputs_are_counts=counts
        )
        if reason is not None:
            out[model_id] = reason
    return out


def _validate_plan(dataset: Dataset, plan: ExperimentPlan) -> None:
    """Raise :class:`InvalidPlan` for anything the executor could not honour.

    Checks (master §5.4): the target and every excluded column exist in the real
    schema; the task type matches the target column's WEKA type (a regression predicts a
    numeric column, a classification a nominal one); every preprocessing step and every
    candidate id is in the approved registry for the task type; the evaluation method is
    supported; the primary metric matches the task type."""
    valid = _valid_names(dataset)

    if plan.target_column not in valid:
        raise InvalidPlan(
            f"target column {plan.target_column!r} is not in the dataset schema"
        )

    # The task type must match the target's real type, or WEKA trains/evaluates down the
    # wrong branch and the run dies at execution time with an opaque NO_MODEL. Reject it
    # here with a clear, actionable message instead.
    target_type = _attr_type(dataset, plan.target_column)
    if plan.task_type == "regression" and target_type != "numeric":
        raise InvalidPlan(
            f"a regression task predicts a number, but the target column "
            f"{plan.target_column!r} is {target_type or 'not numeric'}. Choose a numeric "
            "target column, or switch the task type to classification."
        )
    if plan.task_type == "classification" and target_type != "nominal":
        raise InvalidPlan(
            f"a classification task predicts a category, but the target column "
            f"{plan.target_column!r} is {target_type or 'not categorical'}. Choose a "
            "categorical target column, or switch the task type to regression."
        )
    unknown_excluded = sorted({c for c in plan.excluded_columns if c not in valid})
    if unknown_excluded:
        raise InvalidPlan(
            f"these excluded columns are not in the dataset: {', '.join(unknown_excluded)}"
        )

    # Preprocessing steps are otherwise silently dropped by the executor
    # (_preprocessing_filters keeps only ids in PREPROCESSING_STEPS). Reject an off-list
    # id at save time instead, for symmetry with the model/metric checks, so a persisted
    # plan never lists a step the engine won't run.
    approved_preprocessing = set(executor.approved_preprocessing())
    unapproved_steps = sorted(
        {s for s in plan.preprocessing_steps if s not in approved_preprocessing}
    )
    if unapproved_steps:
        raise InvalidPlan(
            f"these preprocessing steps are not approved: {', '.join(unapproved_steps)}; "
            f"allowed: {', '.join(sorted(approved_preprocessing))}"
        )

    approved = set(model_registry.approved_ids(plan.task_type))
    if not plan.candidate_model_ids:
        raise InvalidPlan("the plan lists no candidate models")
    unapproved = sorted({m for m in plan.candidate_model_ids if m not in approved})
    if unapproved:
        raise InvalidPlan(
            f"these candidate models are not approved for {plan.task_type}: "
            f"{', '.join(unapproved)}; allowed: {', '.join(sorted(approved))}"
        )

    # Approved but dataset-ineligible (MODEL_CONSTRAINTS): reject with the same
    # participant-facing reason the Setup editor shows on the greyed-out option, so a
    # plan never queues a candidate guaranteed to fail at train time.
    ineligible = model_ineligibility(dataset, plan.target_column)
    blocked = sorted({m for m in plan.candidate_model_ids if m in ineligible})
    if blocked:
        detail = "; ".join(f"{m} — {ineligible[m]}" for m in blocked)
        raise InvalidPlan(f"these candidate models cannot run on this dataset: {detail}")

    if plan.evaluation_method not in _EVALUATION_METHODS:
        raise InvalidPlan(
            f"evaluation method {plan.evaluation_method!r} is not supported"
        )

    # Metrics are normalised to canonical ids before this runs (see
    # _normalize_plan_metrics in save_plan), so a plain membership check both catches
    # any remaining mismatch and guards direct save_plan callers.
    allowed_metrics = set(metrics.approved_metrics(plan.task_type))
    if plan.primary_metric not in allowed_metrics:
        raise InvalidPlan(
            f"primary metric {plan.primary_metric!r} does not match a {plan.task_type} "
            f"task; allowed: {', '.join(sorted(allowed_metrics))}"
        )
    bad_secondary = sorted({m for m in plan.secondary_metrics if m not in allowed_metrics})
    if bad_secondary:
        raise InvalidPlan(
            f"these secondary metrics do not match a {plan.task_type} task: "
            f"{', '.join(bad_secondary)}; allowed: {', '.join(sorted(allowed_metrics))}"
        )


def _validate_evaluation_params(
    *, cv_folds: int, split_train_percent: float
) -> None:
    """Raise :class:`InvalidPlan` for evaluation parameters the executor could not
    honour. These are not part of the LLM contract (:class:`ExperimentPlan` never
    carries them), so they are validated separately from :func:`_validate_plan`,
    only on the user-edit path (:func:`revise_evaluation`)."""
    if cv_folds < 2:
        raise InvalidPlan(f"cv_folds must be >= 2; got: {cv_folds}")
    if not (0 < split_train_percent < 100):
        raise InvalidPlan(
            f"split_train_percent must be in (0, 100); got: {split_train_percent}"
        )


async def get_latest(
    session: AsyncSession, dataset_id: str
) -> ExperimentPlanRow | None:
    """The highest-version experiment plan for ``dataset_id`` (or None if never saved).

    Version-only ordering: used by ``save_plan`` to compute the next version number.
    For "which plan should we run / does Run unlock?" use :func:`get_latest_confirmed`
    — a newer *unconfirmed* proposal must not shadow the plan the user confirmed."""
    return await session.scalar(
        select(ExperimentPlanRow)
        .where(ExperimentPlanRow.dataset_id == dataset_id)
        .order_by(ExperimentPlanRow.version.desc())
        .limit(1)
    )


async def get_latest_confirmed(
    session: AsyncSession, dataset_id: str
) -> ExperimentPlanRow | None:
    """The highest-version *confirmed* plan for ``dataset_id`` (or None if none yet).

    This is the authoritative "runnable plan" for a dataset: proposing a new plan
    inserts a fresh *unconfirmed* version, so the confirmed one may not be the max
    version. The Run resolution and the Run-stage workflow gate read this."""
    return await session.scalar(
        select(ExperimentPlanRow)
        .where(
            ExperimentPlanRow.dataset_id == dataset_id,
            ExperimentPlanRow.confirmed.is_(True),
        )
        .order_by(ExperimentPlanRow.version.desc())
        .limit(1)
    )


def _normalize_plan_metrics(plan: ExperimentPlan) -> ExperimentPlan:
    """Fold the plan's free-text metric names to canonical WEKA-backed ids.

    The LLM writes friendly names (``"F1-score"``, ``"R²"``); we map them to the
    approved ids the executor reads (:mod:`app.agents.metrics`). An unmappable
    *primary* metric is fatal (:class:`InvalidPlan`); unmappable *secondary* metrics
    are dropped (they're supplementary), and duplicates collapsed. Returns a copy with
    canonical metrics so only vetted ids are persisted."""
    primary = metrics.normalize_metric(plan.primary_metric, plan.task_type)
    if primary is None:
        raise InvalidPlan(
            f"primary metric {plan.primary_metric!r} is not a supported {plan.task_type} "
            f"metric; allowed: {', '.join(metrics.approved_metrics(plan.task_type))}"
        )
    secondary: list[str] = []
    for name in plan.secondary_metrics:
        canonical = metrics.normalize_metric(name, plan.task_type)
        if canonical is not None and canonical != primary and canonical not in secondary:
            secondary.append(canonical)
    return plan.model_copy(update={"primary_metric": primary, "secondary_metrics": secondary})


def _clean_rationale(
    rationale: list[PreprocessingReason] | None, steps: list[str]
) -> dict[str, str]:
    """Collapse the LLM's ``[{step, reason}, ...]`` list into a ``{step: reason}`` dict.

    The persistence + storage choke point for ``preprocessing_rationale``. The contract
    carries a *list* (an open-ended dict is not representable in the LLM's strict
    structured-output schema — see :class:`PreprocessingReason`); we store a dict for
    convenient per-step lookup. The LLM may emit a reason for a step it didn't ultimately
    choose, an empty reason, or a duplicate step. We drop those rather than reject the
    save — an extra reason is harmless noise, not an invalid plan — so a persisted plan
    never carries a "why" for a step that isn't in ``preprocessing_steps``. On a
    duplicate step id, the first non-empty reason wins.
    """
    if not rationale:
        return {}
    allowed = set(steps)
    out: dict[str, str] = {}
    for item in rationale:
        step = getattr(item, "step", None)
        reason = getattr(item, "reason", None)
        if step in allowed and step not in out and isinstance(reason, str) and reason.strip():
            out[step] = reason.strip()
    return out


def _clean_presets(presets: list[ModelPresetOffer] | None) -> dict[str, list[str]]:
    """Collapse the LLM's ``[{name, model_ids, description}, ...]`` list into a
    ``{name: model_ids}`` dict, mirroring :func:`_clean_rationale`'s list→dict
    collapse. Drops entries whose name isn't one of the 3 fixed preset slots or
    whose ``model_ids`` is empty; on a duplicate name, the first wins."""
    if not presets:
        return {}
    out: dict[str, list[str]] = {}
    for p in presets:
        if p.name in model_registry.PRESET_NAMES and p.name not in out and p.model_ids:
            out[p.name] = list(p.model_ids)
    return out


def _clean_preset_descriptions(presets: list[ModelPresetOffer] | None) -> dict[str, str]:
    """The ``{name: description}`` counterpart to :func:`_clean_presets`."""
    if not presets:
        return {}
    out: dict[str, str] = {}
    for p in presets:
        if (
            p.name in model_registry.PRESET_NAMES
            and p.name not in out
            and isinstance(p.description, str)
            and p.description.strip()
        ):
            out[p.name] = p.description.strip()
    return out


async def save_plan(
    session: AsyncSession,
    *,
    dataset: Dataset,
    study_session_id: str,
    plan: ExperimentPlan,
    recommended_steps: list[str] | None = None,
    recommended_rationale: dict[str, str] | None = None,
    recommended_models: list[str] | None = None,
    recommended_presets: dict[str, list[str]] | None = None,
    recommended_preset_descriptions: dict[str, str] | None = None,
    cv_folds: int = DEFAULT_CV_FOLDS,
    split_seed: int = DEFAULT_SPLIT_SEED,
    split_train_percent: float = DEFAULT_SPLIT_TRAIN_PERCENT,
    split_preserve_order: bool = DEFAULT_SPLIT_PRESERVE_ORDER,
    recommended_evaluation_method: str | None = None,
    recommended_primary_metric: str | None = None,
) -> ExperimentPlanRow:
    """Persist a new (unconfirmed) version of ``plan`` for ``dataset``.

    Normalises the plan's metric names to canonical WEKA-backed ids, validates the
    plan against the real schema and registry (raises :class:`InvalidPlan`), then
    inserts an immutable row at ``version = latest + 1`` with ``confirmed = False``.

    ``recommended_steps`` / ``recommended_rationale`` / ``recommended_models`` /
    ``recommended_presets`` / ``recommended_preset_descriptions`` are the frozen
    snapshot of the Experiment Planner's ORIGINAL recommendation that the Setup
    pills pin to. On the propose path they are ``None`` → this row *is* the original, so
    we freeze the plan's own steps/rationale/models/presets. On a revise path the caller
    passes the source row's frozen values, so the snapshot is carried forward unchanged
    across the edit. The sentinel is ``None`` (not falsy): an empty original
    recommendation (``[]``/``{}``) must carry forward as such, not silently fall back to
    the current selection.

    ``cv_folds`` / ``split_seed`` / ``split_train_percent`` / ``split_preserve_order``
    are the Setup step-5 evaluation-editor's parameters. Unlike the fields above they
    are NOT part of the LLM contract (:class:`ExperimentPlan` never carries them, so
    there is no plan-derived value to default to) — every caller passes them explicitly
    or accepts the module defaults, which match the executor's pre-editor hardcoded
    values. ``recommended_evaluation_method`` follows the same frozen-snapshot sentinel
    convention as the other ``recommended_*`` kwargs: ``None`` on the propose path
    freezes ``plan.evaluation_method`` as the original; a revise path carries the
    source row's frozen value forward. ``recommended_primary_metric`` follows the same
    sentinel convention for the Setup step-4 metric editor's "Recommended" pill: ``None``
    freezes the plan's (normalised) ``primary_metric``; a revise path carries the source
    row's frozen value forward.
    """
    plan = _normalize_plan_metrics(plan)
    _validate_plan(dataset, plan)

    latest = await get_latest(session, dataset.id)
    version = (latest.version + 1) if latest else 1

    # getattr guard: a plan built via model_construct (raw LLM object) may not have set
    # this attribute, since it's a required field with no default.
    cleaned_rationale = _clean_rationale(
        getattr(plan, "preprocessing_rationale", None), plan.preprocessing_steps
    )
    cleaned_presets = _clean_presets(getattr(plan, "model_presets", None))
    cleaned_preset_descriptions = _clean_preset_descriptions(
        getattr(plan, "model_presets", None)
    )
    frozen_steps = (
        recommended_steps if recommended_steps is not None else plan.preprocessing_steps
    )
    frozen_rationale = (
        recommended_rationale if recommended_rationale is not None else cleaned_rationale
    )
    frozen_models = (
        recommended_models if recommended_models is not None else plan.candidate_model_ids
    )
    frozen_presets = (
        recommended_presets if recommended_presets is not None else cleaned_presets
    )
    frozen_preset_descriptions = (
        recommended_preset_descriptions
        if recommended_preset_descriptions is not None
        else cleaned_preset_descriptions
    )
    frozen_evaluation_method = (
        recommended_evaluation_method
        if recommended_evaluation_method is not None
        else plan.evaluation_method
    )
    # plan.primary_metric is already the canonical id here (_normalize_plan_metrics ran
    # above), so the frozen snapshot pins to a vetted id.
    frozen_primary_metric = (
        recommended_primary_metric
        if recommended_primary_metric is not None
        else plan.primary_metric
    )

    row = ExperimentPlanRow(
        id=f"{ids.new_experiment_plan_id()}_v{version}",
        dataset_id=dataset.id,
        study_session_id=study_session_id,
        version=version,
        task_type=plan.task_type,
        target_column=plan.target_column,
        evaluation_method=plan.evaluation_method,
        cv_folds=cv_folds,
        split_seed=split_seed,
        split_train_percent=split_train_percent,
        split_preserve_order=split_preserve_order,
        recommended_evaluation_method=frozen_evaluation_method,
        primary_metric=plan.primary_metric,
        recommended_primary_metric=frozen_primary_metric,
        rationale=plan.rationale,
        requires_user_confirmation=plan.requires_user_confirmation,
        confirmed=False,
        excluded_columns=plan.excluded_columns,
        preprocessing_steps=plan.preprocessing_steps,
        preprocessing_rationale=cleaned_rationale,
        recommended_preprocessing_steps=frozen_steps,
        recommended_preprocessing_rationale=frozen_rationale,
        candidate_model_ids=plan.candidate_model_ids,
        recommended_model_ids=frozen_models,
        preset_model_ids=frozen_presets,
        preset_descriptions=frozen_preset_descriptions,
        secondary_metrics=plan.secondary_metrics,
        limitations=plan.limitations,
    )
    # created_at is left to the DB server_default (now()).
    session.add(row)
    await session.commit()
    await session.refresh(row)
    return row


def plan_contract_from_row(row: ExperimentPlanRow) -> ExperimentPlan:
    """Rebuild the validated ``ExperimentPlan`` contract from a persisted plan row.

    The single source of truth for row → contract, shared by the worker (before it runs)
    and ``confirm_plan`` (re-validation). An empty ``target_column`` maps to ``""`` — the
    executor treats that as "no explicit class index" (legacy last-attribute default)."""
    return ExperimentPlan(
        task_type=row.task_type,  # type: ignore[arg-type]
        target_column=row.target_column or "",
        excluded_columns=row.excluded_columns or [],
        preprocessing_steps=row.preprocessing_steps or [],
        # Stored as a {step: reason} dict; the contract carries the list form.
        preprocessing_rationale=[
            PreprocessingReason(step=step, reason=reason)
            for step, reason in (row.preprocessing_rationale or {}).items()
        ],
        candidate_model_ids=row.candidate_model_ids or [],
        # Stored as {name: model_ids} / {name: description} dicts; the contract carries
        # the list form. Not read by the executor/worker — this only exists so the
        # contract round-trips for revise_* callers that rebuild-then-resave.
        model_presets=[
            ModelPresetOffer(
                name=name,  # type: ignore[arg-type]
                model_ids=(row.preset_model_ids or {}).get(name, []),
                description=(row.preset_descriptions or {}).get(name, ""),
            )
            for name in (row.preset_model_ids or {})
        ],
        evaluation_method=row.evaluation_method,  # type: ignore[arg-type]
        primary_metric=row.primary_metric or "",
        secondary_metrics=row.secondary_metrics or [],
        rationale=row.rationale or "",
        limitations=row.limitations or [],
        requires_user_confirmation=bool(row.requires_user_confirmation),
    )


async def confirm_plan(
    session: AsyncSession, *, plan_id: str
) -> ExperimentPlanRow | None:
    """Flip ``confirmed`` on the plan with ``plan_id`` (the Run-stage gate reads it).

    Re-validates the plan against the current dataset schema first, so a plan saved
    before a validation rule existed (e.g. a task-type/target-type mismatch) cannot be
    confirmed and then fail opaquely at run time — it raises :class:`InvalidPlan`
    (the route maps to 422). Returns the updated row, or None if no such plan exists
    (the route maps to 404)."""
    row = await session.get(ExperimentPlanRow, plan_id)
    if row is None:
        return None
    dataset = await session.get(Dataset, row.dataset_id)
    if dataset is not None:
        _validate_plan(dataset, plan_contract_from_row(row))
    row.confirmed = True
    await session.commit()
    await session.refresh(row)
    return row


def _weka_filter_classnames(filters_result: dict | None) -> set[str] | None:
    """Flatten a ``weka_list_filters`` payload to the set of filter classnames.

    The tool returns ``{"filters": {"<family>": [{"classname", ...}, ...]}}``; we only
    need the classnames to gate step availability. Returns ``None`` when the payload is
    missing or malformed so the caller can fall back to "assume available"."""
    if not isinstance(filters_result, dict):
        return None
    families = filters_result.get("filters")
    if not isinstance(families, dict):
        return None
    classnames: set[str] = set()
    for entries in families.values():
        for entry in entries or []:
            name = entry.get("classname") if isinstance(entry, dict) else None
            if name:
                classnames.add(name)
    return classnames


async def preprocessing_options() -> list[dict]:
    """The runnable preprocessing steps for the Setup edit modal, gated on live WEKA.

    Reads ``weka_list_filters`` directly (not via the best-effort
    :func:`weka_facts.call_tool`) so the live capability is reflected in each step's
    ``available`` flag. If the WEKA read fails, we degrade gracefully: the runnable set
    is still returned with every step marked available, so a transient weka-mcp hiccup
    never blocks editing (the executor's own drop-and-warn remains the final safety net).
    """
    classnames: set[str] | None
    try:
        result = await weka_mcp.call_tool("weka_list_filters", {})
        classnames = _weka_filter_classnames(result)
    except weka_mcp.WekaMcpError as exc:
        logger.warning("weka_list_filters failed; returning ungated options: %s", exc)
        classnames = None
    return executor.preprocessing_catalog(classnames)


async def revise_preprocessing(
    session: AsyncSession, *, plan_id: str, preprocessing_steps: list[str]
) -> ExperimentPlanRow | None:
    """Persist a new plan version with edited ``preprocessing_steps`` (user edit surface).

    Rebuilds the contract from the source plan, swaps in the new steps, and reuses
    :func:`save_plan` — so the edit is validated (off-list ids raise :class:`InvalidPlan`
    → 422) and written as a fresh immutable version with ``confirmed=False``. An
    already-confirmed plan is therefore *superseded* by an unconfirmed one, so the user
    must re-confirm before Run unlocks (the experiment changed). Returns the new row, or
    None if no plan with ``plan_id`` exists (the route maps to 404)."""
    row = await session.get(ExperimentPlanRow, plan_id)
    if row is None:
        return None
    dataset = await session.get(Dataset, row.dataset_id)
    if dataset is None:
        raise InvalidPlan("the dataset for this plan no longer exists")
    # Carry over only the reasons for steps the user kept: a removed step's reason would
    # be stale, and a newly-added step has no dataset-specific reason (it falls back to
    # the static "why" in the UI). save_plan's _clean_rationale enforces this too, but
    # re-filtering here makes the intent explicit.
    old = plan_contract_from_row(row)
    kept = [r for r in old.preprocessing_rationale if r.step in preprocessing_steps]
    plan = old.model_copy(
        update={
            "preprocessing_steps": preprocessing_steps,
            "preprocessing_rationale": kept,
        }
    )
    # Carry the ORIGINAL recommendation forward unchanged (the pill/"why" pin to it, not
    # to this edit). Fall back to the source row's own current values only for a legacy
    # row saved before the recommended_* columns existed (the migration backfills those).
    return await save_plan(
        session,
        dataset=dataset,
        study_session_id=row.study_session_id,
        plan=plan,
        recommended_steps=(
            row.recommended_preprocessing_steps
            if row.recommended_preprocessing_steps is not None
            else (row.preprocessing_steps or [])
        ),
        recommended_rationale=(
            row.recommended_preprocessing_rationale
            if row.recommended_preprocessing_rationale is not None
            else (row.preprocessing_rationale or {})
        ),
        # A preprocessing edit must not reset the *model* recommendation snapshot — carry
        # it forward too (legacy-fallback to this row's own current models/presets).
        recommended_models=(
            row.recommended_model_ids
            if row.recommended_model_ids is not None
            else (row.candidate_model_ids or [])
        ),
        recommended_presets=(
            row.preset_model_ids if row.preset_model_ids is not None else {}
        ),
        recommended_preset_descriptions=(
            row.preset_descriptions if row.preset_descriptions is not None else {}
        ),
        # A preprocessing edit must not reset the evaluation params/pill either — carry
        # them forward unchanged (legacy-fallback to the module defaults / current method
        # for a row saved before these columns existed).
        cv_folds=row.cv_folds if row.cv_folds is not None else DEFAULT_CV_FOLDS,
        split_seed=row.split_seed if row.split_seed is not None else DEFAULT_SPLIT_SEED,
        split_train_percent=(
            row.split_train_percent
            if row.split_train_percent is not None
            else DEFAULT_SPLIT_TRAIN_PERCENT
        ),
        split_preserve_order=(
            row.split_preserve_order
            if row.split_preserve_order is not None
            else DEFAULT_SPLIT_PRESERVE_ORDER
        ),
        recommended_evaluation_method=(
            row.recommended_evaluation_method
            if row.recommended_evaluation_method is not None
            else row.evaluation_method
        ),
        # Carry the metric recommendation snapshot forward unchanged too — an edit to one
        # field must never reset another field's "Recommended" pill (legacy-fallback to
        # the row's own primary_metric for a row saved before this column existed).
        recommended_primary_metric=(
            row.recommended_primary_metric
            if row.recommended_primary_metric is not None
            else row.primary_metric
        ),
    )


def model_options(
    task_type: str,
    *,
    dataset: Dataset | None = None,
    target_column: str | None = None,
) -> list[dict]:
    """The candidate models a user may choose from in the Setup model editor.

    A thin wrapper over :func:`executor.model_catalog` — the approved set for a task type
    is a closed, startup-validated registry, so (unlike preprocessing) there is no live
    WEKA read. With a ``dataset`` (and its plan's ``target_column``), the few
    dataset-conditional ids (``model_registry.MODEL_CONSTRAINTS``) the dataset fails
    come back ``available=False`` with the participant-facing reason; without one
    (legacy callers) every option is available. Returns ``[]`` for an unknown task
    type rather than raising, so the route degrades to an empty modal instead of a 500."""
    if task_type not in ("classification", "regression"):
        return []
    ineligible = (
        model_ineligibility(dataset, target_column) if dataset is not None else {}
    )
    return executor.model_catalog(task_type, ineligible)


async def revise_models(
    session: AsyncSession, *, plan_id: str, candidate_model_ids: list[str]
) -> ExperimentPlanRow | None:
    """Persist a new plan version with edited ``candidate_model_ids`` (user edit surface).

    The model counterpart to :func:`revise_preprocessing`: rebuilds the contract from the
    source plan, swaps in the new model ids, and reuses :func:`save_plan` — so the edit is
    validated (an id outside the approved registry for the task type raises
    :class:`InvalidPlan` → 422) and written as a fresh immutable version with
    ``confirmed=False`` (the user must re-confirm before Run unlocks). Returns the new row,
    or None if no plan with ``plan_id`` exists (the route maps to 404).

    The ``baseline`` model is *always* included: the executor prepends it regardless
    (so the result is interpretable), the planner is told to always include it, and
    :func:`_validate_plan` rejects a plan with no candidates. We enforce it here too so an
    editor that unchecks everything else can never drop below the baseline floor. Order is
    normalised to the registry's order, with baseline first, so the saved list is stable.
    """
    row = await session.get(ExperimentPlanRow, plan_id)
    if row is None:
        return None
    dataset = await session.get(Dataset, row.dataset_id)
    if dataset is None:
        raise InvalidPlan("the dataset for this plan no longer exists")
    old = plan_contract_from_row(row)
    # Always keep baseline, and normalise to registry order (baseline first) so the saved
    # list is deterministic regardless of the order the modal sends. Unknown ids are left
    # in place after the approved ones so _validate_plan still surfaces them as an error
    # (rather than being silently dropped here).
    chosen = set(candidate_model_ids) | {"baseline"}
    approved_order = model_registry.approved_ids(old.task_type)  # type: ignore[arg-type]
    ordered = [m for m in approved_order if m in chosen]
    ordered += [m for m in candidate_model_ids if m not in approved_order]
    plan = old.model_copy(update={"candidate_model_ids": ordered})
    return await save_plan(
        session,
        dataset=dataset,
        study_session_id=row.study_session_id,
        plan=plan,
        # Carry BOTH original recommendation snapshots forward unchanged. The model pill
        # pins to recommended_model_ids; the preprocessing pill must not be reset by a
        # model edit, so its snapshot is carried through too (legacy-fallback per column).
        recommended_steps=(
            row.recommended_preprocessing_steps
            if row.recommended_preprocessing_steps is not None
            else (row.preprocessing_steps or [])
        ),
        recommended_rationale=(
            row.recommended_preprocessing_rationale
            if row.recommended_preprocessing_rationale is not None
            else (row.preprocessing_rationale or {})
        ),
        recommended_models=(
            row.recommended_model_ids
            if row.recommended_model_ids is not None
            else (row.candidate_model_ids or [])
        ),
        # A model edit must not reset the preset snapshot either — carry it forward
        # unchanged, mirroring recommended_models above.
        recommended_presets=(
            row.preset_model_ids if row.preset_model_ids is not None else {}
        ),
        recommended_preset_descriptions=(
            row.preset_descriptions if row.preset_descriptions is not None else {}
        ),
        # Nor the evaluation params/pill — carry them forward unchanged too.
        cv_folds=row.cv_folds if row.cv_folds is not None else DEFAULT_CV_FOLDS,
        split_seed=row.split_seed if row.split_seed is not None else DEFAULT_SPLIT_SEED,
        split_train_percent=(
            row.split_train_percent
            if row.split_train_percent is not None
            else DEFAULT_SPLIT_TRAIN_PERCENT
        ),
        split_preserve_order=(
            row.split_preserve_order
            if row.split_preserve_order is not None
            else DEFAULT_SPLIT_PRESERVE_ORDER
        ),
        recommended_evaluation_method=(
            row.recommended_evaluation_method
            if row.recommended_evaluation_method is not None
            else row.evaluation_method
        ),
        # Carry the metric recommendation snapshot forward unchanged too — an edit to one
        # field must never reset another field's "Recommended" pill (legacy-fallback to
        # the row's own primary_metric for a row saved before this column existed).
        recommended_primary_metric=(
            row.recommended_primary_metric
            if row.recommended_primary_metric is not None
            else row.primary_metric
        ),
    )


async def revise_evaluation(
    session: AsyncSession,
    *,
    plan_id: str,
    evaluation_method: str,
    cv_folds: int,
    split_seed: int,
    split_train_percent: float,
    split_preserve_order: bool,
) -> ExperimentPlanRow | None:
    """Persist a new plan version with an edited evaluation method + parameters
    (Setup step-5 user edit surface).

    The evaluation counterpart to :func:`revise_preprocessing`/:func:`revise_models`:
    rebuilds the contract from the source plan, swaps in the new method, validates
    (an unsupported method raises :class:`InvalidPlan` via :func:`_validate_plan`; a
    bad ``cv_folds``/``split_train_percent`` raises it via
    :func:`_validate_evaluation_params`, since those aren't part of the LLM contract
    ``_validate_plan`` checks), and reuses :func:`save_plan` — written as a fresh
    immutable version with ``confirmed=False`` (the user must re-confirm before Run
    unlocks). Returns the new row, or None if no plan with ``plan_id`` exists (the
    route maps to 404).

    Carries forward ALL other recommendation snapshots (preprocessing, models,
    presets) unchanged, mirroring how :func:`revise_preprocessing`/
    :func:`revise_models` carry the evaluation snapshot forward — an edit to one
    field must never reset another field's "Recommended" pill.
    """
    row = await session.get(ExperimentPlanRow, plan_id)
    if row is None:
        return None
    dataset = await session.get(Dataset, row.dataset_id)
    if dataset is None:
        raise InvalidPlan("the dataset for this plan no longer exists")
    _validate_evaluation_params(cv_folds=cv_folds, split_train_percent=split_train_percent)
    old = plan_contract_from_row(row)
    plan = old.model_copy(update={"evaluation_method": evaluation_method})
    return await save_plan(
        session,
        dataset=dataset,
        study_session_id=row.study_session_id,
        plan=plan,
        recommended_steps=(
            row.recommended_preprocessing_steps
            if row.recommended_preprocessing_steps is not None
            else (row.preprocessing_steps or [])
        ),
        recommended_rationale=(
            row.recommended_preprocessing_rationale
            if row.recommended_preprocessing_rationale is not None
            else (row.preprocessing_rationale or {})
        ),
        recommended_models=(
            row.recommended_model_ids
            if row.recommended_model_ids is not None
            else (row.candidate_model_ids or [])
        ),
        recommended_presets=(
            row.preset_model_ids if row.preset_model_ids is not None else {}
        ),
        recommended_preset_descriptions=(
            row.preset_descriptions if row.preset_descriptions is not None else {}
        ),
        cv_folds=cv_folds,
        split_seed=split_seed,
        split_train_percent=split_train_percent,
        split_preserve_order=split_preserve_order,
        recommended_evaluation_method=(
            row.recommended_evaluation_method
            if row.recommended_evaluation_method is not None
            else row.evaluation_method
        ),
        # Carry the metric recommendation snapshot forward unchanged too — an edit to one
        # field must never reset another field's "Recommended" pill (legacy-fallback to
        # the row's own primary_metric for a row saved before this column existed).
        recommended_primary_metric=(
            row.recommended_primary_metric
            if row.recommended_primary_metric is not None
            else row.primary_metric
        ),
    )


def metric_options(
    task_type: str, *, recommended_primary_metric: str | None = None
) -> list[dict]:
    """The metrics a user may choose from in the Setup metric editor, for a task type.

    The metric counterpart to :func:`model_options` — the approved set per task type is a
    closed, WEKA-anchored table (:mod:`app.agents.metrics`), so (like models, unlike
    preprocessing) there is no live WEKA read and every option is always computable.
    ``is_primary_recommended`` flags the metric the planner originally chose as primary
    (from the plan's frozen ``recommended_primary_metric``), so the editor can pin its
    "Recommended" pill. Returns ``[]`` for an unknown task type rather than raising, so
    the route degrades to an empty modal instead of a 500."""
    if task_type not in ("classification", "regression"):
        return []
    return [
        {
            "id": metric_id,
            "label": metrics.METRIC_LABELS.get(metric_id, metric_id),
            "description": metrics.METRIC_DESCRIPTIONS.get(metric_id, ""),
            "is_primary_recommended": metric_id == recommended_primary_metric,
        }
        for metric_id in metrics.approved_metrics(task_type)  # type: ignore[arg-type]
    ]


async def revise_metrics(
    session: AsyncSession,
    *,
    plan_id: str,
    primary_metric: str,
    secondary_metrics: list[str],
) -> ExperimentPlanRow | None:
    """Persist a new plan version with edited primary + secondary metrics (Setup step-4
    user edit surface).

    The metric counterpart to :func:`revise_evaluation`/:func:`revise_models`: rebuilds
    the contract from the source plan, swaps in the new metrics, and reuses
    :func:`save_plan` — which normalises the free-text/edited names to canonical ids
    (:func:`_normalize_plan_metrics`) and validates them against the task type
    (:func:`_validate_plan`), so an off-task *primary* raises :class:`InvalidPlan` (→ 422)
    and off-task/duplicate *secondaries* are dropped. Written as a fresh immutable version
    with ``confirmed=False`` (the user must re-confirm before Run unlocks). Returns the new
    row, or None if no plan with ``plan_id`` exists (the route maps to 404).

    Carries forward ALL other recommendation snapshots (preprocessing, models, presets,
    evaluation) unchanged, mirroring the other ``revise_*`` functions — an edit to the
    metric must never reset another field's "Recommended" pill."""
    row = await session.get(ExperimentPlanRow, plan_id)
    if row is None:
        return None
    dataset = await session.get(Dataset, row.dataset_id)
    if dataset is None:
        raise InvalidPlan("the dataset for this plan no longer exists")
    old = plan_contract_from_row(row)
    plan = old.model_copy(
        update={
            "primary_metric": primary_metric,
            "secondary_metrics": secondary_metrics,
        }
    )
    return await save_plan(
        session,
        dataset=dataset,
        study_session_id=row.study_session_id,
        plan=plan,
        recommended_steps=(
            row.recommended_preprocessing_steps
            if row.recommended_preprocessing_steps is not None
            else (row.preprocessing_steps or [])
        ),
        recommended_rationale=(
            row.recommended_preprocessing_rationale
            if row.recommended_preprocessing_rationale is not None
            else (row.preprocessing_rationale or {})
        ),
        recommended_models=(
            row.recommended_model_ids
            if row.recommended_model_ids is not None
            else (row.candidate_model_ids or [])
        ),
        recommended_presets=(
            row.preset_model_ids if row.preset_model_ids is not None else {}
        ),
        recommended_preset_descriptions=(
            row.preset_descriptions if row.preset_descriptions is not None else {}
        ),
        cv_folds=row.cv_folds if row.cv_folds is not None else DEFAULT_CV_FOLDS,
        split_seed=row.split_seed if row.split_seed is not None else DEFAULT_SPLIT_SEED,
        split_train_percent=(
            row.split_train_percent
            if row.split_train_percent is not None
            else DEFAULT_SPLIT_TRAIN_PERCENT
        ),
        split_preserve_order=(
            row.split_preserve_order
            if row.split_preserve_order is not None
            else DEFAULT_SPLIT_PRESERVE_ORDER
        ),
        recommended_evaluation_method=(
            row.recommended_evaluation_method
            if row.recommended_evaluation_method is not None
            else row.evaluation_method
        ),
        # The metric pill pins to this frozen snapshot — carry it forward unchanged (the
        # edit changes the CURRENT primary_metric, not the original recommendation).
        recommended_primary_metric=(
            row.recommended_primary_metric
            if row.recommended_primary_metric is not None
            else row.primary_metric
        ),
    )


def _active_preset(row: ExperimentPlanRow) -> str | None:
    """The preset name whose ``model_ids`` order-independently equal the row's current
    ``candidate_model_ids``, or ``None`` if the current selection matches none of them
    (i.e. the user has edited into a custom set). Mirrors the frontend's
    ``isRecommendedModelSelection`` set-equality style."""
    current = set(row.candidate_model_ids or [])
    for name, model_ids in (row.preset_model_ids or {}).items():
        if set(model_ids) == current:
            return name
    return None


def to_response(row: ExperimentPlanRow) -> dict:
    """Project a persisted plan into the ExperimentPlanResponse field shape."""
    return {
        "id": row.id,
        "dataset_id": row.dataset_id,
        "version": row.version,
        "task_type": row.task_type,
        "target_column": row.target_column,
        "excluded_columns": row.excluded_columns or [],
        "preprocessing_steps": row.preprocessing_steps or [],
        "preprocessing_rationale": row.preprocessing_rationale or {},
        # The frozen original recommendation (the pill/"why" pin to it). Legacy rows saved
        # before the recommended_* columns existed fall back to their own current values;
        # `is not None` (not falsy) so an intentionally-empty original survives as [].
        "recommended_preprocessing_steps": (
            row.recommended_preprocessing_steps
            if row.recommended_preprocessing_steps is not None
            else (row.preprocessing_steps or [])
        ),
        "recommended_preprocessing_rationale": (
            row.recommended_preprocessing_rationale
            if row.recommended_preprocessing_rationale is not None
            else (row.preprocessing_rationale or {})
        ),
        "candidate_model_ids": row.candidate_model_ids or [],
        # The frozen original model recommendation (the step-4 pill pins to it). Legacy
        # rows saved before recommended_model_ids existed fall back to their own current
        # models; `is not None` (not falsy) so an intentionally-empty original survives.
        "recommended_model_ids": (
            row.recommended_model_ids
            if row.recommended_model_ids is not None
            else (row.candidate_model_ids or [])
        ),
        "preset_model_ids": row.preset_model_ids or {},
        "preset_descriptions": row.preset_descriptions or {},
        "active_preset": _active_preset(row),
        "evaluation_method": row.evaluation_method,
        # Evaluation-editor parameters; legacy rows (NULL columns) fall back to the
        # executor's pre-editor hardcoded values so old plans still render sensibly.
        "cv_folds": row.cv_folds if row.cv_folds is not None else DEFAULT_CV_FOLDS,
        "split_seed": row.split_seed if row.split_seed is not None else DEFAULT_SPLIT_SEED,
        "split_train_percent": (
            row.split_train_percent
            if row.split_train_percent is not None
            else DEFAULT_SPLIT_TRAIN_PERCENT
        ),
        "split_preserve_order": (
            row.split_preserve_order
            if row.split_preserve_order is not None
            else DEFAULT_SPLIT_PRESERVE_ORDER
        ),
        # The frozen original evaluation method (the step-5 pill pins to it). Legacy rows
        # saved before recommended_evaluation_method existed fall back to their own
        # current method; `is not None` (not falsy) mirrors every other recommended_* field.
        "recommended_evaluation_method": (
            row.recommended_evaluation_method
            if row.recommended_evaluation_method is not None
            else row.evaluation_method
        ),
        "primary_metric": row.primary_metric,
        # The frozen original primary metric (the step-4 metric pill pins to it). Legacy
        # rows saved before recommended_primary_metric existed fall back to their own
        # current metric; `is not None` (not falsy) mirrors every other recommended_* field.
        "recommended_primary_metric": (
            row.recommended_primary_metric
            if row.recommended_primary_metric is not None
            else row.primary_metric
        ),
        "secondary_metrics": row.secondary_metrics or [],
        "rationale": row.rationale,
        "limitations": row.limitations or [],
        "requires_user_confirmation": bool(row.requires_user_confirmation),
        "confirmed": row.confirmed,
    }
