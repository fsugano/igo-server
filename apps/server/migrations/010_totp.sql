-- Two-step login with an authenticator app (TOTP, RFC 6238). Required for operators in production.
ALTER TABLE users
  ADD COLUMN totp_secret TEXT,          -- base32; set once the first code has been confirmed
  ADD COLUMN totp_pending TEXT,         -- a secret being set up, not yet confirmed
  ADD COLUMN totp_last_step BIGINT,     -- the last time step accepted, so a code cannot be used twice
  ADD COLUMN totp_enabled_at TIMESTAMPTZ;

-- One-time codes for when the phone is lost. Only hashes are kept.
CREATE TABLE totp_recovery_codes (
  user_id   BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  code_hash TEXT NOT NULL,
  used_at   TIMESTAMPTZ,
  PRIMARY KEY (user_id, code_hash)
);
