'use strict';
const { z } = require('zod');
const { birthdayAge: age } = require('../public/assets/birthday');
const snowflake = z.string().regex(/^\d{17,20}$/, 'Discord ID を入力してください');
const settingsSchema = z.object({
  version: z.number().int().nonnegative(),
  enabled: z.boolean(), roleId: snowflake.nullable(),
  notificationChannelId: snowflake.nullable(), notifyOwner: z.boolean(),
  blockBlacklist: z.boolean(), blockVpn: z.boolean(), requireMfa: z.boolean(),
  antiSpam: z.boolean(), minAge: z.number().int().min(13).max(99),
  country: z.string().regex(/^[A-Z]{2}$/).nullable(),
  language: z.string().regex(/^[a-z]{2,3}(?:-[A-Z]{2})?$/).nullable(),
  excludedUserIds: z.array(snowflake).max(100).refine(a => new Set(a).size === a.length, '重複する ID があります')
}).strict().superRefine((v, ctx) => {
  if (v.enabled && !v.roleId) ctx.addIssue({ code: 'custom', path: ['roleId'], message: '保護を有効にするには認証ロールが必要です' });
  if (!v.notifyOwner && !v.notificationChannelId) ctx.addIssue({ code: 'custom', path: ['notificationChannelId'], message: '通知チャンネルを選択してください' });
});
const defaultSettings = () => ({ version: 0, enabled: false, roleId: null, notificationChannelId: null, notifyOwner: true, blockBlacklist: true, blockVpn: false, requireMfa: false, antiSpam: false, minAge: 13, country: null, language: null, excludedUserIds: [] });
const verificationSchema = z.object({ birthday: z.string().refine(v => age(v) !== null, '有効な生年月日を入力してください').optional(), language: z.string().regex(/^[a-z]{2,3}(?:-[A-Z]{2})?$/).optional(), captchaToken: z.string().min(1).max(2048) }).strict().superRefine((v, ctx) => {
  if ((v.birthday === undefined) !== (v.language === undefined)) ctx.addIssue({ code: 'custom', path: ['birthday'], message: '登録情報を変更するときは生年月日と言語を入力してください' });
});
function eligibility(user, settings, blacklisted, now = new Date(), verificationDays = 30) {
  if (settings.excludedUserIds.includes(user?.id)) return { allowed: true, reason: 'excluded' };
  if (!user?.verified_at || now - new Date(user.verified_at) > verificationDays * 86400000) return { allowed: false, reason: 'unverified' };
  if (user.age === null || user.age === undefined || user.age < settings.minAge) return { allowed: false, reason: 'age' };
  if (settings.blockBlacklist && blacklisted) return { allowed: false, reason: 'blacklist' };
  if (settings.blockVpn && user.vpn !== false) return { allowed: false, reason: 'vpn' };
  if (settings.country && user.country !== settings.country) return { allowed: false, reason: 'country' };
  if (settings.language && user.language !== settings.language) return { allowed: false, reason: 'language' };
  if (settings.requireMfa && !user.totp_secret) return { allowed: false, reason: 'mfa' };
  return { allowed: true, reason: 'verified' };
}
module.exports = { snowflake, settingsSchema, verificationSchema, defaultSettings, age, eligibility };
