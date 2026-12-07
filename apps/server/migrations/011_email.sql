-- Email addresses: for resetting a forgotten password, and so that each account belongs to a reachable person.
-- users.email holds a confirmed address only; an address waiting to be confirmed lives in its token.
ALTER TABLE users
  ADD COLUMN email TEXT,
  ADD COLUMN email_verified_at TIMESTAMPTZ;
CREATE UNIQUE INDEX users_email ON users (lower(email)) WHERE email IS NOT NULL;

-- One-time links sent by email. Only hashes are kept.
CREATE TABLE email_tokens (
  token_hash TEXT PRIMARY KEY,
  user_id    BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  purpose    TEXT NOT NULL CHECK (purpose IN ('verify', 'reset')),
  email      TEXT NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  used_at    TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX email_tokens_user ON email_tokens (user_id, purpose);
