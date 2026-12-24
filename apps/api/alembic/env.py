"""Run migrations against the same DATABASE_URL as the API."""

from sqlalchemy import create_engine, pool

from alembic import context
from endurance_api.core.config import database_url

engine = create_engine(database_url(), poolclass=pool.NullPool)
with engine.connect() as connection:
    context.configure(connection=connection)
    with context.begin_transaction():
        context.run_migrations()
