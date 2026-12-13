"""Integration tests for using a published routine template (F-041).

Using a template is idempotent per user: the first call creates a routine from
the template and records the adoption, later calls only return the record.
"""

import uuid

from helpers import PASSWORD, registration_payload
from httpx import AsyncClient
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.infrastructure.db.models import RoutineTemplate

TEMPLATES_URL = "/api/v1/templates"
ADOPTIONS_URL = "/api/v1/templates/adoptions"
ROUTINES_URL = "/api/v1/routines"
REGISTER_URL = "/api/v1/auth/register"
LOGIN_URL = "/api/v1/auth/login"


async def _sign_in(client: AsyncClient, email: str = "user@example.com") -> None:
    """Register the account the first time and simply log in afterwards."""
    response = await client.post(
        LOGIN_URL, json={"identifier": email, "password": PASSWORD}
    )
    if response.status_code != 200:
        registered = await client.post(
            REGISTER_URL, json=registration_payload(email)
        )
        assert registered.status_code == 201, registered.text
        response = await client.post(
            LOGIN_URL, json={"identifier": email, "password": PASSWORD}
        )

    assert response.status_code == 200, response.text


async def _add_template(
    factory: async_sessionmaker[AsyncSession],
    *,
    title: str,
    is_published: bool = True,
    description: str | None = None,
) -> uuid.UUID:
    template = RoutineTemplate(
        title=title,
        description=description,
        category="ورزش",
        duration_days=10,
        is_published=is_published,
    )

    async with factory() as session:
        session.add(template)
        await session.commit()
        await session.refresh(template)

    return template.id


async def test_adoption_endpoints_require_authentication(
    client: AsyncClient,
) -> None:
    template_id = uuid.uuid4()

    responses = [
        await client.get(ADOPTIONS_URL),
        await client.post(f"{TEMPLATES_URL}/{template_id}/use"),
    ]

    for response in responses:
        assert response.status_code == 401
        assert response.json()["error"]["code"] == "UNAUTHORIZED"


async def test_using_a_template_creates_the_routine_and_records_it(
    client: AsyncClient,
    db_session_factory: async_sessionmaker[AsyncSession],
) -> None:
    template_id = await _add_template(
        db_session_factory,
        title="برنامه ورزشی",
        description="تمرین‌های خانگی",
    )

    await _sign_in(client)
    response = await client.post(f"{TEMPLATES_URL}/{template_id}/use")

    assert response.status_code == 200
    adoption = response.json()
    assert adoption["template_id"] == str(template_id)
    assert adoption["template_title"] == "برنامه ورزشی"
    assert adoption["routine_id"]
    assert set(adoption) == {
        "id",
        "template_id",
        "template_title",
        "routine_id",
        "created_at",
    }

    routines = await client.get(ROUTINES_URL)
    assert [item["title"] for item in routines.json()["items"]] == ["برنامه ورزشی"]
    assert routines.json()["items"][0]["description"] == "تمرین‌های خانگی"

    adoptions = await client.get(ADOPTIONS_URL)
    assert adoptions.status_code == 200
    assert adoptions.json()["total"] == 1
    assert adoptions.json()["items"][0]["template_title"] == "برنامه ورزشی"


async def test_using_the_same_template_twice_is_idempotent(
    client: AsyncClient,
    db_session_factory: async_sessionmaker[AsyncSession],
) -> None:
    template_id = await _add_template(db_session_factory, title="مطالعه شبانه")

    await _sign_in(client)
    first = await client.post(f"{TEMPLATES_URL}/{template_id}/use")
    second = await client.post(f"{TEMPLATES_URL}/{template_id}/use")

    assert first.status_code == 200
    assert second.status_code == 200
    assert second.json()["id"] == first.json()["id"]

    routines = await client.get(ROUTINES_URL)
    assert routines.json()["total"] == 1
    assert (await client.get(ADOPTIONS_URL)).json()["total"] == 1


async def test_a_draft_template_cannot_be_used(
    client: AsyncClient,
    db_session_factory: async_sessionmaker[AsyncSession],
) -> None:
    template_id = await _add_template(
        db_session_factory, title="پیش‌نویس", is_published=False
    )

    await _sign_in(client)
    response = await client.post(f"{TEMPLATES_URL}/{template_id}/use")

    assert response.status_code == 404
    assert response.json()["error"]["code"] == "TEMPLATE_NOT_FOUND"
    assert (await client.get(ROUTINES_URL)).json()["total"] == 0


async def test_unknown_template_is_not_found(client: AsyncClient) -> None:
    await _sign_in(client)

    response = await client.post(f"{TEMPLATES_URL}/{uuid.uuid4()}/use")

    assert response.status_code == 404
    assert response.json()["error"]["code"] == "TEMPLATE_NOT_FOUND"


async def test_adoptions_are_private_to_their_owner(
    client: AsyncClient,
    db_session_factory: async_sessionmaker[AsyncSession],
) -> None:
    template_id = await _add_template(db_session_factory, title="برنامه ورزشی")

    await _sign_in(client, "owner@example.com")
    await client.post(f"{TEMPLATES_URL}/{template_id}/use")

    await _sign_in(client, "other@example.com")
    other = await client.get(ADOPTIONS_URL)
    assert other.json() == {"items": [], "total": 0}

    await _sign_in(client, "owner@example.com")
    owner = await client.get(ADOPTIONS_URL)
    assert owner.json()["total"] == 1
