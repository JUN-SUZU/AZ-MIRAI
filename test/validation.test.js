'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { defaultSettings, settingsSchema, age, eligibility } = require('../src/validation');
const { userId, roleId, config } = require('./helpers');
const { prepareLegacy } = require('../scripts/import-legacy');
const { birthdayGuidance } = require('../public/assets/birthday');
const { decrypt } = require('../src/security');
test('settings reject unknown properties, role-less enabling, duplicate exemptions and unsafe ages', () => {
  const s = defaultSettings(); assert.ok(settingsSchema.safeParse(s).success);
  for (const data of [{ ...s, userID: userId }, { ...s, enabled: true }, { ...s, minAge: 12 }, { ...s, minAge: '13' }, { ...s, excludedUserIds: [userId, userId] }, { ...s, roleId: "'; DROP TABLE users; --" }, { ...s, notifyOwner: false }]) assert.equal(settingsSchema.safeParse(data).success, false);
  assert.ok(settingsSchema.safeParse({ ...s, enabled: true, roleId }).success);
});
test('birthday rejects impossible dates and computes the 13th-birthday boundary in UTC', () => {
  const now = new Date('2026-10-07T00:00:00Z');
  assert.equal(age('2013-10-07', now), 13); assert.equal(age('2013-10-08', now), 12);
  for (const invalid of ['2026-02-30', '2027-01-01', 'not-a-date', '1800-01-01', '2026-2-3']) assert.equal(age(invalid, now), null);
});
test('MIRAI birthday guidance covers 0–9 and permits submission at 10–12 without bypassing role age', () => {
  const now = new Date('2026-10-08T12:00:00Z');
  for (const [date, phrase] of [['2026-10-08', 'キーボード食べないでね'], ['2024-10-08', '魔法の数字'], ['2021-10-08', '本当の日'], ['2016-10-09', '本当の日']]) {
    const result = birthdayGuidance(date, now); assert.equal(result.valid, false); assert.ok(result.message.includes(phrase)); assert.ok(result.message.includes('生まれた年'));
  }
  for (const date of ['2016-10-08', '2015-10-08', '2014-10-08']) {
    const result = birthdayGuidance(date, now); assert.equal(result.valid, true); assert.match(result.message, /送信できます/);
    assert.equal(eligibility({ id: userId, verified_at: now, age: result.age }, defaultSettings(), false, now).reason, 'age');
  }
  assert.equal(birthdayGuidance('2013-10-08', now).message, '');
  assert.equal(birthdayGuidance('', now).message, ''); assert.equal(birthdayGuidance('2026-02-30', now).valid, false);
});
test('eligibility requires fresh verification and fails closed for unknown network data', () => {
  const now = new Date('2026-10-07'), s = defaultSettings(), u = { id: userId, verified_at: now, age: 20, vpn: false };
  assert.ok(eligibility(u, s, false, now).allowed);
  assert.equal(eligibility({ ...u, verified_at: null }, s, false, now).reason, 'unverified');
  assert.equal(eligibility({ ...u, verified_at: '2026-08-01' }, s, false, now).reason, 'unverified');
  assert.equal(eligibility({ ...u, age: null }, s, false, now).reason, 'age');
  assert.equal(eligibility(u, s, true, now).reason, 'blacklist');
  assert.equal(eligibility({ ...u, vpn: null }, { ...s, blockVpn: true }, false, now).reason, 'vpn');
  assert.equal(eligibility(u, { ...s, country: 'JP' }, false, now).reason, 'country');
  assert.equal(eligibility(u, { ...s, requireMfa: true }, false, now).reason, 'mfa');
  assert.ok(eligibility({ id: userId }, { ...s, excludedUserIds: [userId] }, true, now).allowed);
});
test('legacy import preserves TOTP, disables protection and maps usernames to immutable IDs', () => {
  const key = config().DATA_ENCRYPTION_KEY;
  const profile = prepareLegacy({ account: { [userId]: { username: 'legacy', birthday: '2000-01-01', lang: 'ja', authDate: 'original display date' } }, server: {}, blacklist: {} }, key).users[0];
  assert.equal(decrypt(profile.birthdayEncrypted, key), '2000-01-01'); assert.equal(profile.language, 'ja'); assert.equal(profile.birthday, undefined); assert.equal(profile.legacyAuthDate, 'original display date');
  const prepared = prepareLegacy({ account: { [userId]: { username: 'legacy', sessions: { insecure: true }, email: 'private@example.com', tfa: { app: { enabled: true, secret: 'JBSWY3DPEHPK3PXP' } } } }, server: { '234567890123456789': { role: roleId, excluded: ['legacy'] } }, blacklist: {} }, config().DATA_ENCRYPTION_KEY);
  assert.equal(prepared.settings[0].settings.enabled, false);
  assert.deepEqual(prepared.settings[0].settings.excludedUserIds, [userId]);
  assert.ok(prepared.users[0].totp); assert.equal(prepared.users[0].email, undefined); assert.equal(prepared.users[0].sessions, undefined);
  const unresolved = prepareLegacy({ account: {}, server: { '234567890123456789': { excluded: ['missing'] } }, blacklist: {} }, config().DATA_ENCRYPTION_KEY);
  assert.deepEqual(unresolved.settings[0].unresolved, ['missing']);
  assert.deepEqual(unresolved.settings[0].settings.excludedUserIds, []);
});
