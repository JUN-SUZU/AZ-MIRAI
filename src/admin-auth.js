'use strict';
const { decrypt, totpCounter, HttpError } = require('./security');
async function confirmAdminMfa(client, config, session, code) {
  const owner = (await client.query('SELECT totp_secret,totp_last_counter FROM users WHERE id=$1 FOR UPDATE', [session.user_id])).rows[0];
  if (!owner) throw new HttpError(401, 'ログインし直してください。');
  if (!owner.totp_secret) return;
  const counter = totpCounter(decrypt(owner.totp_secret, config.DATA_ENCRYPTION_KEY), code || '');
  if (counter === null || BigInt(counter) <= BigInt(owner.totp_last_counter)) throw new HttpError(403, '新しい二段階認証コードを入力してください。');
  await client.query('UPDATE users SET totp_last_counter=$2 WHERE id=$1', [session.user_id, counter]);
}
module.exports = { confirmAdminMfa };
