"""Domain specification persistence (plan 07, master §8 Stage 2, §12).

Deterministic, NO LLM: stores the user-confirmed problem framing and versions it so
edits can be reconstructed. Every :func:`save_specification` inserts a new immutable
``domain_specifications`` row (``version`` 1, 2, …); :func:`get_latest` returns the
highest-version row for a dataset.

Validation is strict (master §5.2): a confirmed ``target_column`` / excluded /
leakage / per-column name that is not in the *actual* dataset schema rejects the whole
save (:class:`UnknownColumn` → the route maps to 422). The user cannot confirm a spec
that cites a column the dataset does not have.
"""

from __future__ import annotations

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core import ids
from app.models.dataset import Dataset
from app.models.domain import DomainSpecification
from app.schemas.domain import DomainSpecificationRequest, normalize_leakage_reason
from app.services import type_override

# Re-exported so the route can map override errors to 422 alongside UnknownColumn.
IllegalTypeOverride = type_override.IllegalTypeOverride


class UnknownColumn(ValueError):
    """A confirmed spec cited a column not in the dataset's real schema."""


class IncompatibleTarget(ValueError):
    """The chosen task type doesn't match the target column's real WEKA type."""


def _valid_names(dataset: Dataset) -> set[str]:
    return {a.get("name") for a in (dataset.attributes or [])}


def _attr_type(dataset: Dataset, name: str) -> str | None:
    """The WEKA-detected type of column ``name`` (``numeric``/``nominal``/…), or None."""
    for a in dataset.attributes or []:
        if a.get("name") == name:
            return a.get("type")
    return None


def _validate_columns(dataset: Dataset, body: DomainSpecificationRequest) -> None:
    """Raise :class:`UnknownColumn` for any cited column not in the real schema."""
    valid = _valid_names(dataset)
    cited: list[str] = []
    if body.target_column is not None:
        cited.append(body.target_column)
    cited.extend(body.excluded_columns)
    cited.extend(r.column for r in body.excluded_reasons)
    cited.extend(body.possible_leakage_columns)
    cited.extend(r.column for r in body.possible_leakage_reasons)
    cited.extend(c.name for c in body.columns)
    unknown = sorted({name for name in cited if name not in valid})
    if unknown:
        raise UnknownColumn(
            f"these columns are not in the dataset: {', '.join(unknown)}"
        )

    # Give the same feedback the plan validator gives, but earlier: the task type must
    # match the target column's real type. Only classification/regression are checked;
    # other task types (e.g. clustering) have no single target-type rule. This blocks a
    # spec that would later produce a NO_MODEL run at execution time.
    # Resolved once and reused below: the per-column option validator needs it to reject
    # the target-guided binning strategy against a non-categorical target.
    target_type = (
        _attr_type(dataset, body.target_column) if body.target_column is not None else None
    )
    if body.task_type in ("classification", "regression") and body.target_column is not None:
        if body.task_type == "regression" and target_type != "numeric":
            raise IncompatibleTarget(
                f"a regression task predicts a number, but the target column "
                f"'{body.target_column}' is {target_type or 'not numeric'}. Choose a "
                "numeric target column, or switch the task type to classification."
            )
        if body.task_type == "classification" and target_type != "nominal":
            raise IncompatibleTarget(
                f"a classification task predicts a category, but the target column "
                f"'{body.target_column}' is {target_type or 'not categorical'}. Choose a "
                "categorical target column, or switch the task type to regression."
            )

    # Each requested type override must be a conversion the engine can perform (and
    # never on the target column). Illegal casts are rejected here so an un-trainable
    # spec can never be confirmed — mirroring the strict column-name check above.
    attributes = dataset.attributes or []
    for col in body.columns:
        if col.type_override:
            type_override.validate_override(
                attributes,
                name=col.name,
                target=col.type_override,
                target_column=body.target_column,
                # The binning/merge refinements travel with the override; validating them
                # here keeps an un-runnable combination (e.g. target-guided binning on a
                # numeric target) from ever being confirmed.
                options=col.model_dump(),
                target_type=target_type,
            )


async def get_latest(
    session: AsyncSession, dataset_id: str
) -> DomainSpecification | None:
    """The highest-version domain spec for ``dataset_id`` (or None if never saved)."""
    return await session.scalar(
        select(DomainSpecification)
        .where(DomainSpecification.dataset_id == dataset_id)
        .order_by(DomainSpecification.version.desc())
        .limit(1)
    )


async def save_specification(
    session: AsyncSession,
    *,
    dataset: Dataset,
    body: DomainSpecificationRequest,
) -> DomainSpecification:
    """Persist a new version of the user-confirmed spec for ``dataset``.

    Validates every cited column against the real schema first (raises
    :class:`UnknownColumn`), then inserts an immutable row at ``version = latest + 1``.
    """
    _validate_columns(dataset, body)

    latest = await get_latest(session, dataset.id)
    version = (latest.version + 1) if latest else 1

    spec = DomainSpecification(
        id=f"{ids.new_domain_spec_id()}_v{version}",
        dataset_id=dataset.id,
        study_session_id=body.study_session_id,
        version=version,
        task_type=body.task_type,
        target_column=body.target_column,
        business_goal=body.business_goal,
        success_priority=body.success_priority,
        costly_false_positive=body.costly_false_positive,
        costly_false_negative=body.costly_false_negative,
        excluded_columns=body.excluded_columns,
        excluded_reasons=[r.model_dump() for r in body.excluded_reasons],
        possible_leakage_columns=body.possible_leakage_columns,
        possible_leakage_reasons=[r.model_dump() for r in body.possible_leakage_reasons],
        assumptions=body.assumptions,
        columns=[c.model_dump() for c in body.columns],
    )
    # created_at is left to the DB server_default (now()).
    session.add(spec)
    await session.commit()
    await session.refresh(spec)
    return spec


def to_response(spec: DomainSpecification) -> dict:
    """Project a persisted spec into the DomainSpecificationResponse field shape."""
    return {
        "dataset_id": spec.dataset_id,
        "version": spec.version,
        "task_type": spec.task_type,
        "target_column": spec.target_column,
        "excluded_columns": spec.excluded_columns or [],
        "excluded_reasons": spec.excluded_reasons or [],
        "possible_leakage_columns": spec.possible_leakage_columns or [],
        "possible_leakage_reasons": [
            normalize_leakage_reason(r) for r in (spec.possible_leakage_reasons or [])
        ],
        "assumptions": spec.assumptions or [],
        "business_goal": spec.business_goal,
        "columns": spec.columns or [],
        "success_priority": spec.success_priority,
        "costly_false_positive": spec.costly_false_positive,
        "costly_false_negative": spec.costly_false_negative,
    }
