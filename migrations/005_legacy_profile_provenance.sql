-- Preserve the original display date without guessing its locale/time zone.
ALTER TABLE users ADD COLUMN legacy_auth_date text;
