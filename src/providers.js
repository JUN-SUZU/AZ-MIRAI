'use strict';
const { HttpError } = require('./security');
const { createIpRisk } = require('./ip-risk');
async function fetchJson(url, options = {}) {
  const response = await fetch(url, { ...options, signal: AbortSignal.timeout(10000), redirect: 'error' });
  if (!response.ok) throw new HttpError(502, '外部サービスに接続できません。時間をおいて再試行してください。');
  return response.json();
}
function createProviders(config, db) {
  return {
    async oauthUser(code) {
      const result = await fetchJson('https://discord.com/api/v10/oauth2/token', { method: 'POST',
        body: new URLSearchParams({ client_id: config.DISCORD_CLIENT_ID, client_secret: config.DISCORD_CLIENT_SECRET, grant_type: 'authorization_code', code, redirect_uri: `${config.APP_URL}/auth/discord/callback` }) });
      if (!result.access_token) throw new HttpError(401, 'Discord 認証に失敗しました。');
      // Access tokens are kept only for this request; no email scope or persistent token storage.
      const user = await fetchJson('https://discord.com/api/v10/users/@me', { headers: { Authorization: `Bearer ${result.access_token}` } });
      if (!/^\d{17,20}$/.test(user.id || '') || typeof user.username !== 'string') throw new HttpError(401, 'Discord アカウントを確認できません。');
      return user;
    },
    async captcha(value, ip, action = 'verify') {
      const result = await fetchJson('https://challenges.cloudflare.com/turnstile/v0/siteverify', { method: 'POST', body: new URLSearchParams({ secret: config.TURNSTILE_SECRET_KEY, response: value, remoteip: ip }) });
      return result.success === true && result.hostname === new URL(config.APP_URL).hostname && result.action === action;
    },
    ipRisk: createIpRisk(config, db)
  };
}
module.exports = { fetchJson, createProviders };
