'use strict';
const path = require('node:path');
const fs = require('node:fs');
const express = require('express');
const helmet = require('helmet');
const { z, ZodError } = require('zod');
const speakeasy = require('speakeasy');
const QRCode = require('qrcode');
const { token, hash, equal, encrypt, decrypt, totpCounter, cookies, HttpError } = require('./security');
const { settingsSchema, verificationSchema, age, snowflake } = require('./validation');
const { createAdminRouter, isOwner } = require('./admin');
const { createPublicPagesRouter } = require('./public-pages');
const { extensionRenewal } = require('./extension-renewal');
const { createExtensionDownloadsRouter } = require('./extension-downloads');

function createApp({ config, db, bot, providers, extensionDirectory }) {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', config.TRUST_PROXY ? config.TRUST_PROXY.split(',').map(s => s.trim()) : false);
  app.use(helmet({
    contentSecurityPolicy: { directives: { defaultSrc: ["'self'"], scriptSrc: ["'self'", 'https://challenges.cloudflare.com'], styleSrc: ["'self'"], imgSrc: ["'self'", 'data:', 'https://cdn.discordapp.com'], connectSrc: ["'self'", 'https://challenges.cloudflare.com'], frameSrc: ['https://challenges.cloudflare.com'], objectSrc: ["'none'"], baseUri: ["'none'"], formAction: ["'self'"], frameAncestors: ["'none'"], upgradeInsecureRequests: config.secureCookies ? [] : null } },
    strictTransportSecurity: config.secureCookies ? undefined : false,
    crossOriginEmbedderPolicy: false,
    referrerPolicy: { policy: 'no-referrer' }
  }));
  app.use((req, res, next) => { req.requestId = token().slice(0, 12); res.set('X-Request-ID', req.requestId); next(); });
  const sessionName = config.secureCookies ? '__Host-az_session' : 'az_session';
  const stateName = config.secureCookies ? '__Host-az_oauth' : 'az_oauth';
  const cookieOptions = { httpOnly: true, secure: config.secureCookies, sameSite: 'lax', path: '/' };
  const setSession = (res, value, pending) => res.cookie(sessionName, value, { ...cookieOptions, maxAge: (pending ? 300 : config.SESSION_HOURS * 3600) * 1000 });
  const rate = (label, max, seconds) => async (req, res, next) => {
    const r = await db.consumeRateLimit(`${label}:${req.session?.user_id || req.ip}`, max, seconds);
    if (!r.allowed) { res.set('Retry-After', String(r.retryAfter)); throw new HttpError(429, '操作が多すぎます。しばらく待ってから再試行してください。'); }
    next();
  };
  app.get('/health/live', (req, res) => res.json({ status: 'ok' }));
  app.get('/health/ready', async (req, res) => { await db.query('SELECT 1'); res.status(bot.isReady() ? 200 : 503).json({ status: bot.isReady() ? 'ok' : 'starting' }); });
  app.use('/extensions', createExtensionDownloadsRouter({ config, directory: extensionDirectory }));
  app.use(createPublicPagesRouter({ config, db, providers, extensionDirectory }));
  app.use(['/api', '/auth'], (req, res, next) => { res.set('Cache-Control', 'no-store'); next(); }, rate('global', 120, 60));
  const extension = extensionRenewal({ config, db, bot, providers, sessionName });
  app.use('/api/extension', extension.transport);
  app.use('/api', async (req, res, next) => {
    req.session = await db.getSession(cookies(req)[sessionName]);
    if (!req.session) throw new HttpError(401, 'Discord でログインしてください。');
    if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method)) {
      if (req.get('origin') !== config.APP_URL || !equal(req.get('x-csrf-token'), req.session.csrf_token)) throw new HttpError(403, '操作を確認できません。ページを再読み込みしてください。');
      if (!req.is('application/json')) throw new HttpError(415, 'JSON 形式で送信してください。');
    }
    if (req.session.mfa_pending && !['/me', '/mfa/login', '/logout'].includes(req.path)) throw new HttpError(403, '二段階認証を完了してください。');
    next();
  });
  app.use(express.json({ limit: '16kb', strict: true }));
  app.use('/api/extension', extension.management);
  app.get('/auth/discord', rate('oauth', 10, 300), async (req, res) => {
    const state = token();
    await db.query("INSERT INTO oauth_states(state_hash,expires_at) VALUES($1,now()+interval '5 minutes')", [hash(state)]);
    res.cookie(stateName, state, { ...cookieOptions, maxAge: 300000 });
    const url = new URL('https://discord.com/oauth2/authorize');
    url.search = new URLSearchParams({ client_id: config.DISCORD_CLIENT_ID, redirect_uri: `${config.APP_URL}/auth/discord/callback`, response_type: 'code', scope: 'identify', state }).toString();
    res.redirect(url.toString());
  });
  app.get('/auth/discord/callback', rate('callback', 10, 300), async (req, res) => {
    const state = req.query.state;
    res.clearCookie(stateName, cookieOptions);
    if (typeof state !== 'string' || !equal(state, cookies(req)[stateName])) throw new HttpError(403, 'ログインの有効期限が切れたか、不正なリクエストです。');
    const used = await db.query('DELETE FROM oauth_states WHERE state_hash=$1 AND expires_at>now() RETURNING state_hash', [hash(state)]);
    if (!used.rowCount) throw new HttpError(403, 'ログインを最初からやり直してください。');
    const code = z.string().min(1).max(512).parse(req.query.code);
    const user = await db.upsertUser(await providers.oauthUser(code));
    // Discard the prior browser session when logging in again.
    if (cookies(req)[sessionName]) await db.query('DELETE FROM sessions WHERE token_hash=$1', [hash(cookies(req)[sessionName])]);
    const pending = !!user.totp_secret;
    setSession(res, await db.createSession(user.id, pending), pending);
    res.redirect('/dashboard/');
  });
  app.get('/api/me', (req, res) => {
    const s = req.session;
    res.json({ user: { id: s.user_id, username: s.username, displayName: s.display_name, avatar: s.avatar, verifiedAt: s.verified_at, hasVerificationProfile: s.age !== null && !!s.language && !!(s.verified_at || s.birthday_encrypted), mfaEnabled: !!s.totp_secret }, mfaPending: s.mfa_pending, csrfToken: s.csrf_token, isOwner: isOwner(config, s),
      features: { siteKey: config.TURNSTILE_SITE_KEY, ipRisk: !!config.IP_RISK_URL, antiSpam: config.ENABLE_MESSAGE_CONTENT === 'true', verificationDays: config.VERIFICATION_DAYS } });
  });
  app.post('/api/logout', async (req, res) => { await db.query('DELETE FROM sessions WHERE token_hash=$1', [req.session.token_hash]); res.clearCookie(sessionName, cookieOptions); res.json({ ok: true }); });
  const codeSchema = z.object({ code: z.string().regex(/^\d{6}$/) }).strict();
  app.post('/api/mfa/login', rate('totp', 5, 300), async (req, res) => {
    const { code } = codeSchema.parse(req.body);
    const s = req.session;
    if (!s.mfa_pending || !s.totp_secret) throw new HttpError(400, '二段階認証の待機状態ではありません。');
    const counter = totpCounter(decrypt(s.totp_secret, config.DATA_ENCRYPTION_KEY), code);
    const raw = token();
    await db.transaction(async c => {
      const updated = counter === null ? { rowCount: 0 } : await c.query('UPDATE users SET totp_last_counter=$2 WHERE id=$1 AND totp_last_counter<$2', [s.user_id, counter]);
      if (!updated.rowCount) throw new HttpError(403, 'コードが無効か使用済みです。次のコードを入力してください。');
      const removed = await c.query('DELETE FROM sessions WHERE token_hash=$1 AND mfa_pending=true AND expires_at>now() RETURNING user_id', [s.token_hash]);
      if (!removed.rowCount) throw new HttpError(401, 'ログインをやり直してください。');
      await c.query("INSERT INTO sessions(token_hash,user_id,csrf_token,expires_at) VALUES($1,$2,$3,now()+$4*interval '1 hour')", [hash(raw), s.user_id, token(), config.SESSION_HOURS]);
    });
    setSession(res, raw, false); res.json({ ok: true });
  });
  app.post('/api/mfa/setup', rate('mfa-setup', 5, 300), async (req, res) => {
    if (req.session.totp_secret) throw new HttpError(409, '二段階認証は設定済みです。');
    const secret = speakeasy.generateSecret({ length: 20, name: `AZ-MIRAI:${req.session.user_id}`, issuer: 'AZ-MIRAI' });
    await db.query("UPDATE sessions SET pending_totp_secret=$2,pending_totp_expires_at=now()+interval '10 minutes' WHERE token_hash=$1", [req.session.token_hash, encrypt(secret.base32, config.DATA_ENCRYPTION_KEY)]);
    res.json({ secret: secret.base32, qrCode: await QRCode.toDataURL(secret.otpauth_url) });
  });
  app.post('/api/mfa/enable', rate('totp', 5, 300), async (req, res) => {
    const { code } = codeSchema.parse(req.body), s = req.session;
    if (!s.pending_totp_secret || s.pending_totp_expires_at < new Date()) throw new HttpError(400, '設定を最初からやり直してください。');
    const counter = totpCounter(decrypt(s.pending_totp_secret, config.DATA_ENCRYPTION_KEY), code);
    if (counter === null) throw new HttpError(403, '認証コードが無効です。');
    const raw = token();
    await db.transaction(async c => {
      const session = await c.query('SELECT token_hash FROM sessions WHERE token_hash=$1 AND expires_at>now() AND pending_totp_secret=$2 AND pending_totp_expires_at>now() FOR UPDATE', [s.token_hash, s.pending_totp_secret]);
      if (!session.rowCount) throw new HttpError(400, '二段階認証の設定が期限切れです。');
      const result = await c.query('UPDATE users SET totp_secret=$2,totp_last_counter=$3 WHERE id=$1 AND totp_secret IS NULL', [s.user_id, s.pending_totp_secret, counter]);
      if (!result.rowCount) throw new HttpError(409, '二段階認証は設定済みです。');
      await c.query('DELETE FROM sessions WHERE user_id=$1', [s.user_id]);
      await c.query('DELETE FROM extension_devices WHERE user_id=$1', [s.user_id]);
      await c.query("INSERT INTO sessions(token_hash,user_id,csrf_token,expires_at) VALUES($1,$2,$3,now()+$4*interval '1 hour')", [hash(raw), s.user_id, token(), config.SESSION_HOURS]);
      await db.audit(null, s.user_id, 'mfa.enabled', {}, c);
      for (const g of bot.guildIds()) await db.enqueue(g, c);
    });
    setSession(res, raw, false); res.json({ ok: true });
  });
  app.post('/api/mfa/disable', rate('totp', 5, 300), async (req, res) => {
    const { code } = codeSchema.parse(req.body), s = req.session;
    if (!s.totp_secret) throw new HttpError(400, '二段階認証は未設定です。');
    const counter = totpCounter(decrypt(s.totp_secret, config.DATA_ENCRYPTION_KEY), code);
    if (counter === null) throw new HttpError(403, '認証コードが無効です。');
    const raw = token();
    await db.transaction(async c => {
      const result = await c.query('UPDATE users SET totp_secret=NULL,totp_last_counter=-1 WHERE id=$1 AND totp_secret=$2 AND totp_last_counter<$3', [s.user_id, s.totp_secret, counter]);
      if (!result.rowCount) throw new HttpError(403, 'コードが使用済みです。次のコードを入力してください。');
      await c.query('DELETE FROM sessions WHERE user_id=$1', [s.user_id]);
      await c.query('DELETE FROM extension_devices WHERE user_id=$1', [s.user_id]);
      await c.query("INSERT INTO sessions(token_hash,user_id,csrf_token,expires_at) VALUES($1,$2,$3,now()+$4*interval '1 hour')", [hash(raw), s.user_id, token(), config.SESSION_HOURS]);
      await db.audit(null, s.user_id, 'mfa.disabled', {}, c);
      for (const g of bot.guildIds()) await db.enqueue(g, c);
    });
    setSession(res, raw, false); res.json({ ok: true });
  });
  app.post('/api/verify', rate('verify', 5, 300), async (req, res) => {
    const data = verificationSchema.parse(req.body);
    const birthday = data.birthday || (req.session.birthday_encrypted ? decrypt(req.session.birthday_encrypted, config.DATA_ENCRYPTION_KEY) : null);
    const years = birthday ? age(birthday) : req.session.age, language = data.language || req.session.language;
    if (years === null || years === undefined || !language || (!data.birthday && !req.session.verified_at && !req.session.birthday_encrypted)) throw new HttpError(400, '初回認証では生年月日と言語を入力してください。');
    if (years < 10) throw new HttpError(403, '生年月日の年を確認してください。10 歳未満の入力では認証を完了できません。');
    if (!await providers.captcha(data.captchaToken, req.ip)) throw new HttpError(403, '人間確認に失敗しました。もう一度試してください。');
    const risk = await providers.ipRisk(req.ip);
    await db.transaction(async c => {
      // Keep the profile; only network metadata follows audit retention. Never persist a plaintext birthday or IP.
      await c.query(`UPDATE users SET verified_at=now(),age=$2,language=$3,country=$4,vpn=$5,updated_at=now(),risk_checked_at=now(),
        initial_verified_at=coalesce(initial_verified_at,now()),initial_age=coalesce(initial_age,$2),initial_language=coalesce(initial_language,$3),
        birthday_encrypted=coalesce($6,birthday_encrypted) WHERE id=$1`, [req.session.user_id, years, language, risk.country, risk.vpn, data.birthday ? encrypt(data.birthday, config.DATA_ENCRYPTION_KEY) : null]);
      await db.audit(null, req.session.user_id, 'verification.completed', {}, c);
      for (const g of bot.guildIds()) await db.enqueue(g, c);
    });
    res.json({ ok: true, message: '認証が完了しました。サーバーの条件に合う場合、ロールが反映されます。' });
  });
  app.get('/api/guilds', async (req, res) => {
    if (bot.listGuildSnapshot) return res.json(await bot.listGuildSnapshot(req.session.user_id));
    const [guilds, index] = await Promise.all([bot.listGuilds(req.session.user_id), bot.guildIndex ? bot.guildIndex.status() : Promise.resolve(null)]);
    res.json({ guilds, index });
  });
  const guildAccess = async (req, res, next) => {
    snowflake.parse(req.params.id);
    req.settings = await db.getSettings(req.params.id);
    req.guild = await bot.authorize(req.params.id, req.session.user_id, req.settings.version === 0);
    next();
  };
  app.get('/api/guilds/:id', guildAccess, async (req, res) => {
    const guildId = req.params.id;
    const [resources, eventRows, jobRows, legacyRows] = await Promise.all([
      bot.resources(req.guild),
      db.query(`SELECT action,count(*)::int AS count FROM audit_events WHERE guild_id=$1 AND created_at>now()-interval '24 hours' GROUP BY action`, [guildId]),
      db.query('SELECT attempts,last_error,locked_until,available_at FROM role_jobs WHERE guild_id=$1', [guildId]),
      db.query('SELECT legacy_excluded_usernames FROM guild_settings WHERE guild_id=$1', [guildId])
    ]);
    const events = eventRows.rows, job = jobRows.rows[0] || null, legacy = legacyRows.rows[0]?.legacy_excluded_usernames || [];
    res.json({ guild: { id: guildId, name: req.guild.name, memberCount: req.guild.memberCount }, settings: req.settings, legacyExcludedUsernames: legacy, ...resources, events, job });
  });
  app.put('/api/guilds/:id/settings', guildAccess, async (req, res) => {
    const data = settingsSchema.parse(req.body);
    if ((data.blockVpn || data.country) && !config.IP_RISK_URL) throw new HttpError(400, '地域・VPN 制限を使用するには運営者が IP 情報サービスを設定してください。');
    if (data.antiSpam && config.ENABLE_MESSAGE_CONTENT !== 'true') throw new HttpError(400, 'スパム対策には Message Content Intent の有効化が必要です。');
    await bot.validateSettings(req.guild, data);
    res.json({ settings: await db.saveSettings(req.params.id, data, req.session.user_id, { reviewLegacy: req.get('x-legacy-exemptions-reviewed') === 'true' }), message: '設定を保存しました。ロールの反映は順次実行されます。' });
  });
  app.post('/api/guilds/:id/sync', guildAccess, rate('sync', 3, 300), async (req, res) => {
    await db.transaction(async c => { await db.enqueue(req.params.id, c); await db.audit(req.params.id, req.session.user_id, 'roles.queued', {}, c); });
    res.json({ ok: true });
  });
  app.get('/api/guilds/:id/audit', guildAccess, async (req, res) => {
    const query = z.object({ before: z.string().regex(/^\d{1,19}$/).refine(v => BigInt(v) <= 9223372036854775807n).optional(), action: z.enum(['settings.updated', 'moderation.spam', 'roles.synced', 'roles.failed', 'roles.queued', 'migration.imported', 'blacklist.removed']).optional() }).parse(req.query);
    const rows = (await db.query(`SELECT id::text,guild_id,actor_id,action,details,created_at FROM audit_events
      WHERE guild_id=$1 AND ($2::bigint IS NULL OR audit_events.id<$2) AND ($3::text IS NULL OR action=$3) ORDER BY audit_events.id DESC LIMIT 26`, [req.params.id, query.before || null, query.action || null])).rows;
    res.json({ events: rows.slice(0, 25), next: rows.length > 25 ? rows[24].id : null });
  });
  app.use('/api/admin', createAdminRouter({ config, db, bot }));
  app.use('/api', (req, res) => res.status(404).json({ error: 'API が見つかりません。' }));
  app.use('/admin', async (req, res) => {
    res.set('Cache-Control', 'no-store');
    const session = await db.getSession(cookies(req)[sessionName]);
    if (!session) return res.redirect('/auth/discord');
    if (!isOwner(config, session)) throw new HttpError(403, '全体管理は運営者専用です。');
    res.sendFile(path.join(__dirname, 'admin.html'));
  });
  app.get(['/setting', '/setting/', '/setting/server', '/setting/server/', '/profile', '/profile/', '/auth', '/auth/'], (req, res) => res.redirect('/dashboard/'));
  const landing = fs.readFileSync(path.join(__dirname, '../public/index.html'), 'utf8');
  app.get('/', async (req, res) => {
    res.set('Cache-Control', 'no-store'); res.vary('Cookie');
    const raw = cookies(req)[sessionName];
    const session = raw ? await db.getSession(raw) : null;
    const href = session ? '/dashboard/' : '/auth/discord';
    const label = session ? (session.mfa_pending ? 'ログインを完了する' : 'ダッシュボードを開く') : 'Discord でログイン';
    res.type('html').send(landing.replace(/<a id="home-entry"[^>]*>.*?<\/a>/, `<a id="home-entry" class="button primary large" href="${href}">${label} <span aria-hidden="true">→</span></a>`));
  });
  app.use(express.static(path.join(__dirname, '../public'), { dotfiles: 'deny', index: 'index.html', maxAge: 0 }));
  app.use((req, res) => res.status(404).type('html').send('<!doctype html><html lang="ja"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>ページが見つかりません | AZ-MIRAI</title><link rel="stylesheet" href="/assets/app.css"><main class="landing"><h1>ページが見つかりません</h1><p>アドレスを確認するか、トップページから開き直してください。</p><a class="button primary" href="/">トップへ戻る</a></main></html>'));
  app.use((err, req, res, next) => {
    if (res.headersSent) return next(err);
    const status = err instanceof ZodError ? 400 : err.status || (err.type === 'entity.too.large' ? 413 : 500);
    const message = err instanceof ZodError || err.type === 'entity.parse.failed' ? '入力内容を確認してください。' : err.type === 'entity.too.large' ? '送信内容が大きすぎます。' : status < 500 && err.message ? err.message : '処理に失敗しました。時間をおいて再試行してください。';
    if (status >= 500) console.error(JSON.stringify({ requestId: req.requestId, status, event: 'request.failed' }));
    const result = { error: message, requestId: req.requestId };
    if (Number.isFinite(err.retryAfter)) {
      const seconds = Math.max(1, Math.ceil(err.retryAfter));
      res.set('Retry-After', String(seconds));
      result.retryAfter = seconds;
    }
    if (err instanceof ZodError) result.fields = err.issues.map(i => ({ field: i.path.join('.'), message: i.message }));
    if (req.path.startsWith('/api')) res.status(status).json(result);
    else res.status(status).type('html').send(`<!doctype html><html lang="ja"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>AZ-MIRAI</title><link rel="stylesheet" href="/assets/app.css"><main class="landing"><h1>${status === 403 ? 'アクセスできません' : '操作を完了できませんでした'}</h1><p>${status === 403 ? 'この画面を開く権限がないか、二段階認証が完了していません。ダッシュボードでログイン状態を確認してください。' : 'ログインをやり直すか、時間をおいて再試行してください。'}</p><a class="button primary" href="/dashboard/">ダッシュボードへ戻る</a></main></html>`);
  });
  return app;
}
module.exports = { createApp };
