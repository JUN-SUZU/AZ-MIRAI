'use strict';
const express = require('express');
const { randomUUID } = require('node:crypto');
const { z } = require('zod');
const { token, hash, equal, cookies, decrypt, HttpError } = require('./security');
const { age } = require('./validation');
const empty = z.object({}).strict();

function profile(user, config) {
  if (!user || !user.verified_at || user.age === null || !user.language) throw new HttpError(409, '初回のメンバー認証が完了していません。');
  const years = user.birthday_encrypted ? age(decrypt(user.birthday_encrypted, config.DATA_ENCRYPTION_KEY)) : user.age;
  if (!Number.isInteger(years) || years < 10) throw new HttpError(409, '保存済みの認証情報では更新できません。');
  return years;
}

function extensionRenewal({ config, db, bot, providers, sessionName }) {
  const limit = async (key, maximum, seconds, res) => {
    const value = await db.consumeRateLimit(key, maximum, seconds);
    if (!value.allowed) { const error = new HttpError(429, '更新回数の上限です。'); error.retryAfter = value.retryAfter; throw error; }
  };
  const issue = async session => db.transaction(async client => {
    const userId = session.user_id;
    const user = (await client.query('SELECT * FROM users WHERE id=$1 FOR UPDATE', [userId])).rows[0];
    // MFA changes lock this user and invalidate sessions/devices together. Recheck
    // the session after acquiring the same lock so an in-flight issue cannot undo it.
    const current = await client.query('SELECT user_id FROM sessions WHERE token_hash=$1 AND user_id=$2 AND expires_at>clock_timestamp() AND mfa_pending=false', [session.token_hash, userId]);
    if (!current.rowCount) throw new HttpError(401, '連携できるログイン状態がありません。');
    profile(user, config);
    if ((await client.query('SELECT count(*)::int AS n FROM extension_devices WHERE user_id=$1', [userId])).rows[0].n >= 10) throw new HttpError(409, '連携できる拡張機能は10件までです。');
    const raw = token(), id = randomUUID();
    await client.query('INSERT INTO extension_devices(id,token_hash,user_id) VALUES($1,$2,$3)', [id, hash(raw), userId]);
    await db.audit(null, userId, 'extension.linked', { deviceId: id }, client);
    return { ok: true, token: raw };
  });
  // Only these two routes use extension credentials. All other APIs keep session/CSRF protection.
  const transport = express.Router();
  transport.post('/link', async (req, res, next) => {
    req.session = await db.getSession(cookies(req)[sessionName]);
    if (!req.session) throw new HttpError(401, '連携できるログイン状態がありません。');
    if (req.session.mfa_pending) throw new HttpError(403, 'ログインが完了していません。');
    const origin = req.get('origin');
    if (origin && origin !== config.APP_URL && !/^(?:chrome|moz|safari-web)-extension:\/\/[a-zA-Z0-9-]+$/.test(origin)) throw new HttpError(403, '連携元を確認できません。');
    // Extension fetch cannot forge an application Origin. A secret CSRF header and
    // JSON are still mandatory; no CORS permission is granted to arbitrary websites.
    if (!equal(req.get('x-csrf-token'), req.session.csrf_token)) throw new HttpError(403, '連携を確認できません。');
    if (!req.is('application/json')) throw new HttpError(415, 'JSON 形式で送信してください。');
    await limit(`extension-link:${req.session.user_id}`, 5, 300, res);
    next();
  }, express.json({ limit: '1kb', strict: true }), async (req, res) => {
    empty.parse(req.body);
    res.json(await issue(req.session));
  });
  transport.post('/renew', async (req, res, next) => {
    const raw = req.get('authorization')?.match(/^Bearer ([A-Za-z0-9_-]{43})$/)?.[1];
    if (!raw) throw new HttpError(401, '拡張機能の連携が無効です。');
    req.device = (await db.query('SELECT id,user_id,token_hash FROM extension_devices WHERE token_hash=$1', [hash(raw)])).rows[0];
    if (!req.device) throw new HttpError(401, '拡張機能の連携が無効です。');
    if (!req.is('application/json')) throw new HttpError(415, 'JSON 形式で送信してください。');
    await limit(`extension-renew:${req.device.user_id}`, 5, 300, res);
    next();
  }, express.json({ limit: '1kb', strict: true }), async (req, res) => {
    empty.parse(req.body);
    const candidate = (await db.query('SELECT * FROM users WHERE id=$1', [req.device.user_id])).rows[0];
    profile(candidate, config);
    const risk = await providers.ipRisk(req.ip);
    const completedAt = await db.transaction(async client => {
      // Lock users before devices consistently with issuance/revocation. Recheck after
      // network lookup so a revoked credential cannot renew a deleted/replaced profile.
      const user = (await client.query('SELECT * FROM users WHERE id=$1 FOR UPDATE', [req.device.user_id])).rows[0];
      const years = profile(user, config);
      const device = await client.query('SELECT id FROM extension_devices WHERE id=$1 AND token_hash=$2 FOR UPDATE', [req.device.id, req.device.token_hash]);
      if (!device.rowCount) throw new HttpError(401, '拡張機能の連携が無効です。');
      const result = await client.query('UPDATE users SET verified_at=now(),age=$2,country=$3,vpn=$4,risk_checked_at=now(),updated_at=now() WHERE id=$1 RETURNING verified_at', [user.id, years, risk.country, risk.vpn]);
      await client.query('UPDATE extension_devices SET last_used_at=now() WHERE id=$1', [req.device.id]);
      await db.audit(null, user.id, 'verification.extension-renewed', { deviceId: req.device.id }, client);
      for (const guild of bot.guildIds()) await db.enqueue(guild, client);
      return result.rows[0].verified_at;
    });
    res.json({ ok: true, completedAt });
  });
  const management = express.Router();
  management.get('/devices', async (req, res) => res.json({ devices: (await db.query('SELECT id,created_at,last_used_at FROM extension_devices WHERE user_id=$1 ORDER BY created_at DESC', [req.session.user_id])).rows }));
  management.post('/devices', async (req, res) => { empty.parse(req.body); await limit(`extension-link:${req.session.user_id}`, 5, 300, res); res.json(await issue(req.session)); });
  management.delete('/devices/:id', async (req, res) => {
    const id = z.string().uuid().parse(req.params.id);
    await db.transaction(async client => {
      await client.query('SELECT id FROM users WHERE id=$1 FOR UPDATE', [req.session.user_id]);
      const result = await client.query('DELETE FROM extension_devices WHERE id=$1 AND user_id=$2', [id, req.session.user_id]);
      if (!result.rowCount) throw new HttpError(404, '連携が見つかりません。');
      await db.audit(null, req.session.user_id, 'extension.revoked', { deviceId: id }, client);
    });
    res.json({ ok: true });
  });
  return { transport, management };
}
module.exports = { extensionRenewal };
