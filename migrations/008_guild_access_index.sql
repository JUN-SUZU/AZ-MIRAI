-- Derived navigation data. Authorization remains a live Discord check.
CREATE TABLE guild_directory (
  guild_id text PRIMARY KEY CHECK (guild_id ~ '^[0-9]{17,20}$'),
  name text NOT NULL,
  member_count integer NOT NULL DEFAULT 0 CHECK (member_count>=0),
  available boolean NOT NULL DEFAULT true,
  generation bigint NOT NULL DEFAULT 1,
  indexed_generation bigint NOT NULL DEFAULT 0,
  checked_at timestamptz,
  available_at timestamptz NOT NULL DEFAULT now(),
  attempts integer NOT NULL DEFAULT 0,
  locked_until timestamptz,
  lock_token text
);
CREATE TABLE user_guild_access (
  user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  guild_id text NOT NULL REFERENCES guild_directory(guild_id) ON DELETE CASCADE,
  is_owner boolean NOT NULL,
  is_administrator boolean NOT NULL,
  PRIMARY KEY (user_id,guild_id),
  CHECK (is_owner OR is_administrator)
);
CREATE INDEX user_guild_access_by_guild ON user_guild_access(guild_id);
CREATE INDEX guild_directory_pending ON guild_directory(available_at) WHERE available AND generation<>indexed_generation;

-- Newly registered users are included without retaining data for unregistered members.
CREATE FUNCTION refresh_guild_access_for_new_user() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  UPDATE guild_directory SET generation=generation+1,available_at=now(),attempts=0 WHERE available;
  RETURN NEW;
END;
$$;
CREATE TRIGGER users_refresh_guild_access AFTER INSERT ON users
  FOR EACH ROW EXECUTE FUNCTION refresh_guild_access_for_new_user();
