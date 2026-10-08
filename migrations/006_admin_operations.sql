CREATE TABLE admin_operations (
  id bigserial PRIMARY KEY,
  token_hash char(64) NOT NULL UNIQUE,
  session_hash char(64) NOT NULL,
  actor_id text NOT NULL,
  action text NOT NULL CHECK (action IN ('user.delete','server.delete','blacklist.delete','server.leave')),
  target_id text NOT NULL CHECK (target_id ~ '^[0-9]{17,20}$'),
  fingerprint char(64) NOT NULL,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','running','succeeded','failed','uncertain')),
  reason text,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  finished_at timestamptz
);
CREATE INDEX admin_operations_status ON admin_operations(status,created_at);
