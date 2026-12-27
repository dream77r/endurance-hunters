"""Keep club membership and audience consent independent from each challenge."""

from alembic import op

revision = "0046"
down_revision = "0045"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("""
        ALTER TABLE community.profiles ADD COLUMN global_enabled boolean NOT NULL DEFAULT false
    """)
    op.execute("""
        CREATE TABLE community.group_members (
            club_id uuid NOT NULL REFERENCES community.clubs(id) ON DELETE CASCADE,
            profile_id uuid NOT NULL REFERENCES community.profiles(id) ON DELETE CASCADE,
            stats_enabled boolean NOT NULL DEFAULT false,
            PRIMARY KEY (club_id, profile_id)
        )
    """)
    op.execute("""
        CREATE INDEX group_members_by_profile ON community.group_members(profile_id, club_id)
    """)
    op.execute("""
        CREATE INDEX profiles_global_opt_in ON community.profiles(id) WHERE global_enabled
    """)
    # Creating a club (also via the original challenge route) makes its owner
    # a member. Entering a challenge never grants access to club meetings.
    op.execute("""
        INSERT INTO community.group_members(club_id, profile_id)
        SELECT id, owner_id FROM community.clubs WHERE owner_id IS NOT NULL
    """)
    op.execute("""
        CREATE FUNCTION community.join_owner() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN
            INSERT INTO community.group_members(club_id, profile_id) VALUES (NEW.id, NEW.owner_id);
            RETURN NEW;
        END;
        $$
    """)
    op.execute("""
        CREATE TRIGGER community_club_owner AFTER INSERT ON community.clubs
        FOR EACH ROW WHEN (NEW.owner_id IS NOT NULL) EXECUTE FUNCTION community.join_owner()
    """)
    op.execute("""
        CREATE TABLE community.group_events (
            id uuid PRIMARY KEY,
            club_id uuid NOT NULL REFERENCES community.clubs(id) ON DELETE CASCADE,
            sport text NOT NULL CHECK (sport IN ('running', 'cycling', 'swimming')),
            starts_at timestamptz NOT NULL,
            place varchar(200) NOT NULL,
            capacity integer NOT NULL CHECK (capacity BETWEEN 1 AND 500),
            UNIQUE (club_id, id)
        )
    """)
    op.execute("""
        CREATE TABLE community.group_attendance (
            club_id uuid NOT NULL, event_id uuid NOT NULL, profile_id uuid NOT NULL,
            attended boolean NOT NULL DEFAULT false,
            PRIMARY KEY (event_id, profile_id),
            FOREIGN KEY (club_id, event_id)
                REFERENCES community.group_events(club_id, id) ON DELETE CASCADE,
            FOREIGN KEY (club_id, profile_id)
                REFERENCES community.group_members(club_id, profile_id) ON DELETE CASCADE
        )
    """)
    op.execute("""
        CREATE INDEX group_attendance_member ON community.group_attendance(profile_id, club_id)
    """)


def downgrade() -> None:
    op.execute("DROP TABLE community.group_attendance")
    op.execute("DROP TABLE community.group_events")
    op.execute("DROP TRIGGER community_club_owner ON community.clubs")
    op.execute("DROP FUNCTION community.join_owner()")
    op.execute("DROP TABLE community.group_members")
    op.execute("DROP INDEX community.profiles_global_opt_in")
    op.execute("ALTER TABLE community.profiles DROP COLUMN global_enabled")
