CREATE TABLE admin_broadcasts (
  id bigserial PRIMARY KEY,
  token_hash char(64) NOT NULL UNIQUE,
  session_hash char(64) NOT NULL,
  actor_id text NOT NULL,
  scope text NOT NULL CHECK (scope IN ('selected','all')),
  content text NOT NULL CHECK (length(content) BETWEEN 1 AND 1800),
  targets jsonb NOT NULL CHECK (jsonb_typeof(targets)='array' AND jsonb_array_length(targets)>0),
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','queued','complete')),
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  queued_at timestamptz,
  finished_at timestamptz
);
CREATE TABLE admin_broadcast_recipients (
  broadcast_id bigint NOT NULL REFERENCES admin_broadcasts(id) ON DELETE CASCADE,
  guild_id text NOT NULL CHECK (guild_id ~ '^[0-9]{17,20}$'),
  guild_name text NOT NULL,
  channel_id text,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','sending','sent','failed','uncertain','skipped')),
  route text CHECK (route IN ('channel','owner')),
  destination_id text,
  message_id text,
  result_code text,
  started_at timestamptz,
  finished_at timestamptz,
  PRIMARY KEY (broadcast_id,guild_id)
);
CREATE INDEX admin_broadcast_queue ON admin_broadcast_recipients(broadcast_id,guild_id) WHERE status='pending';
CREATE INDEX admin_broadcast_history ON admin_broadcasts(status,created_at);
