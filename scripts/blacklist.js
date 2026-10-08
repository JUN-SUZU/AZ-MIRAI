'use strict';
const { loadConfig } = require('../src/config');
const Database = require('../src/database');
const { snowflake } = require('../src/validation');
async function main() {
  const [command, userId, ...rest] = process.argv.slice(2);
  snowflake.parse(userId);
  if (!['inspect', 'remove'].includes(command)) throw new Error('Usage: npm run blacklist -- inspect|remove USER_ID [reason]');
  const db = new Database(loadConfig());
  try {
    if (command === 'inspect') {
      const rows = (await db.query('SELECT user_id,count,reason,source_guild_id,updated_at FROM blacklist WHERE user_id=$1', [userId])).rows;
      console.log(JSON.stringify(rows, null, 2)); return;
    }
    const reason = rest.join(' ').trim();
    if (!reason || reason.length > 500) throw new Error('削除理由を 1〜500 文字で指定してください。');
    await db.transaction(async c => {
      const result = await c.query('DELETE FROM blacklist WHERE user_id=$1 RETURNING source_guild_id', [userId]);
      if (!result.rowCount) throw new Error('対象の登録がありません。');
      await db.audit(result.rows[0].source_guild_id, null, 'blacklist.removed', { userId, reason }, c);
      for (const g of (await c.query('SELECT guild_id FROM guild_settings')).rows) await db.enqueue(g.guild_id, c);
    });
    console.log('ブラックリストの登録を削除し、ロール再同期を予約しました。');
  } finally { await db.close(); }
}
main().catch(() => { console.error('操作に失敗しました。コマンド、ID、削除理由、DB 接続を確認してください。'); process.exitCode = 1; });
