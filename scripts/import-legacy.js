'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');
const { z } = require('zod');
const { encrypt } = require('../src/security');
const { defaultSettings, snowflake, settingsSchema } = require('../src/validation');
const { prepareProfile } = require('./backfill-profiles');
function object(value, name) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`${name} は ID をキーにした JSON オブジェクトが必要です`);
  return value;
}
function prepareLegacy(data, key) {
  const accounts = object(data.account, 'account.json'), servers = object(data.server, 'server.json'), blacklist = object(data.blacklist, 'blacklist.json');
  const users = Object.entries(accounts).map(([id, value]) => {
    snowflake.parse(id);
    const a = object(value, 'account entry');
    const username = z.string().min(1).max(100).parse(a.username);
    const secret = a.tfa?.app?.enabled ? z.string().regex(/^[A-Z2-7]+=*$/).parse(a.tfa.app.secret) : null;
    return { id, username, displayName: typeof a.globalName === 'string' ? a.globalName : null, totp: secret ? encrypt(secret, key) : null, ...(prepareProfile(a, key) || {}) };
  });
  const settings = Object.entries(servers).map(([id, value]) => {
    snowflake.parse(id); const s = object(value, 'server entry');
    const unresolved = [];
    const excluded = (s.excluded || []).flatMap(name => {
      if (typeof name !== 'string' || name.length > 100) throw new Error('認証免除リストに不正な値があります');
      if (/^\d{17,20}$/.test(name)) return name;
      const matches = users.filter(u => u.username === name);
      if (matches.length !== 1) { unresolved.push(name); return []; }
      return matches[0].id;
    });
    const candidate = { ...defaultSettings(), roleId: s.role || null, notificationChannelId: s.channel || null,
      notifyOwner: s.notice !== false, blockBlacklist: s.danger !== false, blockVpn: s.vpn !== false,
      requireMfa: !!s.tfa, antiSpam: !!s.danger, country: s.country || null, language: s.lang || null,
      excludedUserIds: [...new Set(excluded)] };
    const validated = settingsSchema.parse(candidate);
    delete validated.version;
    return { id, settings: validated, unresolved: [...new Set(unresolved)] };
  });
  const blocked = Object.entries(blacklist).filter(([, value]) => value.count > 0).map(([id, value]) => { snowflake.parse(id); return { id, count: z.number().int().positive().max(2147483647).parse(value.count) }; });
  return { users, settings, blocked };
}
async function importLegacy(db, prepared) {
  return db.transaction(async c => {
    await c.query('SELECT pg_advisory_xact_lock(81432018)');
    for (const u of prepared.users) await c.query('INSERT INTO users(id,username,display_name,totp_secret,age,language,birthday_encrypted,legacy_auth_date) VALUES($1,$2,$3,$4,$5,$6,$7,$8)', [u.id, u.username, u.displayName, u.totp, u.age ?? null, u.language || null, u.birthdayEncrypted || null, u.legacyAuthDate || null]);
    for (const s of prepared.settings) {
      await c.query('INSERT INTO guild_settings(guild_id,settings,managed_role_ids,legacy_excluded_usernames) VALUES($1,$2,$3,$4)', [s.id, s.settings, '[]', JSON.stringify(s.unresolved || [])]);
      await db.audit(s.id, null, 'migration.imported', { enabled: false, unresolvedExemptions: s.unresolved?.length || 0 }, c);
    }
    for (const b of prepared.blocked) await c.query("INSERT INTO blacklist(user_id,count,reason) VALUES($1,$2,'Imported from MIRAI')", [b.id, b.count]);
  });
}
async function main() {
  const args = process.argv.slice(2), directory = args.find(v => !v.startsWith('--'));
  if (!directory || args.some(v => v.startsWith('--') && v !== '--apply')) throw new Error('使い方: npm run db:import -- /path/to/MIRAI/data [--apply]');
  const { loadConfig } = require('../src/config');
  const config = loadConfig();
  const data = {};
  for (const kind of ['account', 'server', 'blacklist']) data[kind] = JSON.parse(await fs.readFile(path.resolve(directory, `${kind}.json`), 'utf8'));
  const prepared = prepareLegacy(data, config.DATA_ENCRYPTION_KEY);
  console.log(`移行対象: アカウント ${prepared.users.length}, サーバー ${prepared.settings.length}, ブラックリスト ${prepared.blocked.length}`);
  console.log(`未解決の免除ユーザー名: ${prepared.settings.reduce((n, s) => n + s.unresolved.length, 0)} 件。名前を DB に保留保存し、管理画面で確認するまで保護の有効化を制限します。`);
  if (!args.includes('--apply')) { console.log('検証のみ完了。--apply を指定すると移行します。旧セッションは移行せず、保護設定は停止状態で取り込みます。'); return; }
  const Database = require('../src/database'), { migrate } = require('./migrate');
  const db = new Database(config);
  try { await migrate(db); await importLegacy(db, prepared); console.log('移行完了。Discord で再ログイン・再認証し、管理画面で設定を確認して保護を有効にしてください。'); }
  finally { await db.close(); }
}
if (require.main === module) main().catch(e => {
  // No file contents, user data, credentials or query values in CLI errors.
  console.error(e instanceof z.ZodError ? '移行データの形式が不正です。ID・設定・二段階認証秘密鍵を確認してください。' : e.code ? '移行に失敗しました。既存 ID との競合またはデータベース接続を確認してください。変更はロールバックされました。' : e.message);
  process.exitCode = 1;
});
module.exports = { prepareLegacy, importLegacy };
