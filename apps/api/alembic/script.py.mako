"""${message}

Revision ID: ${up_revision}
% if down_revision:
Revises: ${down_revision | comma,n}
% else:
Revises:
% endif
Create Date: ${create_date}

"""
from collections.abc import Sequence

% if upgrades or downgrades:
import sqlalchemy as sa
from alembic import op
% endif
${imports if imports else ""}

# Идентификаторы ревизии.
revision: str = ${repr(up_revision)}
down_revision: str | Sequence[str] | None = ${repr(down_revision)}
branch_labels: str | Sequence[str] | None = ${repr(branch_labels)}
depends_on: str | Sequence[str] | None = ${repr(depends_on)}


def upgrade() -> None:
    """Применяет миграцию."""
    ${upgrades if upgrades else "pass"}


def downgrade() -> None:
    """Откатывает миграцию."""
    ${downgrades if downgrades else "pass"}
