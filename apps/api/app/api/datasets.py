"""Dataset endpoints: real upload → WEKA profile (plan 05, master §8 Stage 1).

The upload is server-controlled: FastAPI receives the bytes, namespaces the
dataset, and drives WEKA. The temp byte path / WEKA class names are never returned
to the client (master §10.1). Telemetry for the upload (``file.*``/``dataset.*``)
is emitted client-side; this endpoint is the data plane.
"""

from __future__ import annotations

from fastapi import APIRouter, Depends, File, Form, HTTPException, Query, UploadFile, status
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import get_current_user
from app.config import settings
from app.db.session import get_session
from app.models.user import User
from app.schemas.datasets import (
    DatasetFilterRequest,
    DatasetFilterResponse,
    DatasetProfileResponse,
)
from app.schemas.domain import (
    ColumnDescriptionsResponse,
    DomainSpecificationRequest,
    DomainSpecificationResponse,
    ProblemSpecificationResponse,
)
from app.schemas.domain_familiarity import (
    DatasetFamiliarityRequest,
    DatasetFamiliarityResponse,
)
from app.schemas.visualisations import HistogramResponse
from app.services import (
    authz,
    column_description_draft_service,
    dataset_familiarity_service,
    dataset_service,
    domain_spec_service,
    filter_expression,
    task_framing_proposal_service,
    weka_api,
    weka_mcp,
)

router = APIRouter(prefix="/api/datasets", tags=["datasets"])

_ALLOWED_EXTS = (".csv", ".arff")
# Optional metadata file: plain-text notes / data dictionary only, injected as
# agent context (never sent to WEKA). Kept small — it is prompt context, not data.
_ALLOWED_METADATA_EXTS = (".txt", ".md", ".names")
_MAX_METADATA_BYTES = 1 * 1024 * 1024


def _profile_response(dataset) -> DatasetProfileResponse:
    return DatasetProfileResponse(**dataset_service.to_profile(dataset))


async def _read_metadata_file(metadata_file: UploadFile | None) -> str | None:
    """Validate + decode the optional metadata file into text, or None.

    Plain-text only (.txt/.md → 415 otherwise), size-capped, decoded as UTF-8
    with replacement so a stray byte can't 500 the upload. Empty / whitespace-only
    content is treated as no metadata."""
    if metadata_file is None:
        return None
    name = (metadata_file.filename or "").lower()
    # A metadata field with no file selected can arrive as an empty part; skip it.
    if not name:
        return None
    if not name.endswith(_ALLOWED_METADATA_EXTS):
        raise HTTPException(
            status.HTTP_415_UNSUPPORTED_MEDIA_TYPE,
            detail="unsupported metadata file type; expected .txt or .md",
        )
    raw = await metadata_file.read()
    if len(raw) > _MAX_METADATA_BYTES:
        raise HTTPException(
            status.HTTP_413_REQUEST_ENTITY_TOO_LARGE,
            detail=f"metadata file exceeds {_MAX_METADATA_BYTES // (1024 * 1024)} MB limit",
        )
    text = raw.decode("utf-8", errors="replace").strip()
    return text or None


@router.post("/uploads", response_model=DatasetProfileResponse, status_code=status.HTTP_201_CREATED)
async def upload_dataset(
    study_session_id: str = Form(..., alias="studySessionId"),
    file: UploadFile = File(...),
    metadata_file: UploadFile | None = File(None, alias="metadataFile"),
    user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_session),
) -> DatasetProfileResponse:
    # Datasets are session-scoped; the target session must be the caller's own.
    await authz.require_owned_session(session, user, study_session_id)

    filename = file.filename or "upload"
    if not filename.lower().endswith(_ALLOWED_EXTS):
        raise HTTPException(
            status.HTTP_415_UNSUPPORTED_MEDIA_TYPE,
            detail="unsupported file type; expected .csv or .arff",
        )

    content = await file.read()
    if not content:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, detail="empty file")
    if len(content) > settings.max_upload_bytes:
        raise HTTPException(
            status.HTTP_413_REQUEST_ENTITY_TOO_LARGE,
            detail=f"file exceeds {settings.max_upload_bytes // (1024 * 1024)} MB limit",
        )

    user_metadata = await _read_metadata_file(metadata_file)

    try:
        dataset = await dataset_service.create_from_upload(
            session,
            study_session_id=study_session_id,
            filename=filename,
            content=content,
            user_metadata=user_metadata,
        )
    except weka_api.WekaApiError as exc:
        # A 4xx from weka-api is a bad dataset (e.g. unparseable) → 422; otherwise
        # the backend is unavailable/broken → 502.
        if exc.status is not None and 400 <= exc.status < 500:
            raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, detail=str(exc)) from exc
        raise HTTPException(status.HTTP_502_BAD_GATEWAY, detail=str(exc)) from exc
    except weka_mcp.WekaMcpError as exc:
        raise HTTPException(status.HTTP_502_BAD_GATEWAY, detail=str(exc)) from exc

    return _profile_response(dataset)


@router.get("/{dataset_id}", response_model=DatasetProfileResponse)
@router.get("/{dataset_id}/profile", response_model=DatasetProfileResponse)
async def get_dataset_profile(
    dataset_id: str,
    user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_session),
) -> DatasetProfileResponse:
    dataset = await authz.require_owned_dataset(session, user, dataset_id)
    return _profile_response(dataset)


@router.put(
    "/{dataset_id}/domain-specification", response_model=DomainSpecificationResponse
)
async def put_domain_specification(
    dataset_id: str,
    body: DomainSpecificationRequest,
    user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_session),
) -> DomainSpecificationResponse:
    """Persist a new version of the user-confirmed domain specification (plan 07).

    Deterministic, no agent: stores what the user confirmed and versions it so edits
    can be reconstructed. Rejects (422) a spec citing any column not in the real
    dataset schema (master §5.2)."""
    await authz.require_owned_session(session, user, body.study_session_id)
    dataset = await authz.require_owned_dataset(session, user, dataset_id)
    if dataset.status != "ready":
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail=f"dataset is not ready (status: {dataset.status})",
        )

    try:
        spec = await domain_spec_service.save_specification(
            session, dataset=dataset, body=body
        )
    except (
        domain_spec_service.UnknownColumn,
        domain_spec_service.IllegalTypeOverride,
        domain_spec_service.IncompatibleTarget,
    ) as exc:
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_CONTENT, detail=str(exc)
        ) from exc

    return DomainSpecificationResponse(**domain_spec_service.to_response(spec))


@router.get(
    "/{dataset_id}/domain-specification", response_model=DomainSpecificationResponse
)
async def get_domain_specification(
    dataset_id: str,
    user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_session),
) -> DomainSpecificationResponse:
    """The latest persisted domain specification for a dataset, or 404 if none was
    ever confirmed.

    The read side of the PUT above: a client that lost its local working state
    (fresh tab, or reopening the project after visiting another one) restores the
    user's confirmed target, task type, exclusions and type overrides from here
    rather than making them answer the Domain stage again."""
    dataset = await authz.require_owned_dataset(session, user, dataset_id)
    spec = await domain_spec_service.get_latest(session, dataset.id)
    if spec is None:
        raise HTTPException(
            status.HTTP_404_NOT_FOUND, detail="domain specification not recorded"
        )
    return DomainSpecificationResponse(**domain_spec_service.to_response(spec))


@router.put("/{dataset_id}/familiarity", response_model=DatasetFamiliarityResponse)
async def put_dataset_familiarity(
    dataset_id: str,
    body: DatasetFamiliarityRequest,
    user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_session),
) -> DatasetFamiliarityResponse:
    """Persist the user's self-reported overall familiarity for a dataset (plan 07
    follow-up, a deliberately simplified re-entry of the withdrawn master §5.8
    ``domain_familiarity`` concept).

    Deterministic, no agent: upserts one row per dataset."""
    await authz.require_owned_session(session, user, body.study_session_id)
    dataset = await authz.require_owned_dataset(session, user, dataset_id)

    row = await dataset_familiarity_service.save(session, dataset=dataset, body=body)
    return DatasetFamiliarityResponse(**dataset_familiarity_service.to_response(row))


@router.get("/{dataset_id}/familiarity", response_model=DatasetFamiliarityResponse)
async def get_dataset_familiarity(
    dataset_id: str,
    user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_session),
) -> DatasetFamiliarityResponse:
    """The persisted familiarity snapshot for a dataset, or 404 if the user
    hasn't answered yet — lets the client avoid re-prompting for a dataset
    it already recorded an answer for."""
    dataset = await authz.require_owned_dataset(session, user, dataset_id)
    row = await dataset_familiarity_service.get_latest(session, dataset.id)
    if row is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, detail="familiarity not recorded")
    return DatasetFamiliarityResponse(**dataset_familiarity_service.to_response(row))


@router.get(
    "/{dataset_id}/task-framing-proposal", response_model=ProblemSpecificationResponse
)
async def get_task_framing_proposal(
    dataset_id: str,
    user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_session),
) -> ProblemSpecificationResponse:
    """The cached Task Framing agent recommendation for a dataset, or 404 if the
    agent hasn't run for it yet — lets the client skip re-invoking the LLM on
    repeat visits to the Domain stage."""
    dataset = await authz.require_owned_dataset(session, user, dataset_id)
    row = await task_framing_proposal_service.get_latest(session, dataset.id)
    if row is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, detail="proposal not recorded")
    return ProblemSpecificationResponse(**task_framing_proposal_service.to_response(row))


@router.get(
    "/{dataset_id}/column-descriptions", response_model=ColumnDescriptionsResponse
)
async def get_column_descriptions(
    dataset_id: str,
    user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_session),
) -> ColumnDescriptionsResponse:
    """The cached drafted per-column notes for a dataset, or 404 if the agent
    hasn't run for it yet — lets the client skip re-invoking the LLM on
    repeat visits to the Domain stage. Never carries welcome fields — those
    only ever apply to a live LLM call, never a cache read."""
    dataset = await authz.require_owned_dataset(session, user, dataset_id)
    row = await column_description_draft_service.get_latest(session, dataset.id)
    if row is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, detail="descriptions not recorded")
    return ColumnDescriptionsResponse(
        descriptions=column_description_draft_service.to_response(row)
    )


@router.get("/{dataset_id}/histogram", response_model=HistogramResponse)
async def get_dataset_histogram(
    dataset_id: str,
    attribute: str = Query(...),
    bins: int = Query(10, ge=1, le=100),
    group_by_class: bool = Query(False, alias="groupByClass"),
    lo: float | None = Query(None),
    hi: float | None = Query(None),
    user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_session),
) -> HistogramResponse:
    """Real WEKA histogram for one attribute (plan 06, Explore subview).

    Validates the attribute against the dataset schema (422 for an unknown one);
    never proxies an arbitrary attribute to WEKA. ``lo``/``hi`` optionally bin over a
    sub-range (see :func:`dataset_service.histogram`)."""
    if (lo is None) != (hi is None):
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail="'lo' and 'hi' must be given together",
        )
    if lo is not None and hi is not None and hi <= lo:
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail="'hi' must be greater than 'lo'",
        )
    dataset = await authz.require_owned_dataset(session, user, dataset_id)
    if dataset.status != "ready":
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail=f"dataset is not ready (status: {dataset.status})",
        )
    try:
        payload = await dataset_service.histogram(
            dataset,
            attribute=attribute,
            bins=bins,
            group_by_class=group_by_class,
            lo=lo,
            hi=hi,
        )
    except dataset_service.UnknownAttribute as exc:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, detail=str(exc)) from exc
    except weka_mcp.WekaMcpError as exc:
        raise HTTPException(status.HTTP_502_BAD_GATEWAY, detail=str(exc)) from exc
    return HistogramResponse(**payload)


@router.post("/{dataset_id}/filter", response_model=DatasetFilterResponse)
async def filter_dataset_rows(
    dataset_id: str,
    body: DatasetFilterRequest,
    user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_session),
) -> DatasetFilterResponse:
    """Filter rows via WEKA SubsetByExpression (Data Preview filter panel).

    The client sends structured rules; the expression is compiled server-side
    against the dataset's own schema (422 for a rule the schema can't support);
    a raw expression or filter classname is never accepted."""
    dataset = await authz.require_owned_dataset(session, user, dataset_id)
    if dataset.status != "ready":
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail=f"dataset is not ready (status: {dataset.status})",
        )
    try:
        payload = await dataset_service.filter_rows(
            dataset, rules=body.rules, mode=body.mode, limit=body.limit
        )
    except filter_expression.InvalidFilterRule as exc:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, detail=str(exc)) from exc
    except weka_mcp.WekaMcpError as exc:
        # Post-validation a TRANSFORM_FAILED still means the rules were bad
        # (belt-and-braces); anything else is a WEKA outage.
        if exc.error_code == "TRANSFORM_FAILED":
            raise HTTPException(
                status.HTTP_422_UNPROCESSABLE_CONTENT, detail=str(exc)
            ) from exc
        raise HTTPException(status.HTTP_502_BAD_GATEWAY, detail=str(exc)) from exc
    return DatasetFilterResponse(**payload)
