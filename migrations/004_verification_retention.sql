ALTER TABLE users ADD COLUMN initial_verified_at timestamptz;
ALTER TABLE users ADD COLUMN initial_age smallint CHECK (initial_age BETWEEN 0 AND 120);
ALTER TABLE users ADD COLUMN initial_language text;
ALTER TABLE users ADD COLUMN birthday_encrypted text;
ALTER TABLE users ADD COLUMN risk_checked_at timestamptz;
UPDATE users SET initial_verified_at=verified_at,initial_age=age,initial_language=language WHERE verified_at IS NOT NULL;
UPDATE users SET risk_checked_at=verified_at WHERE country IS NOT NULL OR vpn IS NOT NULL;
ALTER TABLE ip_risk_cache ADD COLUMN updated_at timestamptz NOT NULL DEFAULT now();
