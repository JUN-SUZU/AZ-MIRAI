'use strict';
const express = require('express');
const { z } = require('zod');
const { HttpError } = require('./security');
const { mountAdminActions } = require('./admin-actions');
const { mountAdminBroadcasts } = require('./admin-broadcasts');
function isOwner(config, session) { return !!config.SUPER_ADMIN_USER_ID && session?.user_id === config.SUPER_ADMIN_USER_ID && !session.mfa_pending; }
function createAdminRouter({ config, db, bot }) {
  const router = express.Router();
  router.use((req, res, next) => {
    if (!isOwner(config, req.session)) throw new HttpError(403, 'この画面は AZ-MIRAI の運営者専用です。');
    next();
  });
  const listQuery = z.object({ q: z.string().max(100).default(''), page: z.coerce.number().int().min(1).max(100000).default(1) }).strict();
  router.get('/overview', async (req, res) => {
    const stats = (await db.query(`SELECT (SELECT count(*)::int FROM users) AS users,
      (SELECT count(*)::int FROM users WHERE verified_at>now()-$1*interval '1 day') AS verified,
      (SELECT count(*)::int FROM guild_settings) AS servers,
      (SELECT count(*)::int FROM guild_settings WHERE (settings->>'enabled')::boolean) AS enabled,
      (SELECT count(*)::int FROM blacklist) AS blacklist,
      (SELECT count(*)::int FROM role_jobs) AS jobs,
      (SELECT count(*)::int FROM role_jobs WHERE last_error IS NOT NULL) AS failed_jobs`, [config.VERIFICATION_DAYS])).rows[0];
    res.json({ stats, service: { discordReady: bot.isReady(), connectedServers: bot.guildIds().length, ipMode: config.IP_RISK_MODE, cacheHours: config.IP_RISK_CACHE_HOURS, requestsPerMinute: config.IP_RISK_REQUESTS_PER_MINUTE, antiSpam: config.ENABLE_MESSAGE_CONTENT === 'true', verificationDays: config.VERIFICATION_DAYS, sessionHours: config.SESSION_HOURS, auditDays: config.AUDIT_RETENTION_DAYS } });
  });
  for (const kind of ['servers', 'users', 'blacklist', 'audit']) router.get(`/${kind}`, async (req, res) => {
    const { q, page } = listQuery.parse(req.query), pattern = `%${q.replace(/[\\%_]/g, '\\$&')}%`;
    const queries = {
      servers: `WITH all_guilds AS (
        SELECT guild_id,settings->>'enabled' AS enabled,settings->>'roleId' AS role_id,version,updated_at,jsonb_array_length(legacy_excluded_usernames) AS unresolved FROM guild_settings
        UNION ALL SELECT connected.id,'false',NULL,0,NULL,0 FROM unnest($3::text[]) AS connected(id) WHERE NOT EXISTS(SELECT 1 FROM guild_settings WHERE guild_id=connected.id)
        ) SELECT g.*,j.attempts,j.last_error,j.available_at,j.locked_until FROM all_guilds g LEFT JOIN role_jobs j ON j.guild_id=g.guild_id WHERE g.guild_id LIKE $1 ORDER BY g.guild_id LIMIT 26 OFFSET $2`,
      users: `SELECT id,username,display_name,verified_at,totp_secret IS NOT NULL AS mfa_enabled FROM users WHERE id LIKE $1 OR username ILIKE $1 OR display_name ILIKE $1 ORDER BY id LIMIT 26 OFFSET $2`,
      blacklist: `SELECT user_id,count,reason,source_guild_id,updated_at FROM blacklist WHERE user_id LIKE $1 OR reason ILIKE $1 ORDER BY user_id LIMIT 26 OFFSET $2`,
      audit: `SELECT id::text,guild_id,actor_id,action,created_at FROM audit_events WHERE guild_id LIKE $1 OR actor_id LIKE $1 OR action ILIKE $1 ORDER BY audit_events.id DESC LIMIT 26 OFFSET $2`
    };
    const params = [pattern, (page - 1) * 25];
    if (kind === 'servers') params.push(bot.guildIds());
    const rows = (await db.query(queries[kind], params)).rows;
    if (kind === 'servers') for (const row of rows) { const guild = bot.client?.guilds.cache.get(row.guild_id); row.name = guild?.name || 'Discord 未接続 / 旧設定'; row.connected = bot.guildIds().includes(row.guild_id); }
    res.json({ rows: rows.slice(0, 25), next: rows.length > 25 ? page + 1 : null });
  });
  mountAdminActions(router, { config, db, bot });
  mountAdminBroadcasts(router, { config, db, bot });
  return router;
}
module.exports = { createAdminRouter, isOwner };
