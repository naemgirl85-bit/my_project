"""Routine templates published for users (F-039, F-041). HTTP concerns only."""

import uuid
from typing import Annotated

from fastapi import APIRouter, Depends
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.dependencies import get_current_user
from app.infrastructure.db.models import User
from app.infrastructure.db.session import get_session
from app.schemas.admin import TemplateListResponse, TemplateResponse
from app.schemas.templates import (
    TemplateAdoptionListResponse,
    TemplateAdoptionResponse,
)
from app.services import admin as admin_service
from app.services import template_adoptions as adoption_service

router = APIRouter(prefix="/api/v1/templates", tags=["templates"])

SessionDep = Annotated[AsyncSession, Depends(get_session)]
CurrentUserDep = Annotated[User, Depends(get_current_user)]


@router.get("", response_model=TemplateListResponse)
async def list_published(
    current_user: CurrentUserDep, session: SessionDep
) -> TemplateListResponse:
    """List the published routine templates the dashboard shows.

    Drafts stay invisible here: only the admin catalogue exposes them (F-037).
    """
    templates = await admin_service.list_published_templates(session)
    return TemplateListResponse(
        items=[TemplateResponse.model_validate(template) for template in templates],
        total=len(templates),
    )


@router.get("/adoptions", response_model=TemplateAdoptionListResponse)
async def list_adoptions(
    current_user: CurrentUserDep, session: SessionDep
) -> TemplateAdoptionListResponse:
    """List the templates the signed-in user has activated (F-041)."""
    adoptions = await adoption_service.list_adoptions(session, current_user)
    return TemplateAdoptionListResponse(
        items=[
            TemplateAdoptionResponse.model_validate(adoption)
            for adoption in adoptions
        ],
        total=len(adoptions),
    )


@router.post("/{template_id}/use", response_model=TemplateAdoptionResponse)
async def use_template(
    template_id: uuid.UUID,
    current_user: CurrentUserDep,
    session: SessionDep,
) -> TemplateAdoptionResponse:
    """Activate a published template: create its routine once per user (F-041)."""
    adoption = await adoption_service.adopt_template(
        session, current_user, template_id
    )
    return TemplateAdoptionResponse.model_validate(adoption)
