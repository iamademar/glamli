"""Dataset tables: the WEKA-registered upload and its profile (master §12, plan 05).

A ``Dataset`` row is created the moment an upload starts and walks a small status
lifecycle (``uploading`` → ``ready`` | ``failed``) so a failed WEKA registration is
visible rather than a silently missing row. ``weka_name`` is the server-controlled
namespace (``session_<id>_dataset_001``) handed to WEKA — never a participant name
and never the temp byte path (master §10.1/§10.2).

The real WEKA outputs that the frontend renders — the attribute list, the
per-attribute summary, and the row preview — are stored verbatim as JSONB so the
profile can be rehydrated on refresh without re-querying WEKA. ``DatasetVersion``
records each (re)registration for reproducibility; v1 has one version per dataset,
but the table is here so re-uploads/transforms can be reconstructed later.
"""

from __future__ import annotations

from datetime import datetime

from sqlalchemy import DateTime, ForeignKey, Integer, String, func
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column

from app.db.base import Base


class Dataset(Base):
    __tablename__ = "datasets"

    id: Mapped[str] = mapped_column(String, primary_key=True)  # dataset_…
    study_session_id: Mapped[str] = mapped_column(
        ForeignKey("study_sessions.id"), index=True
    )
    # Server-controlled WEKA handle, e.g. session_<id>_dataset_001 (master §10.2).
    weka_name: Mapped[str] = mapped_column(String, unique=True)
    original_filename: Mapped[str] = mapped_column(String)
    format: Mapped[str | None] = mapped_column(String, nullable=True)  # arff|csv
    size_bytes: Mapped[int] = mapped_column(Integer, default=0)
    status: Mapped[str] = mapped_column(
        String, default="uploading"
    )  # uploading|ready|failed
    # WEKA-derived facts (null until status=ready).
    num_instances: Mapped[int | None] = mapped_column(Integer, nullable=True)
    num_attributes: Mapped[int | None] = mapped_column(Integer, nullable=True)
    class_attribute: Mapped[str | None] = mapped_column(String, nullable=True)
    # Raw WEKA payloads, stored as-is for rehydration:
    #   attributes  -> weka_get_dataset.attributes ([{name,type,(values)}])
    #   summary     -> weka_dataset_summary.attributes (per-attribute stats)
    #   preview     -> weka_transform_preview.head ([{col: value, ...}])
    attributes: Mapped[list | None] = mapped_column(JSONB, nullable=True)
    summary: Mapped[list | None] = mapped_column(JSONB, nullable=True)
    preview: Mapped[list | None] = mapped_column(JSONB, nullable=True)
    # Optional free-text notes / data dictionary the user attached at upload. Never
    # sent to WEKA — injected (fenced, untrusted) into the shared agent context so
    # every dataset-grounded LLM call can read it (see app/services/weka_facts.py).
    user_metadata: Mapped[str | None] = mapped_column(String, nullable=True)
    error: Mapped[str | None] = mapped_column(String, nullable=True)  # set when failed
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now()
    )


class DatasetVersion(Base):
    __tablename__ = "dataset_versions"

    id: Mapped[str] = mapped_column(String, primary_key=True)  # dataset_…_vN
    dataset_id: Mapped[str] = mapped_column(ForeignKey("datasets.id"), index=True)
    version: Mapped[int] = mapped_column(Integer, default=1)
    weka_name: Mapped[str] = mapped_column(String)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now()
    )
