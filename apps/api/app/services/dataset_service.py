"""Dataset upload orchestration: register a real upload with WEKA and build the
profile the Upload stage renders (plan 05, master §8 Stage 1).

Flow (the first true end-to-end vertical — React → FastAPI → WEKA → telemetry):

1. Create a ``Dataset`` row (status ``uploading``) and a server-controlled WEKA
   namespace ``session_<id>_dataset_NNN`` — never a participant name, never the
   byte path (master §10.1/§10.2).
2. Upload the bytes straight to weka-api (see :mod:`app.services.weka_api`).
3. Drive ``weka_get_dataset`` → ``weka_dataset_summary`` → ``weka_transform_preview``
   through the MCP allowlist (:mod:`app.services.weka_mcp`).
4. Persist the profile + preview, mark ``ready``. On any WEKA failure, mark
   ``failed`` with the error and re-raise so the route maps it to 502.

No temp file is written: weka-api takes the bytes over HTTP, so there is nothing
to clean up on disk.
"""

from __future__ import annotations

from typing import Sequence

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core import ids
from app.models.dataset import Dataset, DatasetVersion
from app.services import filter_expression, type_override, weka_api, weka_mcp
from app.services.csv_normalize import normalize_csv

# A no-op WEKA filter: transform_preview requires a non-empty filter chain, so
# AllFilter gives an unmodified row sample (verified against weka-mcp).
_NOOP_FILTER = [{"filter": "weka.filters.AllFilter", "options": []}]
_PREVIEW_ROWS = 10
_PREVIEW_SEED = 42  # fixed seed → stable preview across refreshes


# --- WEKA → ParsedFile mapping helpers ---------------------------------------

def _ui_type(attr: dict) -> str:
    """Map a WEKA attribute to the UI ColumnType (numeric|categorical|boolean)."""
    if attr.get("type") == "numeric":
        return "numeric"
    # nominal/string/date all render as categorical, except 2-value nominal → boolean
    if attr.get("type") == "nominal" and len(attr.get("values") or []) == 2:
        return "boolean"
    return "categorical"


def _columns(meta: dict) -> list[dict]:
    cols = []
    for a in meta.get("attributes", []):
        weka_type = a.get("type")
        col: dict = {
            "name": a["name"],
            "type": _ui_type(a),
            # Raw WEKA type + its legal conversions, for the /domain override dropdown.
            # Snake_case keys so the Pydantic model populates them (it emits camelCase via
            # serialization_alias); a camelCase key here would be silently ignored.
            "weka_type": weka_type,
            "convertible_to": type_override.legal_conversions(weka_type) if weka_type else [],
        }
        # Nominal value lists feed the Data Preview filter's value dropdown.
        values = a.get("values")
        if values:
            col["values"] = [str(v) for v in values]
        cols.append(col)
    return cols


def _preview_rows(meta: dict, preview: dict) -> list[list]:
    """Convert WEKA's object-per-row ``head`` into row-major cell arrays aligned
    to the column order in ``meta`` (the ParsedFile.preview shape)."""
    order = [a["name"] for a in meta.get("attributes", [])]
    rows = []
    for row in preview.get("head", []):
        rows.append([row.get(col) for col in order])
    return rows


def _human_size(n: int) -> str:
    if n < 1024:
        return f"{n} B"
    if n < 1024 * 1024:
        return f"{round(n / 1024)} KB"
    return f"{round(n / (1024 * 1024), 1)} MB"


def _blurb(meta: dict) -> str:
    rows = meta.get("numInstances", 0)
    cols = meta.get("numAttributes", 0)
    target = meta.get("classAttribute")
    base = f"{rows:,} rows · {cols} columns"
    return f"{base} · target: {target}" if target else base


# --- naming -------------------------------------------------------------------

async def _next_weka_name(session: AsyncSession, study_session_id: str) -> str:
    """session_<id>_dataset_NNN, incrementing per study session (no PII)."""
    count = await session.scalar(
        select(func.count())
        .select_from(Dataset)
        .where(Dataset.study_session_id == study_session_id)
    )
    return f"{study_session_id}_dataset_{(count or 0) + 1:03d}"


# --- orchestration ------------------------------------------------------------

async def create_from_upload(
    session: AsyncSession,
    *,
    study_session_id: str,
    filename: str,
    content: bytes,
    user_metadata: str | None = None,
) -> Dataset:
    """Register an uploaded file with WEKA and persist its full profile.

    ``user_metadata`` is optional free-text the user attached (notes / data
    dictionary); it is stored as-is and never sent to WEKA — it only feeds the
    shared agent context (see :mod:`app.services.weka_facts`).

    Returns the ``ready`` Dataset, or raises ``weka_api.WekaApiError`` /
    ``weka_mcp.WekaMcpError`` after marking the row ``failed``.
    """
    weka_name = await _next_weka_name(session, study_session_id)
    dataset = Dataset(
        id=ids.new_dataset_id(),
        study_session_id=study_session_id,
        weka_name=weka_name,
        original_filename=filename,
        size_bytes=len(content),
        status="uploading",
        user_metadata=user_metadata,
    )
    session.add(dataset)
    await session.commit()

    # WEKA's CSV loader is strict (comma-only, no BOM, no \r line endings); real
    # exports often use ';'/tab delimiters or carriage returns. Normalise CSV bytes
    # to a clean comma CSV first so common files load instead of 422-ing. ARFF is
    # self-describing and passed through untouched.
    upload_content = (
        normalize_csv(content) if filename.lower().endswith(".csv") else content
    )

    try:
        up = await weka_api.upload_dataset(
            name=weka_name, filename=filename, content=upload_content
        )
        meta = await weka_mcp.call_tool("weka_get_dataset", {"name": weka_name})
        summary = await weka_mcp.call_tool("weka_dataset_summary", {"dataset": weka_name})
        preview = await weka_mcp.call_tool(
            "weka_transform_preview",
            {
                "dataset": weka_name,
                "filters": _NOOP_FILTER,
                "head": _PREVIEW_ROWS,
                "seed": _PREVIEW_SEED,
            },
        )
    except (weka_api.WekaApiError, weka_mcp.WekaMcpError) as exc:
        dataset.status = "failed"
        dataset.error = str(exc)
        await session.commit()
        await session.refresh(dataset)
        raise

    attributes = meta.get("attributes") or []
    dataset.format = up.get("format")
    dataset.num_instances = meta.get("numInstances")
    # weka_get_dataset does not return numAttributes — derive from the attribute
    # list (the upload response carries numAttributes too, but the list is the
    # authoritative count and is always present here).
    dataset.num_attributes = len(attributes)
    dataset.class_attribute = meta.get("classAttribute")
    dataset.attributes = meta.get("attributes")
    dataset.summary = summary.get("attributes")
    dataset.preview = _preview_rows(meta, preview)
    dataset.status = "ready"
    session.add(
        DatasetVersion(
            id=f"{dataset.id}_v1",
            dataset_id=dataset.id,
            version=1,
            weka_name=weka_name,
        )
    )
    await session.commit()
    await session.refresh(dataset)
    return dataset


async def get_dataset(session: AsyncSession, dataset_id: str) -> Dataset | None:
    return await session.get(Dataset, dataset_id)


async def get_latest_for_session(
    session: AsyncSession, study_session_id: str
) -> Dataset | None:
    """The most-recently created dataset for a session (or None).

    The real dataset is found by session, not via ``StudySession.dataset_id`` (which
    is assignment-driven and usually None for a real upload). Used by the workflow
    route to read the session's task framing for the domain→setup gate."""
    return await session.scalar(
        select(Dataset)
        .where(Dataset.study_session_id == study_session_id)
        .order_by(Dataset.created_at.desc())
        .limit(1)
    )


# --- visualisations (plan 06) -------------------------------------------------

class UnknownAttribute(ValueError):
    """A histogram was requested for an attribute not in the dataset schema."""


def _attribute_names(dataset: Dataset) -> set[str]:
    return {a.get("name") for a in (dataset.attributes or [])}


async def histogram(
    dataset: Dataset,
    *,
    attribute: str,
    bins: int = 10,
    group_by_class: bool = False,
    lo: float | None = None,
    hi: float | None = None,
) -> dict:
    """Return a real WEKA histogram for ``attribute`` of ``dataset`` (plan 06).

    The attribute is validated against the dataset's own schema first — we never
    proxy an arbitrary attribute name to WEKA (raises :class:`UnknownAttribute` →
    422). Numeric attributes return binned counts; nominal return per-value counts;
    ``group_by_class`` adds the per-class breakdown the EDA tool supports. Raises
    ``weka_mcp.WekaMcpError`` on a WEKA failure (→ 502).

    ``lo``/``hi`` bin over a sub-range instead of the attribute's full min–max (the
    /domain density stripe clips an outlier tail so the rest stays legible). Rows
    outside the range come back as ``belowCount``/``aboveCount`` rather than being
    clamped into the edge bins. Both must be given together."""
    if attribute not in _attribute_names(dataset):
        raise UnknownAttribute(f"{attribute!r} is not an attribute of this dataset")

    args: dict = {"dataset": dataset.weka_name, "attribute": attribute, "bins": bins}
    if group_by_class and dataset.class_attribute:
        args["groupBy"] = "class"
    if lo is not None and hi is not None:
        args["lo"] = lo
        args["hi"] = hi
    return await weka_mcp.call_tool("weka_histogram", args)


async def attention_rows(
    dataset: Dataset,
    *,
    attribute: str,
    lo: float | None = None,
    hi: float | None = None,
    value: str | None = None,
    sample: int = 40,
) -> dict:
    """A sample of real rows matching one feature-bin predicate (Run page §05 modal).

    The predicate is either a numeric ``[lo, hi)`` range or a nominal ``value`` match on
    ``attribute`` — the same bin the user tapped. The attribute is validated against the
    dataset's own schema first (raises :class:`UnknownAttribute` → 422); we never proxy an
    arbitrary attribute name to WEKA. Exactly one of the range / value predicates must be
    given. Raises ``weka_mcp.WekaMcpError`` on a WEKA failure (→ 502)."""
    if attribute not in _attribute_names(dataset):
        raise UnknownAttribute(f"{attribute!r} is not an attribute of this dataset")

    args: dict = {"name": dataset.weka_name, "attribute": attribute, "sample": sample}
    if value is not None:
        args["value"] = value
    else:
        args["lo"] = lo
        args["hi"] = hi
    return await weka_mcp.call_tool("weka_dataset_rows", args)


# --- Data Preview row filter (plan: WEKA-powered query builder) -----------------

_SUBSET_FILTER = "weka.filters.unsupervised.instance.SubsetByExpression"


async def filter_rows(
    dataset: Dataset,
    *,
    rules: Sequence[filter_expression.FilterRuleLike],
    mode: str,
    limit: int,
) -> dict:
    """Filter the dataset's rows in WEKA and return them in the profile's shape.

    Compiles the structured rules against the stored schema (raises
    :class:`filter_expression.InvalidFilterRule` → 422 — arbitrary expressions
    and filter classes never reach WEKA), then runs the same in-memory
    ``weka_transform_preview`` call the upload preview uses. Nothing is
    persisted on the WEKA side. Raises ``weka_mcp.WekaMcpError`` on a WEKA
    failure (→ 502)."""
    expression = filter_expression.build_subset_expression(
        rules, mode, dataset.attributes or []
    )
    payload = await weka_mcp.call_tool(
        "weka_transform_preview",
        {
            "dataset": dataset.weka_name,
            "filters": [{"filter": _SUBSET_FILTER, "options": ["-E", expression]}],
            "head": limit,
            "seed": _PREVIEW_SEED,
        },
    )
    # SubsetByExpression keeps all attributes, so the response schema matches the
    # stored one; prefer the response's copy (it carries values for nominals).
    meta = {"attributes": payload.get("attributes") or dataset.attributes or []}
    match_count = payload.get("numInstances") or 0
    rows = _preview_rows(meta, payload)
    return {
        "match_count": match_count,
        "total_count": payload.get("totalInstances") or dataset.num_instances or 0,
        "sampled": match_count > len(rows),
        "columns": _columns(meta),
        "rows": rows,
    }


# --- response projection -------------------------------------------------------

def to_profile(dataset: Dataset) -> dict:
    """Project a Dataset row into the DatasetProfileResponse field shape."""
    meta = {
        "attributes": dataset.attributes or [],
        "numInstances": dataset.num_instances or 0,
        "numAttributes": dataset.num_attributes or 0,
        "classAttribute": dataset.class_attribute,
    }
    return {
        "id": dataset.id,
        "status": dataset.status,
        "name": dataset.original_filename,
        "size": _human_size(dataset.size_bytes),
        "rows": dataset.num_instances or 0,
        "cols": dataset.num_attributes or 0,
        "blurb": _blurb(meta),
        "columns": _columns(meta),
        "preview": dataset.preview or [],
        "class_attribute": dataset.class_attribute,
        "summary": dataset.summary,
        "error": dataset.error,
    }
