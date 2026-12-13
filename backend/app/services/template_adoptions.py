"""Use cases for activating a published routine template (F-041).

Using a template creates a routine owned by the caller and records the
adoption. The (user, template) pair is unique, so a second request returns the
existing adoption instead of duplicating the routine.
"""

import uuid

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.errors import AppError
from app.infrastructure.db.models import (
    Routine,
    RoutineTemplate,
    RoutineTemplateAdoption,
    User,
)


class TemplateNotFoundError(AppError):
    """Raised for unknown and unpublished templates alike."""

    status_code = 404
    code = "TEMPLATE_NOT_FOUND"
    message = "Template not found."


async def adopt_template(
    session: AsyncSession, user: User, template_id: uuid.UUID
) -> RoutineTemplateAdoption:
    """Activate a published template for ``user`` (idempotent)."""
    template = await session.get(RoutineTemplate, template_id)
    if template is None or not template.is_published:
        raise TemplateNotFoundError

    existing = await session.scalar(
        select(RoutineTemplateAdoption).where(
            RoutineTemplateAdoption.user_id == user.id,
            RoutineTemplateAdoption.template_id == template.id,
        )
    )
    if existing is not None:
        return existing

    routine = Routine(
        user_id=user.id, title=template.title, description=template.description
    )
    session.add(routine)
    await session.flush()

    adoption = RoutineTemplateAdoption(
        user_id=user.id,
        template_id=template.id,
        routine_id=routine.id,
        template_title=template.title,
    )
    session.add(adoption)
    await session.commit()
    await session.refresh(adoption)

    return adoption


async def list_adoptions(
    session: AsyncSession, user: User
) -> list[RoutineTemplateAdoption]:
    """Return the templates ``user`` has activated, newest first."""
    return list(
        (
            await session.scalars(
                select(RoutineTemplateAdoption)
                .where(RoutineTemplateAdoption.user_id == user.id)
                .order_by(
                    RoutineTemplateAdoption.created_at.desc(),
                    RoutineTemplateAdoption.id,
                )
            )
        ).all()
    )
