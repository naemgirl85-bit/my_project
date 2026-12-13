"""Response schemas for the routine templates users activate (F-041)."""

import uuid
from datetime import datetime

from pydantic import BaseModel, ConfigDict


class TemplateAdoptionResponse(BaseModel):
    """One template the signed-in user has activated."""

    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    template_id: uuid.UUID | None
    template_title: str
    routine_id: uuid.UUID | None
    created_at: datetime


class TemplateAdoptionListResponse(BaseModel):
    """The signed-in user's activated templates, newest first."""

    items: list[TemplateAdoptionResponse]
    total: int
