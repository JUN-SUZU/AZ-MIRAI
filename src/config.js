'use strict';
const fs = require('node:fs');
const { z } = require('zod');

const publicHttpsUrl = z.string().trim().max(2048).refine(value => {
  if (!value) return true;
  try { const url = new URL(value); return url.protocol === 'https:' && !url.username && !url.password; }
  catch { return false; }
}, '公開窓口は認証情報を含まない HTTPS URL を指定してください').default('');
function storeUrl(host, pathname) {
  return z.string().trim().max(2048).refine(value => {
    if (!value) return true;
    try { const url = new URL(value); return url.protocol === 'https:' && url.hostname === host && !url.port && !url.username && !url.password && !url.hash && pathname.test(url.pathname); }
    catch { return false; }
  }, `${host} の拡張機能の公開ページURLを指定してください`).default('');
}

function loadConfig(env = process.env) {
  const schema = z.object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    HOST: z.string().default('127.0.0.1'),
    PORT: z.coerce.number().int().min(1).max(65535).default(3000),
    APP_URL: z.url(), DATABASE_URL: z.string().min(1),
    DATA_ENCRYPTION_KEY: z.string().refine(v => /^[A-Za-z0-9+/]{43}=$/.test(v) && Buffer.from(v, 'base64').length === 32, '32 byte の base64 鍵が必要です'),
    DISCORD_CLIENT_ID: z.string().regex(/^\d{17,20}$/),
    DISCORD_CLIENT_SECRET: z.string().min(1), DISCORD_BOT_TOKEN: z.string().min(1),
    SUPER_ADMIN_USER_ID: z.string().regex(/^(?:\d{17,20})?$/, '全体管理者の Discord ID を1件だけ指定してください').default(''),
    PUBLIC_OPERATOR_NAME: z.string().trim().min(1).max(100).default('AZ-MIRAI 運営者'),
    PUBLIC_CONTACT_EMAIL: z.union([z.literal(''), z.email()]).default(''),
    PUBLIC_SUPPORT_URL: publicHttpsUrl,
    PUBLIC_CONTACT_FORM_URL: publicHttpsUrl,
    PUBLIC_ISSUES_URL: publicHttpsUrl,
    PUBLIC_DONATION_URL: publicHttpsUrl,
    PUBLIC_SOURCE_URL: publicHttpsUrl,
    EXTENSION_CHROMIUM_STORE_URL: storeUrl('chromewebstore.google.com', /^\/detail\/[^/]+\/[a-p]{32}\/?$/),
    EXTENSION_FIREFOX_STORE_URL: storeUrl('addons.mozilla.org', /^\/(?:[a-zA-Z-]+\/)?firefox\/addon\/[^/]+\/?$/),
    EXTENSION_SAFARI_STORE_URL: storeUrl('apps.apple.com', /^\/(?:[a-z]{2}\/)?app\/(?:[^/]+\/)?id\d+\/?$/),
    TURNSTILE_SITE_KEY: z.string().min(1), TURNSTILE_SECRET_KEY: z.string().min(1),
    ENABLE_MESSAGE_CONTENT: z.enum(['true', 'false']).default('false'),
    TRUST_PROXY: z.string().default(''), IP_RISK_URL: z.string().default(''),
    IP_RISK_MODE: z.enum(['disabled', 'free', 'pro', 'custom']).optional(),
    IP_API_KEY: z.string().default(''),
    IP_RISK_CACHE_HOURS: z.coerce.number().int().min(1).max(24).default(6),
    IP_RISK_REQUESTS_PER_MINUTE: z.coerce.number().int().min(1).max(100000).default(40),
    SESSION_HOURS: z.coerce.number().int().min(1).max(168).default(24),
    VERIFICATION_DAYS: z.coerce.number().int().min(1).max(90).default(30),
    AUDIT_RETENTION_DAYS: z.coerce.number().int().min(7).max(365).default(90)
  });
  const c = schema.parse(env);
  const url = new URL(c.APP_URL);
  if (url.username || url.password || url.search || url.hash || url.pathname !== '/') throw new Error('APP_URL は origin のみを指定してください');
  if (c.NODE_ENV === 'production' && url.protocol !== 'https:') throw new Error('本番では APP_URL に HTTPS が必要です');
  if (!['http:', 'https:'].includes(url.protocol)) throw new Error('APP_URL のプロトコルが不正です');
  // Existing HTTPS integrations remain compatible when the new mode is omitted.
  c.IP_RISK_MODE ||= c.IP_RISK_URL ? 'custom' : 'disabled';
  if (c.IP_RISK_MODE === 'disabled') c.IP_RISK_URL = '';
  if (c.IP_RISK_MODE === 'free') {
    if (c.IP_RISK_REQUESTS_PER_MINUTE > 40) throw new Error('無料版の IP_RISK_REQUESTS_PER_MINUTE は 40 以下にしてください');
    c.IP_RISK_URL = 'http://ip-api.com/json/{ip}?fields=status,message,countryCode,proxy';
  }
  if (c.IP_RISK_MODE === 'pro') {
    if (!c.IP_API_KEY.trim()) throw new Error('IP_RISK_MODE=pro には IP_API_KEY が必要です');
    c.IP_RISK_URL = `https://pro.ip-api.com/json/{ip}?key=${encodeURIComponent(c.IP_API_KEY)}&fields=status,message,countryCode,proxy`;
  }
  if (c.IP_RISK_MODE === 'custom') {
    let risk;
    try { risk = new URL(c.IP_RISK_URL); } catch { throw new Error('IP_RISK_URL は {ip} を含む HTTPS URL が必要です'); }
    if (risk.protocol !== 'https:' || !c.IP_RISK_URL.includes('{ip}') || risk.username || risk.password || risk.hash) throw new Error('IP_RISK_URL は認証情報・フラグメントを含まない {ip} 付き HTTPS URL が必要です');
  }
  if (['true', '1'].includes(c.TRUST_PROXY)) throw new Error('TRUST_PROXY は信頼するプロキシの CIDR を指定してください');
  if (c.NODE_ENV === 'production' && (c.TURNSTILE_SITE_KEY.startsWith('1x000') || c.TURNSTILE_SITE_KEY.startsWith('2x000') || c.TURNSTILE_SITE_KEY.startsWith('3x000'))) throw new Error('本番で Turnstile のテストキーは使用できません');
  const dbUrl = new URL(c.DATABASE_URL);
  if (!['postgres:', 'postgresql:'].includes(dbUrl.protocol)) throw new Error('PostgreSQL URL が必要です');
  const sslmode = dbUrl.searchParams.get('sslmode');
  let ssl;
  if (sslmode && sslmode !== 'disable') {
    ssl = { rejectUnauthorized: true };
    if (env.DATABASE_CA_FILE) ssl.ca = fs.readFileSync(env.DATABASE_CA_FILE, 'utf8');
    for (const key of ['sslmode', 'sslcert', 'sslkey', 'sslrootcert']) dbUrl.searchParams.delete(key);
  }
  return { ...c, APP_URL: url.origin, secureCookies: url.protocol === 'https:',
    database: { connectionString: dbUrl.toString(), ssl, max: 10, connectionTimeoutMillis: 5000, statement_timeout: 10000, idleTimeoutMillis: 30000 } };
}
module.exports = { loadConfig };
