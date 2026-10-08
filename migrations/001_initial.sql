CREATE TABLE users (
  id text PRIMARY KEY CHECK (id ~ '^[0-9]{17,20}$'),
  username text NOT NULL, display_name text, avatar text,
  verified_at timestamptz, age smallint CHECK (age BETWEEN 0 AND 120),
  language text, country text, vpn boolean,
  totp_secret text, totp_last_counter bigint NOT NULL DEFAULT -1,
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE sessions (
  token_hash char(64) PRIMARY KEY, user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  csrf_token text NOT NULL, mfa_pending boolean NOT NULL DEFAULT false,
  pending_totp_secret text, pending_totp_expires_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(), expires_at timestamptz NOT NULL
);
CREATE INDEX sessions_user_idx ON sessions(user_id);
CREATE INDEX sessions_expiry_idx ON sessions(expires_at);
CREATE TABLE oauth_states (state_hash char(64) PRIMARY KEY, expires_at timestamptz NOT NULL);
CREATE TABLE guild_settings (
  guild_id text PRIMARY KEY CHECK (guild_id ~ '^[0-9]{17,20}$'),
  settings jsonb NOT NULL, managed_role_ids jsonb NOT NULL DEFAULT '[]', version integer NOT NULL DEFAULT 1,
  updated_by text REFERENCES users(id), updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE blacklist (
  user_id text PRIMARY KEY CHECK (user_id ~ '^[0-9]{17,20}$'),
  count integer NOT NULL DEFAULT 1 CHECK (count > 0), reason text NOT NULL,
  source_guild_id text, updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE audit_events (
  id bigserial PRIMARY KEY, guild_id text, actor_id text,
  action text NOT NULL, details jsonb NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX audit_guild_time_idx ON audit_events(guild_id, created_at DESC, id DESC);
CREATE TABLE rate_limits (key char(64) PRIMARY KEY, hits integer NOT NULL, expires_at timestamptz NOT NULL);
CREATE TABLE role_jobs (
  guild_id text PRIMARY KEY, attempts integer NOT NULL DEFAULT 0,
  available_at timestamptz NOT NULL DEFAULT now(), locked_until timestamptz, lock_token text,
  generation bigint NOT NULL DEFAULT 1, last_error text
);
