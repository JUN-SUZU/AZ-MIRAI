-- Only a keyed digest of the IP/provider combination is persisted, never the IP.
CREATE TABLE ip_risk_cache (
  cache_key text PRIMARY KEY,
  country text NOT NULL CHECK (country ~ '^[A-Z]{2}$'),
  vpn boolean NOT NULL,
  expires_at timestamptz NOT NULL
);
CREATE INDEX ip_risk_cache_expiry ON ip_risk_cache(expires_at);
CREATE TABLE ip_risk_limits (
  provider_key text PRIMARY KEY,
  requests timestamptz[] NOT NULL DEFAULT '{}',
  blocked_until timestamptz
);
