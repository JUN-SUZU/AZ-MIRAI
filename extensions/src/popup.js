'use strict';
const ext = globalThis.browser || globalThis.chrome, core = globalThis.AZMiraiRenewal;
const $ = id => document.getElementById(id);
$('extension-version').textContent = `バージョン ${ext.runtime.getManifest().version}`;
let editing = false;
function date(value, empty) { return value ? new Intl.DateTimeFormat('ja-JP', { dateStyle: 'short', timeStyle: 'short' }).format(new Date(value)) : empty; }
function feedback(text) { $('feedback').textContent = text; $('feedback').hidden = false; }
async function send(message) { const result = await ext.runtime.sendMessage(message); if (!result?.ok) throw new Error(result?.error || '操作できませんでした。設定を確認してください。'); return result; }
async function refresh(fill = false) {
  const { settings, progress, alarm } = await send({ type: 'get-state' });
  $('status').textContent = core.messages[progress.kind] || core.messages.error;
  $('last-success').textContent = date(progress.lastSuccessAt, '未実行');
  $('next-run').textContent = settings.enabled ? date(alarm?.scheduledTime, '予定を準備中') : '停止中';
  $('renew').disabled = !settings.origin; $('stop').disabled = !settings.enabled;
  $('download-page').hidden = !settings.origin;
  if (settings.origin) $('download-page').href = settings.origin + '/extensions/';
  if (fill || !editing) {
    $('origin').value = settings.origin; $('interval').value = settings.intervalMinutes; $('enabled').checked = settings.enabled; httpNote();
  }
}
function httpNote() { $('http-note').hidden = !$('origin').value.trim().startsWith('http:'); }
$('settings-form').addEventListener('input', () => { editing = true; httpNote(); });
$('settings-form').addEventListener('submit', async event => {
  event.preventDefault();
  try {
    const settings = core.settings({ origin: $('origin').value, intervalMinutes: $('interval').value, enabled: $('enabled').checked });
    if (ext.runtime.getManifest().browser_specific_settings?.gecko && new URL(settings.origin).port) throw new Error('Firefoxではポート指定URLを利用できません。運営者のHTTP標準ポートまたはHTTPS標準ポートのURLを指定してください。');
    // Request permission directly in the click/submit gesture (required by Firefox).
    if (!await ext.permissions.request({ origins: [core.permission(settings.origin)] })) throw new Error('設定したサイトへのアクセスが許可されませんでした。');
    await send({ type: 'save-settings', settings, token: $('token').value.trim() }); $('token').value = ''; editing = false; await refresh(true); feedback('設定を保存しました。');
  } catch (problem) { feedback(problem.message); }
});
for (const [id, type] of [['renew', 'renew-now'], ['stop', 'stop']]) $(id).addEventListener('click', async () => {
  $(id).disabled = true;
  try { await send({ type }); await refresh(true); }
  catch (problem) { feedback(problem.message); }
  finally { await refresh().catch(() => {}); }
});
refresh(true).catch(() => feedback('状態を読み込めません。拡張機能を開き直してください。'));
const timer = setInterval(() => refresh().catch(() => {}), 3000);
window.addEventListener('pagehide', () => clearInterval(timer), { once: true });
