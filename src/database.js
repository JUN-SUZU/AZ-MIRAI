'use strict';
const { Pool } = require('pg');
const { token, hash, HttpError } = require('./security');
const { defaultSettings } = require('./validation');
class Database {
  constructor(config) {
    this.pool = new Pool(config.database);
    this.pool.on('error', () => console.error('PostgreSQL pool connection failed'));
    this.config = config;
  }
  query(sql, values) { return this.pool.query(sql, values); }
  async transaction(work) {
    const c = await this.pool.connect();
    try { await c.query('BEGIN'); const value = await work(c); await c.query('COMMIT'); return value; }
    catch (e) { await c.query('ROLLBACK'); throw e; }
    finally { c.release(); }
  }
  async upsertUser(user) {
    await this.query(`INSERT INTO users(id,username,display_name,avatar) VALUES($1,$2,$3,$4)
      ON CONFLICT(id) DO UPDATE SET username=$2,display_name=$3,avatar=$4,updated_at=now()`, [user.id, user.username, user.global_name || null, user.avatar || null]);
    return (await this.query('SELECT * FROM users WHERE id=$1', [user.id])).rows[0];
  }
  async createSession(userId, pending = false) {
    const raw = token(), csrf = token();
    await this.query(`INSERT INTO sessions(token_hash,user_id,csrf_token,mfa_pending,expires_at)
      VALUES($1,$2,$3,$4,now()+$5*interval '1 second')`, [hash(raw), userId, csrf, pending, pending ? 300 : this.config.SESSION_HOURS * 3600]);
    return raw;
  }
  async getSession(raw) {
    if (!raw || !/^[A-Za-z0-9_-]{43}$/.test(raw)) return null;
    return (await this.query(`SELECT s.*,u.username,u.display_name,u.avatar,u.verified_at,u.age,u.language,u.country,u.vpn,u.totp_secret,u.totp_last_counter,u.birthday_encrypted
      FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token_hash=$1 AND s.expires_at>now()`, [hash(raw)])).rows[0] || null;
  }
  async getSettings(id) {
    const r = (await this.query('SELECT * FROM guild_settings WHERE guild_id=$1', [id])).rows[0];
    return r ? { ...r.settings, version: r.version } : defaultSettings();
  }
  async saveSettings(id, data, actor, { reviewLegacy = false } = {}) {
    const { version, ...settings } = data;
    return this.transaction(async c => {
      const legacy = (await c.query('SELECT legacy_excluded_usernames FROM guild_settings WHERE guild_id=$1 FOR UPDATE', [id])).rows[0]?.legacy_excluded_usernames || [];
      if (settings.enabled && legacy.length && !reviewLegacy) throw new HttpError(409, '旧データの免除ユーザー名を確認し、Discord ID への置き換えを確認してください。');
      const result = version === 0
        ? await c.query("INSERT INTO guild_settings(guild_id,settings,managed_role_ids,updated_by) VALUES($1,$2,$4::jsonb,$3) ON CONFLICT DO NOTHING RETURNING version", [id, settings, actor, JSON.stringify(settings.enabled && settings.roleId ? [settings.roleId] : [])])
        : await c.query(`UPDATE guild_settings SET settings=$2,version=version+1,updated_by=$3,updated_at=now(),
            managed_role_ids=CASE WHEN $5::text IS NULL OR managed_role_ids ? $5 THEN managed_role_ids ELSE managed_role_ids || jsonb_build_array($5::text) END
            WHERE guild_id=$1 AND version=$4 RETURNING version`, [id, settings, actor, version, settings.enabled ? settings.roleId : null]);
      if (!result.rowCount) throw new HttpError(409, '別の管理者が設定を更新しました。再読み込みして変更を確認してください。');
      if (reviewLegacy && legacy.length) await c.query("UPDATE guild_settings SET legacy_excluded_usernames='[]' WHERE guild_id=$1", [id]);
      await this.audit(id, actor, 'settings.updated', { settings, version: result.rows[0].version, ...(reviewLegacy && legacy.length ? { reviewedLegacyExemptions: legacy } : {}) }, c);
      await this.enqueue(id, c);
      return { ...settings, version: result.rows[0].version };
    });
  }
  audit(guild, actor, action, details = {}, c = this) {
    return c.query('INSERT INTO audit_events(guild_id,actor_id,action,details) VALUES($1,$2,$3,$4)', [guild, actor, action, details]);
  }
  enqueue(guild, c = this) {
    return c.query(`INSERT INTO role_jobs(guild_id) VALUES($1) ON CONFLICT(guild_id)
      DO UPDATE SET generation=role_jobs.generation+1,attempts=0,available_at=now(),last_error=NULL`, [guild]);
  }
  async consumeRateLimit(key, limit, seconds) {
    const { rows } = await this.query(`INSERT INTO rate_limits(key,hits,expires_at) VALUES($1,1,now()+$2*interval '1 second')
      ON CONFLICT(key) DO UPDATE SET hits=CASE WHEN rate_limits.expires_at<=now() THEN 1 ELSE rate_limits.hits+1 END,
      expires_at=CASE WHEN rate_limits.expires_at<=now() THEN now()+$2*interval '1 second' ELSE rate_limits.expires_at END RETURNING hits,expires_at`, [hash(key), seconds]);
    return { allowed: rows[0].hits <= limit, retryAfter: Math.max(1, Math.ceil((rows[0].expires_at - Date.now()) / 1000)) };
  }
  async cleanup() {
    await this.transaction(async c => {
      await c.query('DELETE FROM sessions WHERE expires_at<=now()');
      await c.query('UPDATE sessions SET pending_totp_secret=NULL,pending_totp_expires_at=NULL WHERE pending_totp_expires_at<=now()');
      await c.query('DELETE FROM oauth_states WHERE expires_at<=now()');
      await c.query("DELETE FROM admin_broadcasts WHERE (status='draft' AND expires_at<=now()) OR (status='complete' AND finished_at<now()-$1*interval '1 day')", [this.config.AUDIT_RETENTION_DAYS]);
      await c.query("DELETE FROM admin_operations WHERE (status='pending' AND expires_at<=now()) OR (finished_at<now()-$1*interval '1 day')", [this.config.AUDIT_RETENTION_DAYS]);
      await c.query('DELETE FROM rate_limits WHERE expires_at<=now()');
      await c.query("DELETE FROM ip_risk_cache WHERE updated_at<=now()-$1*interval '1 day'", [this.config.AUDIT_RETENTION_DAYS]);
      await c.query("UPDATE users SET country=NULL,vpn=NULL,risk_checked_at=NULL WHERE risk_checked_at<=now()-$1*interval '1 day'", [this.config.AUDIT_RETENTION_DAYS]);
      await c.query("DELETE FROM ip_risk_limits WHERE (blocked_until IS NULL OR blocked_until<=now()) AND NOT EXISTS(SELECT 1 FROM unnest(requests) AS stamp WHERE stamp>now()-interval '60 seconds')");
      await c.query("DELETE FROM audit_events WHERE created_at<now()-$1*interval '1 day'", [this.config.AUDIT_RETENTION_DAYS]);
    });
  }
  close() { return this.pool.end(); }
}
module.exports = Database;
