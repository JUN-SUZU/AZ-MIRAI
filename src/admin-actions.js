'use strict';
const { z } = require('zod');
const { snowflake } = require('./validation');
const { token, hash, HttpError } = require('./security');
const { confirmAdminMfa } = require('./admin-auth');
const actionNames = { 'user.delete': 'ユーザー登録情報を削除', 'server.delete': 'サーバー設定を削除', 'blacklist.delete': 'ブラックリストを解除', 'server.leave': 'BOT をサーバーから脱退' };

function mountAdminActions(router, { config, db, bot }) {
  const prepareSchema = z.object({ action: z.enum(Object.keys(actionNames)), targetId: snowflake }).strict();
  const executeSchema = z.object({ token: z.string().regex(/^[\w-]{43}$/), confirmationId: snowflake, reason: z.string().trim().min(1, '操作の理由を入力してください').max(500), code: z.string().regex(/^\d{6}$/).optional() }).strict();
  router.use('/actions', async (req, res, next) => {
    if (req.method === 'POST') {
      const limit = await db.consumeRateLimit(`admin-actions:${req.session.user_id}`, 20, 60);
      if (!limit.allowed) { const error = new HttpError(429, '管理操作が多すぎます。時間をおいて再試行してください。'); error.retryAfter = limit.retryAfter; throw error; }
    }
    next();
  });
  async function describe(action, id, client = db, lock = false) {
    const suffix = lock ? ' FOR UPDATE' : '';
    let data, label, impact;
    if (action === 'user.delete') {
      if (id === config.SUPER_ADMIN_USER_ID) throw new HttpError(400, '全体管理者本人の登録情報はこの画面から削除できません。');
      data = (await client.query('SELECT * FROM users WHERE id=$1' + suffix, [id])).rows[0];
      if (!data) throw new HttpError(404, '対象のユーザー登録がありません。');
      label = data.display_name || data.username;
      impact = 'DB のアカウント・初回認証情報・暗号化した生年月日・二段階認証・全ログインセッションを削除します。対象者は再ログイン・再登録が必要です。認証条件によるロールは順次再確認します。サーバーごとの認証免除、ブラックリスト、監査ログ、元の JSON とバックアップは残ります。';
    } else if (action === 'blacklist.delete') {
      data = (await client.query('SELECT * FROM blacklist WHERE user_id=$1' + suffix, [id])).rows[0];
      if (!data) throw new HttpError(404, '対象のブラックリスト登録がありません。');
      label = id; impact = 'この ID のブラックリスト登録を削除し、ロールの再同期を予約します。ほかの認証条件は引き続き適用されます。過去の監査ログは残ります。';
    } else {
      if (!bot.isReady()) throw new HttpError(503, 'BOT の接続を確認してから操作してください。');
      const connected = bot.guildIds().includes(id);
      const settings = (await client.query('SELECT * FROM guild_settings WHERE guild_id=$1' + suffix, [id])).rows[0] || null;
      if (action === 'server.delete' && connected) throw new HttpError(409, 'サーバー設定を削除する前に BOT を脱退させてください。');
      if (action === 'server.delete' && !settings) throw new HttpError(404, '対象のサーバー設定がありません。');
      if (action === 'server.leave' && !connected) throw new HttpError(409, 'BOT はこのサーバーに参加していません。');
      const job = (await client.query('SELECT locked_until FROM role_jobs WHERE guild_id=$1' + suffix, [id])).rows[0];
      if (job?.locked_until > new Date()) throw new HttpError(409, 'ロール同期が進行中です。完了後に再試行してください。');
      data = { settings, connected };
      label = bot.client?.guilds.cache.get(id)?.name || id;
      impact = action === 'server.leave' ? 'BOT がこのサーバーから退出します。保存済みのサーバー設定は残して保護を停止し、待機中の同期を取り消します。既に付与した Discord のロールは残り、以後の認証・スパム検出・ロール更新は停止します。再参加には招待が必要です。' : 'このサーバーの設定・旧免除リスト・管理対象ロールの情報・待機中の同期を DB から削除します。メンバーの登録情報、ブラックリスト、監査ログ、元の JSON とバックアップは残ります。Discord のロールは変更しません。';
    }
    return { fingerprint: hash(JSON.stringify(data)), label, impact };
  }
  router.get('/operations', async (req, res) => {
    const rows = (await db.query("SELECT id::text,action,target_id,status,reason,created_at,finished_at FROM admin_operations WHERE status<>'pending' ORDER BY id DESC LIMIT 20")).rows;
    res.json({ rows });
  });
  router.post('/actions/prepare', async (req, res) => {
    const { action, targetId } = prepareSchema.parse(req.body);
    const description = await describe(action, targetId);
    const raw = token();
    const operation = (await db.query("INSERT INTO admin_operations(token_hash,session_hash,actor_id,action,target_id,fingerprint,expires_at) VALUES($1,$2,$3,$4,$5,$6,now()+interval '5 minutes') RETURNING expires_at", [hash(raw), req.session.token_hash, req.session.user_id, action, targetId, description.fingerprint])).rows[0];
    res.json({ token: raw, action, title: actionNames[action], targetId, label: description.label, impact: description.impact, expiresAt: operation.expires_at, requiresMfa: !!req.session.totp_secret });
  });
  router.post('/actions/execute', async (req, res) => {
    const input = executeSchema.parse(req.body);
    const candidate = (await db.query('SELECT action,target_id FROM admin_operations WHERE token_hash=$1 AND actor_id=$2 AND session_hash=$3', [hash(input.token), req.session.user_id, req.session.token_hash])).rows[0];
    if (!candidate) throw new HttpError(409, '確認操作が見つかりません。対象を選び直してください。');
    const run = async () => {
      const operation = await db.transaction(async client => {
        const row = (await client.query("SELECT * FROM admin_operations WHERE token_hash=$1 AND actor_id=$2 AND session_hash=$3 AND status='pending' AND expires_at>clock_timestamp() FOR UPDATE", [hash(input.token), req.session.user_id, req.session.token_hash])).rows[0];
        if (!row) throw new HttpError(409, '確認の有効期限が切れたか、既に実行済みです。対象を選び直してください。');
        if (row.target_id !== input.confirmationId) throw new HttpError(400, '確認用 ID が対象と一致しません。');
        const current = await describe(row.action, row.target_id, client, true);
        if (current.fingerprint !== row.fingerprint) throw new HttpError(409, '確認後に対象のデータが変更されました。対象を選び直して確認してください。');
        await confirmAdminMfa(client, config, req.session, input.code);
        await client.query("UPDATE admin_operations SET status='running',reason=$2 WHERE id=$1", [row.id, input.reason]);
        await db.audit(row.action.startsWith('server.') ? row.target_id : null, req.session.user_id, 'admin.operation.started', { operationId: String(row.id), action: row.action, targetId: row.target_id, reason: input.reason }, client);
        return row;
      });
      let externalCompleted = false;
      try {
        if (operation.action === 'server.leave') { await bot.leaveGuild(operation.target_id); externalCompleted = true; }
        await db.transaction(async client => {
          if (operation.action !== 'server.leave') {
            const current = await describe(operation.action, operation.target_id, client, true);
            if (current.fingerprint !== operation.fingerprint) throw new HttpError(409, '実行前に対象のデータが変更されました。対象を選び直してください。');
          }
          if (operation.action === 'user.delete') {
            await client.query('UPDATE guild_settings SET updated_by=NULL WHERE updated_by=$1', [operation.target_id]);
            const deleted = await client.query('DELETE FROM users WHERE id=$1 RETURNING id', [operation.target_id]);
            if (!deleted.rowCount) throw new HttpError(409, '対象のユーザー登録が変更されました。');
          } else if (operation.action === 'blacklist.delete') {
            const deleted = await client.query('DELETE FROM blacklist WHERE user_id=$1 RETURNING user_id', [operation.target_id]);
            if (!deleted.rowCount) throw new HttpError(409, '対象のブラックリスト登録が変更されました。');
          } else if (operation.action === 'server.delete') {
            if (bot.guildIds().includes(operation.target_id)) throw new HttpError(409, 'BOT が再参加したため削除を中止しました。');
            await client.query('DELETE FROM guild_settings WHERE guild_id=$1', [operation.target_id]);
            await client.query('DELETE FROM role_jobs WHERE guild_id=$1', [operation.target_id]);
          } else {
            await client.query("UPDATE guild_settings SET settings=jsonb_set(settings,'{enabled}','false'::jsonb),version=version+1,updated_by=$2,updated_at=now() WHERE guild_id=$1", [operation.target_id, req.session.user_id]);
            await client.query('DELETE FROM role_jobs WHERE guild_id=$1', [operation.target_id]);
          }
          if (['user.delete', 'blacklist.delete'].includes(operation.action)) for (const id of bot.guildIds()) await db.enqueue(id, client);
          await client.query("UPDATE admin_operations SET status='succeeded',finished_at=now() WHERE id=$1", [operation.id]);
          await db.audit(operation.action.startsWith('server.') ? operation.target_id : null, req.session.user_id, `admin.${operation.action}`, { operationId: String(operation.id), targetId: operation.target_id, reason: input.reason }, client);
        });
      } catch (error) {
        const uncertain = externalCompleted || operation.action === 'server.leave';
        await db.transaction(async client => {
          await client.query('UPDATE admin_operations SET status=$2,finished_at=now() WHERE id=$1', [operation.id, uncertain ? 'uncertain' : 'failed']);
          await db.audit(null, req.session.user_id, 'admin.operation.failed', { operationId: String(operation.id), action: operation.action, targetId: operation.target_id, uncertain }, client);
        });
        if (uncertain) throw new HttpError(503, '脱退結果を確定できません。Discord 側の BOT 参加状態と操作履歴を確認してください。保存データの削除は実行していません。');
        throw error;
      }
      res.json({ message: `${actionNames[operation.action]}を実行しました。`, operationId: String(operation.id) });
    };
    if (candidate.action.startsWith('server.')) await bot.withGuildMaintenance(candidate.target_id, run);
    else await run();
  });
}
module.exports = { mountAdminActions };
