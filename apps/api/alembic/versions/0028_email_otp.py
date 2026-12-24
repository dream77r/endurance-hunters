"""Allow passwordless email OTP users and track OTP resend cooldown / attempts."""

from alembic import op

revision = "0028"
down_revision = "0027"
branch_labels = None
depends_on = None


def upgrade():
    op.execute(
        """
        DO $$
        DECLARE
            con_name text;
        BEGIN
            SELECT conname INTO con_name
            FROM pg_constraint
            WHERE conrelid = 'users'::regclass
              AND contype = 'c'
              AND pg_get_constraintdef(oid) LIKE '%password_hash%';
            IF con_name IS NOT NULL THEN
                EXECUTE format('ALTER TABLE users DROP CONSTRAINT %I', con_name);
            END IF;
        END $$;
        """
    )
    op.execute(
        """
        ALTER TABLE users ADD CONSTRAINT users_auth_identity_check
        CHECK (
            (email IS NOT NULL AND telegram_subject IS NULL)
            OR (email IS NULL AND password_hash IS NULL AND telegram_subject IS NOT NULL)
        )
        """
    )
    op.execute(
        """
        ALTER TABLE email_confirmations
            ADD COLUMN IF NOT EXISTS attempts integer NOT NULL DEFAULT 0,
            ADD COLUMN IF NOT EXISTS sent_at timestamptz NOT NULL DEFAULT now()
        """
    )


def downgrade():
    op.execute(
        """
        ALTER TABLE email_confirmations
            DROP COLUMN IF EXISTS sent_at,
            DROP COLUMN IF EXISTS attempts
        """
    )
    op.execute("ALTER TABLE users DROP CONSTRAINT IF EXISTS users_auth_identity_check")
    op.execute(
        """
        ALTER TABLE users ADD CONSTRAINT users_check
        CHECK (
            (email IS NOT NULL AND password_hash IS NOT NULL AND telegram_subject IS NULL)
            OR (email IS NULL AND password_hash IS NULL AND telegram_subject IS NOT NULL)
        )
        """
    )
