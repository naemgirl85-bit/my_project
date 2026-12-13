"""add routine template adoptions

Revision ID: c2d5e8a1f3b7
Revises: b3c1d7e9a2f4
Create Date: 2026-11-28 12:00:00.000000

"""

from collections.abc import Sequence

import sqlalchemy as sa

from alembic import op

# revision identifiers, used by Alembic.
revision: str = "c2d5e8a1f3b7"
down_revision: str | Sequence[str] | None = "b3c1d7e9a2f4"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    """Record which user activated which published template (F-041)."""
    op.create_table(
        "routine_template_adoptions",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("user_id", sa.Uuid(), nullable=False),
        sa.Column("template_id", sa.Uuid(), nullable=True),
        sa.Column("routine_id", sa.Uuid(), nullable=True),
        sa.Column("template_title", sa.String(length=200), nullable=False),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.func.now(),
            nullable=False,
        ),
        sa.ForeignKeyConstraint(["user_id"], ["users.id"], ondelete="CASCADE"),
        sa.ForeignKeyConstraint(
            ["template_id"], ["routine_templates.id"], ondelete="SET NULL"
        ),
        sa.ForeignKeyConstraint(["routine_id"], ["routines.id"], ondelete="SET NULL"),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint(
            "user_id", "template_id", name="uq_template_adoption_user_template"
        ),
    )
    op.create_index(
        "ix_routine_template_adoptions_user_id",
        "routine_template_adoptions",
        ["user_id"],
        unique=False,
    )
    op.create_index(
        "ix_routine_template_adoptions_template_id",
        "routine_template_adoptions",
        ["template_id"],
        unique=False,
    )


def downgrade() -> None:
    """Drop the adoption table."""
    op.drop_index(
        "ix_routine_template_adoptions_template_id",
        table_name="routine_template_adoptions",
    )
    op.drop_index(
        "ix_routine_template_adoptions_user_id",
        table_name="routine_template_adoptions",
    )
    op.drop_table("routine_template_adoptions")
