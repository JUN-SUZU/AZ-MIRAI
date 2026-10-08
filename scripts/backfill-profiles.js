'use strict';
const fs = require('node:fs/promises');
const { age } = require('../src/validation');
const { encrypt } = require('../src/security');
function prepareProfile(value, key) {
  if (!value || age(value.birthday) === null || age(value.birthday) < 10 || !/^[a-z]{2,3}(?:-[A-Z]{2})?$/.test(value.lang || '')) return null;
  return { age: age(value.birthday), language: value.lang, birthdayEncrypted: encrypt(value.birthday, key), legacyAuthDate: typeof value.authDate === 'string' ? value.authDate.slice(0, 100) : null };
}
async function backfillProfiles(db, accounts, key, apply = false) {
  if (!accounts || typeof accounts !== 'object' || Array.isArray(accounts)) throw new Error('Invalid account data');
  const profiles = Object.entries(accounts).filter(([id]) => /^\d{17,20}$/.test(id)).map(([id, value]) => [id, prepareProfile(value, key)]).filter(([, value]) => value);
  if (!apply) return { validProfiles: profiles.length, skipped: Object.keys(accounts).length - profiles.length, applied: false };
  let imported = 0;
  await db.transaction(async client => {
    for (const [id, value] of profiles) {
      const result = await client.query(`UPDATE users SET age=$2,language=$3,birthday_encrypted=$4,legacy_auth_date=$5
        WHERE id=$1 AND birthday_encrypted IS NULL AND verified_at IS NULL AND age IS NULL AND language IS NULL`, [id, value.age, value.language, value.birthdayEncrypted, value.legacyAuthDate]);
      imported += result.rowCount;
    }
    if (imported) await db.audit(null, null, 'migration.profiles', { imported }, client);
  });
  return { validProfiles: profiles.length, imported, skipped: Object.keys(accounts).length - profiles.length, applied: true };
}
if (require.main === module) {
  const { loadConfig } = require('../src/config'); const Database = require('../src/database');
  const c = loadConfig(), db = new Database(c);
  (async () => {
    const file = process.argv[2]; if (!file) throw new Error('Account file required');
    const result = await backfillProfiles(db, JSON.parse(await fs.readFile(file, 'utf8')), c.DATA_ENCRYPTION_KEY, process.argv.includes('--apply'));
    console.log(JSON.stringify(result));
  })().catch(() => { console.error('登録情報の引き継ぎに失敗しました。ファイル、DB 接続、暗号化鍵を確認してください。'); process.exitCode = 1; }).finally(() => db.close());
}
module.exports = { backfillProfiles, prepareProfile };
