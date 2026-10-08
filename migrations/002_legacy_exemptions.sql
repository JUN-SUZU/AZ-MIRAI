ALTER TABLE guild_settings ADD COLUMN legacy_excluded_usernames jsonb NOT NULL DEFAULT '[]';
