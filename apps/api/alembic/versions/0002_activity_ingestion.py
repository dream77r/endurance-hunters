"""Activity intake: immutable raw artifacts, deduplicated activities and job queue.

Builds on the 0001 accounts/samples migration. Hypertables stay as they are; the
only change to ``activity_samples`` is GPS columns for later privacy-aware reads.
"""

from alembic import op

revision = "0002"
down_revision = "0001"


def upgrade() -> None:
    op.execute("ALTER TABLE activity_samples ADD COLUMN lat double precision")
    op.execute("ALTER TABLE activity_samples ADD COLUMN lon double precision")
    op.execute("""
        CREATE TABLE raw_artifacts (
            id uuid PRIMARY KEY DEFAULT eh_uuidv7(),
            owner_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            sha256 bytea NOT NULL CHECK (octet_length(sha256) = 32),
            media_type text NOT NULL CHECK (media_type IN ('fit', 'gpx', 'tcx')),
            byte_size bigint NOT NULL CHECK (byte_size > 0),
            compression text NOT NULL CHECK (compression = 'zstd'),
            storage_backend text NOT NULL CHECK (storage_backend IN ('local', 's3')),
            storage_key text NOT NULL,
            created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
            UNIQUE (id, owner_id),
            UNIQUE (owner_id, sha256)
        )
    """)
    op.execute("""
        CREATE FUNCTION eh_raw_artifact_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN
            RAISE EXCEPTION 'raw_artifacts rows are immutable';
        END
        $$
    """)
    op.execute("""
        CREATE TRIGGER raw_artifacts_immutable BEFORE UPDATE ON raw_artifacts
        FOR EACH ROW EXECUTE FUNCTION eh_raw_artifact_immutable()
    """)
    op.execute("""
        CREATE TABLE activities (
            id uuid PRIMARY KEY DEFAULT eh_uuidv7(),
            owner_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            merged_into_id uuid,
            merge_suppressed boolean NOT NULL DEFAULT false,
            sport text NOT NULL,
            name text,
            start_at timestamptz,
            duration_sec double precision
                CHECK (duration_sec IS NULL OR duration_sec >= 0),
            distance_m double precision
                CHECK (distance_m IS NULL OR distance_m >= 0),
            relative_stream jsonb,
            auto_share_blocked boolean NOT NULL DEFAULT false,
            created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
            UNIQUE (id, owner_id),
            FOREIGN KEY (merged_into_id, owner_id) REFERENCES activities(id, owner_id)
                ON DELETE SET NULL (merged_into_id),
            CHECK (merged_into_id IS NULL OR merged_into_id <> id)
        )
    """)
    op.execute("""
        CREATE INDEX activities_owner_start ON activities (owner_id, start_at DESC)
    """)
    op.execute("""
        CREATE INDEX activities_dedup ON activities (owner_id, sport, start_at)
        WHERE merged_into_id IS NULL AND merge_suppressed IS FALSE
    """)
    op.execute("CREATE INDEX activities_merged_into ON activities (merged_into_id)")
    op.execute("""
        CREATE TABLE activity_segment_laps (
            id uuid PRIMARY KEY DEFAULT eh_uuidv7(),
            activity_id uuid NOT NULL,
            owner_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            position integer NOT NULL CHECK (position >= 0),
            sport text NOT NULL,
            start_at timestamptz,
            duration_sec double precision
                CHECK (duration_sec IS NULL OR duration_sec >= 0),
            distance_m double precision
                CHECK (distance_m IS NULL OR distance_m >= 0),
            UNIQUE (activity_id, position),
            FOREIGN KEY (activity_id, owner_id) REFERENCES activities(id, owner_id)
                ON DELETE CASCADE
        )
    """)
    op.execute("""
        CREATE TABLE activity_source_links (
            id uuid PRIMARY KEY DEFAULT eh_uuidv7(),
            activity_id uuid NOT NULL,
            owner_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            artifact_id uuid,
            source text NOT NULL CHECK (source IN ('file', 'intervals_icu', 'strava_api')),
            format text CHECK (format IS NULL OR format IN ('fit', 'gpx', 'tcx')),
            external_id text,
            provider_athlete text,
            attribution text,
            private boolean NOT NULL DEFAULT false,
            created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
            FOREIGN KEY (activity_id, owner_id) REFERENCES activities(id, owner_id)
                ON DELETE CASCADE,
            FOREIGN KEY (artifact_id, owner_id) REFERENCES raw_artifacts(id, owner_id)
                ON DELETE SET NULL (artifact_id),
            CHECK (NOT private OR source IN ('intervals_icu', 'strava_api')),
            CHECK (source <> 'strava_api' OR private)
        )
    """)
    op.execute("""
        CREATE UNIQUE INDEX activity_source_artifact ON activity_source_links (artifact_id)
        WHERE artifact_id IS NOT NULL
    """)
    op.execute("""
        CREATE UNIQUE INDEX activity_source_external
        ON activity_source_links (owner_id, source, external_id)
        WHERE external_id IS NOT NULL
    """)
    op.execute("CREATE INDEX activity_source_activity ON activity_source_links (activity_id)")
    op.execute("""
        CREATE TABLE ingestion_jobs (
            id uuid PRIMARY KEY DEFAULT eh_uuidv7(),
            owner_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            kind text NOT NULL CHECK (kind IN ('ingest_file')),
            dedupe_key text NOT NULL UNIQUE,
            payload jsonb NOT NULL,
            status text NOT NULL DEFAULT 'pending'
                CHECK (status IN ('pending', 'running', 'done', 'failed')),
            attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
            max_attempts integer NOT NULL DEFAULT 5 CHECK (max_attempts > 0),
            available_at timestamptz NOT NULL DEFAULT clock_timestamp(),
            locked_at timestamptz,
            locked_by text,
            last_error text,
            result_activity_id uuid,
            created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
            updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
            FOREIGN KEY (result_activity_id, owner_id) REFERENCES activities(id, owner_id)
                ON DELETE SET NULL (result_activity_id)
        )
    """)
    op.execute("""
        CREATE INDEX ingestion_jobs_claim ON ingestion_jobs (available_at, created_at)
        WHERE status IN ('pending', 'running')
    """)


def downgrade() -> None:
    for table in (
        "ingestion_jobs",
        "activity_source_links",
        "activity_segment_laps",
        "activities",
        "raw_artifacts",
    ):
        op.execute(f"DROP TABLE {table}")
    op.execute("DROP FUNCTION eh_raw_artifact_immutable()")
    op.execute("ALTER TABLE activity_samples DROP COLUMN IF EXISTS lat")
    op.execute("ALTER TABLE activity_samples DROP COLUMN IF EXISTS lon")
