'use strict';
const { z } = require('zod');
const { snowflake } = require('./validation');
const { token, hash, HttpError } = require('./security');
const { confirmAdminMfa } = require('./admin-auth');
const broadcastId = z.string().regex(/^\d{1,19}$/).refine(value => BigInt(value) <= 9223372036854775807n);
const prepareSchema = z.object({ scope: z.enum(['selected','all']), content: z.string().trim().min(1, '本文を入力してください').max(1800, '本文は 1800 文字以内にしてください'), guildIds: z.array(snowflake).max(250).default([]) }).strict().superRefine((v, ctx) => {
  if ((v.scope === 'selected' && !v.guildIds.length) || (v.scope === 'all' && v.guildIds.length)) ctx.addIssue({ code: 'custom', path: ['guildIds'], message: '送信先の選択を確認してください' });
  if (new Set(v.guildIds).size !== v.guildIds.length) ctx.addIssue({ code: 'custom', path: ['guildIds'], message: '同じサーバーを重複選択できません' });
});
function mountAdminBroadcasts(router, { config, db, bot }) {
  const rate = (label, maximum, seconds) => async (req, res, next) => {
    const limit = await db.consumeRateLimit(`admin-broadcast:${label}:${req.session.user_id}`, maximum, seconds);
    if (!limit.allowed) { const error = new HttpError(429, '全体連絡の操作が多すぎます。時間をおいて再試行してください。'); error.retryAfter = limit.retryAfter; throw error; }
    next();
  };
  async function targets(ids) {
    if (!bot.isReady()) throw new HttpError(503, 'BOT の接続を確認してから送信してください。');
    const connected = bot.guildIds();
    if (ids.some(id => !connected.includes(id))) throw new HttpError(409, 'BOT が参加していないサーバーが含まれています。送信先を更新してください。');
    const rows = (await db.query('SELECT guild_id,settings FROM guild_settings WHERE guild_id=ANY($1::text[])', [ids])).rows;
    const settings = new Map(rows.map(row => [row.guild_id, row.settings]));
    return [...ids].sort().map(id => ({ guildId: id, name: bot.client?.guilds.cache.get(id)?.name || id, channelId: settings.get(id)?.notifyOwner === false ? settings.get(id).notificationChannelId || null : null }));
  }
  router.get('/broadcasts/targets', async (req, res) => res.json({ targets: await targets(bot.guildIds()) }));
  router.get('/broadcasts', async (req, res) => {
    const rows = (await db.query(`SELECT b.id::text,b.scope,b.content,b.created_at,b.queued_at,b.finished_at,b.status,
      count(r.guild_id)::int AS total,count(*) FILTER(WHERE r.status='sent')::int AS sent,
      count(*) FILTER(WHERE r.status='failed')::int AS failed,count(*) FILTER(WHERE r.status='uncertain')::int AS uncertain,
      count(*) FILTER(WHERE r.status='skipped')::int AS skipped,count(*) FILTER(WHERE r.status IN ('pending','sending'))::int AS remaining
      FROM admin_broadcasts b LEFT JOIN admin_broadcast_recipients r ON r.broadcast_id=b.id WHERE b.status<>'draft' GROUP BY b.id ORDER BY b.id DESC LIMIT 10`)).rows;
    res.json({ rows });
  });
  router.get('/broadcasts/:id', async (req, res) => {
    const id = broadcastId.parse(req.params.id);
    const broadcast = (await db.query("SELECT id::text,scope,content,status,created_at,queued_at,finished_at FROM admin_broadcasts WHERE id=$1 AND status<>'draft'", [id])).rows[0];
    if (!broadcast) throw new HttpError(404, '配信履歴が見つかりません。');
    const recipients = (await db.query('SELECT guild_id,guild_name,channel_id,status,route,destination_id,message_id,result_code,finished_at FROM admin_broadcast_recipients WHERE broadcast_id=$1 ORDER BY guild_id', [id])).rows;
    res.json({ broadcast, recipients });
  });
  router.post('/broadcasts/prepare', rate('prepare', 10, 60), async (req, res) => {
    const input = prepareSchema.parse(req.body);
    const recipients = await targets(input.scope === 'all' ? bot.guildIds() : input.guildIds);
    if (!recipients.length) throw new HttpError(400, '送信できる参加サーバーがありません。');
    const raw = token();
    const row = (await db.query("INSERT INTO admin_broadcasts(token_hash,session_hash,actor_id,scope,content,targets,expires_at) VALUES($1,$2,$3,$4,$5,$6,now()+interval '5 minutes') RETURNING expires_at", [hash(raw), req.session.token_hash, req.session.user_id, input.scope, input.content, JSON.stringify(recipients)])).rows[0];
    res.json({ token: raw, scope: input.scope, content: input.content, targets: recipients, expiresAt: row.expires_at, requiresMfa: !!req.session.totp_secret });
  });
  router.post('/broadcasts/send', rate('send', 3, 300), async (req, res) => {
    const input = z.object({ token: z.string().regex(/^[\w-]{43}$/), confirmationCount: z.number().int().positive(), code: z.string().regex(/^\d{6}$/).optional() }).strict().parse(req.body);
    const id = await db.transaction(async client => {
      const draft = (await client.query("SELECT * FROM admin_broadcasts WHERE token_hash=$1 AND actor_id=$2 AND session_hash=$3 AND status='draft' AND expires_at>clock_timestamp() FOR UPDATE", [hash(input.token), req.session.user_id, req.session.token_hash])).rows[0];
      if (!draft) throw new HttpError(409, '確認が期限切れか、既に送信を受け付けています。配信履歴を確認してください。');
      if (draft.targets.length !== input.confirmationCount) throw new HttpError(400, '確認した送信先件数が一致しません。');
      const current = await targets(draft.scope === 'all' ? bot.guildIds() : draft.targets.map(target => target.guildId));
      const routing = items => JSON.stringify(items.map(item => [item.guildId, item.channelId]));
      if (routing(current) !== routing(draft.targets)) throw new HttpError(409, '確認後に参加サーバーまたは通知先が変わりました。送信先を選び直してください。');
      await confirmAdminMfa(client, config, req.session, input.code);
      await client.query(`INSERT INTO admin_broadcast_recipients(broadcast_id,guild_id,guild_name,channel_id)
        SELECT $1,t->>'guildId',t->>'name',t->>'channelId' FROM jsonb_array_elements($2::jsonb) t`, [draft.id, JSON.stringify(draft.targets)]);
      await client.query("UPDATE admin_broadcasts SET status='queued',queued_at=now() WHERE id=$1", [draft.id]);
      await db.audit(null, req.session.user_id, 'admin.broadcast.queued', { broadcastId: String(draft.id), scope: draft.scope, count: draft.targets.length, contentHash: hash(draft.content) }, client);
      return String(draft.id);
    });
    res.status(202).json({ id, message: '全体連絡を受け付けました。サーバーごとに順次送信します。' });
  });
}
module.exports = { mountAdminBroadcasts };
