from pathlib import Path

from alembic.config import Config
from alembic.script import ScriptDirectory
from sqlalchemy import Engine, text


def test_timescale_foundation(database: Engine):
    with database.begin() as db:
        version = db.scalar(text("SHOW server_version"))
        extension = db.scalar(
            text("SELECT extversion FROM pg_extension WHERE extname='timescaledb'")
        )
        assert version.startswith("17.") and extension
        config = Config(str(Path(__file__).resolve().parents[1] / "alembic.ini"))
        head = ScriptDirectory.from_config(config).get_current_head()
        assert head is not None
        assert db.scalars(text("SELECT version_num FROM alembic_version")).one() == head
        tables = db.scalars(
            text("""
            SELECT hypertable_name FROM timescaledb_information.hypertables
            WHERE hypertable_schema='public' ORDER BY hypertable_name
        """)
        ).all()
        assert tables == ["activity_samples", "health_samples"]
        sample_id = db.scalar(text("SELECT eh_uuidv7()"))
        assert sample_id.version == 7
        db.execute(
            text(
                "INSERT INTO activity_samples(activity_id, sampled_at, power_w) "
                "VALUES (:id, now(), 200), (:id, now() + interval '1 second', NULL)"
            ),
            {"id": sample_id},
        )
        assert db.scalars(
            text("SELECT power_w FROM activity_samples WHERE activity_id=:id ORDER BY sampled_at"),
            {"id": sample_id},
        ).all() == [200, None]
        print(f"PostgreSQL {version}, TimescaleDB {extension}, Alembic {head}, tables {tables}")
