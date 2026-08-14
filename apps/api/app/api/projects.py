"""Project endpoints: the dashboard's list/create plus open (session bootstrap).

All routes require a signed-in user and are scoped to that user's projects.
Foreign or missing project ids 404 identically so ids can't be enumerated.
"""

from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import get_current_user
from app.core import ids
from app.db.session import get_session
from app.models.project import Project
from app.models.study import StudySession
from app.models.user import User
from app.schemas.projects import (
    CreateProjectRequest,
    ProjectListItem,
    ProjectListResponse,
    ProjectResponse,
)
from app.schemas.study import SessionStateResponse
from app.services import study_service

router = APIRouter(prefix="/api/projects", tags=["projects"])


def _to_project(project: Project) -> ProjectResponse:
    return ProjectResponse(
        id=project.id,
        name=project.name,
        created_at=project.created_at,
        updated_at=project.updated_at,
    )


async def get_owned_project(
    project_id: str,
    user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_session),
) -> Project:
    project = await session.get(Project, project_id)
    if project is None or project.user_id != user.id:
        raise HTTPException(status.HTTP_404_NOT_FOUND, detail="project not found")
    return project


@router.post("", response_model=ProjectResponse, status_code=status.HTTP_201_CREATED)
async def create_project(
    body: CreateProjectRequest,
    user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_session),
) -> ProjectResponse:
    project = Project(id=ids.new_project_id(), user_id=user.id, name=body.name.strip())
    session.add(project)
    await session.flush()
    # Creating a project also creates its workflow session (with the seeded
    # welcome); both commit atomically inside the service call.
    await study_service.start_or_resume_project_session(session, project)
    return _to_project(project)


@router.get("", response_model=ProjectListResponse)
async def list_projects(
    user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_session),
) -> ProjectListResponse:
    rows = await session.execute(
        select(Project, StudySession)
        .outerjoin(
            StudySession,
            (StudySession.project_id == Project.id) & (StudySession.status == "active"),
        )
        .where(Project.user_id == user.id)
        .order_by(Project.created_at.desc())
    )
    items = [
        ProjectListItem(
            id=project.id,
            name=project.name,
            created_at=project.created_at,
            updated_at=project.updated_at,
            current_stage=active.current_stage if active else None,
            session_status=active.status if active else None,
        )
        for project, active in rows.all()
    ]
    return ProjectListResponse(projects=items)


@router.get("/{project_id}", response_model=ProjectResponse)
async def get_project(project: Project = Depends(get_owned_project)) -> ProjectResponse:
    return _to_project(project)


@router.post("/{project_id}/open", response_model=SessionStateResponse)
async def open_project(
    project: Project = Depends(get_owned_project),
    session: AsyncSession = Depends(get_session),
) -> SessionStateResponse:
    study_session, resumed = await study_service.start_or_resume_project_session(
        session, project
    )
    return SessionStateResponse.from_model(study_session, resumed)
