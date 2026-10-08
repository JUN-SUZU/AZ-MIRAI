'use strict';
(function (root) {
  const defaults = Object.freeze({ origin: '', intervalMinutes: 60, enabled: false });
  function normalizeOrigin(value) {
    let url;
    try { url = new URL(String(value).trim()); } catch { throw new Error('AZ-MIRAI の URL を http:// または https:// から入力してください。'); }
    if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password || url.search || url.hash || !['/', '/dashboard', '/dashboard/'].includes(url.pathname)) {
      throw new Error('認証情報やクエリを含まないサイト URL を入力してください。例: https://mirai.example.org');
    }
    return url.origin;
  }
  function settings(value) {
    const origin = normalizeOrigin(value.origin), intervalMinutes = Number(value.intervalMinutes);
    if (!Number.isInteger(intervalMinutes) || intervalMinutes < 15 || intervalMinutes > 1440) throw new Error('間隔は15〜1440分で入力してください。');
    if (typeof value.enabled !== 'boolean') throw new Error('自動更新の設定を確認してください。');
    return { origin, intervalMinutes, enabled: value.enabled };
  }
  function validToken(value) { return typeof value === 'string' && /^[A-Za-z0-9_-]{43}$/.test(value); }
  function settingsOrDefault(value) { try { return settings(value); } catch { return { ...defaults }; } }
  const messages = Object.freeze({ idle: '自動更新は停止中です。', scheduled: '次のバックグラウンド更新を待っています。', waiting: 'バックグラウンドで更新中です。', linking: '連携待ちです。画面を開かずバックグラウンドで再試行します。', unlinked: '連携が無効です。認証画面は開きません。', error: '更新できませんでした。画面を開かずバックグラウンドで再試行します。', permission: 'サイトへのアクセスは無効です。自動更新を停止しています。', offline: 'ネットワーク接続を待っています。', success: '認証と現在の接続情報をバックグラウンドで更新しました。' });
  const api = Object.freeze({ defaults, normalizeOrigin, settings, settingsOrDefault, validToken, messages, alarm: 'az-mirai-renewal', retry: 'az-mirai-retry', watchdog: 'az-mirai-pending', permission: origin => `${origin}/*` });
  root.AZMiraiRenewal = api;
  if (typeof module !== 'undefined') module.exports = api;
})(globalThis);
