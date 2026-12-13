"""Integration tests for user-visible routine templates (F-039).

The admin panel owns the templates; users only ever see the published ones
through ``GET /api/v1/templates``.
"""

from datetime import UTC, datetime

from helpers import PASSWORD, registration_payload
from httpx import AsyncClient
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.infrastructure.db.models import RoutineTemplate

TEMPLATES_URL = "/api/v1/templates"
REGISTER_URL = "/api/v1/auth/register"
LOGIN_URL = "/api/v1/auth/login"


async def _sign_in(client: AsyncClient, email: str = "user@example.com") -> None:
    response = await client.post(REGISTER_URL, json=registration_payload(email))
    assert response.status_code == 201, response.text

    response = await client.post(
        LOGIN_URL, json={"identifier": email, "password": PASSWORD}
    )
    assert response.status_code == 200, response.text


async def _add_template(
    factory: async_sessionmaker[AsyncSession],
    *,
    title: str,
    created_at: datetime,
    is_published: bool = True,
    description: str | None = None,
    category: str | None = None,
    duration_days: int | None = None,
) -> None:
    async with factory() as session:
        session.add(
            RoutineTemplate(
                title=title,
                description=description,
                category=category,
                duration_days=duration_days,
                is_published=is_published,
                created_at=created_at,
            )
        )
        await session.commit()


async def test_templates_require_authentication(client: AsyncClient) -> None:
    response = await client.get(TEMPLATES_URL)

    assert response.status_code == 401
    assert response.json()["error"]["code"] == "UNAUTHORIZED"


async def test_lists_only_published_templates_newest_first(
    client: AsyncClient,
    db_session_factory: async_sessionmaker[AsyncSession],
) -> None:
    await _add_template(
        db_session_factory,
        title="برنامه ورزشی ۳۰ روزه",
        description="تمرین‌های خانگی",
        category="ورزش",
        duration_days=30,
        created_at=datetime(2026, 11, 20, 9, 0, tzinfo=UTC),
    )
    await _add_template(
        db_session_factory,
        title="عادت مطالعه شبانه",
        category="مطالعه",
        duration_days=21,
        created_at=datetime(2026, 11, 27, 9, 0, tzinfo=UTC),
    )
    await _add_template(
        db_session_factory,
        title="پیش‌نویس منتشر نشده",
        is_published=False,
        created_at=datetime(2026, 11, 28, 9, 0, tzinfo=UTC),
    )

    await _sign_in(client)
    response = await client.get(TEMPLATES_URL)

    assert response.status_code == 200
    body = response.json()
    assert body["total"] == 2
    assert [item["title"] for item in body["items"]] == [
        "عادت مطالعه شبانه",
        "برنامه ورزشی ۳۰ روزه",
    ]

    first = body["items"][0]
    assert set(first) == {
        "id",
        "title",
        "description",
        "category",
        "duration_days",
        "is_published",
        "created_at",
        "updated_at",
    }
    assert first["description"] is None
    assert first["category"] == "مطالعه"
    assert first["duration_days"] == 21
    assert first["is_published"] is True


async def test_an_empty_catalogue_returns_no_items(client: AsyncClient) -> None:
    await _sign_in(client)

    response = await client.get(TEMPLATES_URL)

    assert response.status_code == 200
    assert response.json() == {"items": [], "total": 0}
