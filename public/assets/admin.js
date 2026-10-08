'use strict';
const adminElement = id => document.getElementById(id);
const adminState = { kind: 'servers', page: 1, next: null, request: 0, q: '', me: null, preparing: false, executing: false, confirmation: null };
const adminNode = (tag, value) => { const element = document.createElement(tag); element.textContent = value; return element; };
async function adminApi(path, options = {}) {
  const response = await fetch(`/api/admin/${path}`, { ...options, credentials: 'same-origin', headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': adminState.me?.csrfToken || '' } });
  if (response.status === 401) { location.href = '/dashboard/'; throw new Error('ログインし直してください。'); }
  const body = await response.json();
  if (!response.ok) throw new Error((body.error || '読み込めませんでした。再試行してください。') + (Number.isFinite(body.retryAfter) ? ` あと ${body.retryAfter} 秒ほどお待ちください。` : ''));
  return body;
}
function adminError(error) { adminElement('admin-error').textContent = error.message; adminElement('admin-error').hidden = false; adminElement('admin-status').textContent = '読み込みに失敗しました。再試行できます。'; }
const adminDate = value => value ? new Intl.DateTimeFormat('ja-JP', { dateStyle: 'short', timeStyle: 'short' }).format(new Date(value)) : '—';
async function adminOverview() {
  adminElement('admin-metrics').setAttribute('aria-busy', 'true'); adminElement('admin-service').setAttribute('aria-busy', 'true');
  const { stats, service } = await adminApi('overview');
  adminElement('admin-metrics').replaceChildren(...[['登録ユーザー', stats.users], ['登録サーバー', stats.servers], ['保護有効サーバー', stats.enabled], ['認証有効ユーザー', stats.verified], ['ブラックリスト', stats.blacklist], ['待機中のロール同期', stats.jobs]].map(([label, count]) => { const card = adminNode('article', ''); card.className = 'card metric'; card.append(adminNode('span', label), adminNode('strong', new Intl.NumberFormat('ja-JP').format(count))); return card; }));
  const values = [['Discord 接続', service.discordReady ? '接続済み' : '接続待ち'], ['BOT 参加サーバー', `${service.connectedServers} 件`], ['IP 判定', ({ free: 'ip-api 無料 HTTP', pro: 'ip-api 有料 HTTPS', disabled: '利用しない', custom: 'カスタム HTTPS' })[service.ipMode]], ['IP キャッシュ', `${service.cacheHours} 時間`], ['IP API の上限', `${service.requestsPerMinute} 回 / 分`], ['スパム検出', service.antiSpam ? '利用可能' : '利用しない'], ['認証の有効期間', `${service.verificationDays} 日`], ['ログイン有効期間', `${service.sessionHours} 時間`], ['操作履歴の保存期間', `${service.auditDays} 日`], ['同期エラー', `${stats.failed_jobs} 件`]];
  adminElement('admin-service').replaceChildren(...values.flatMap(([key, value]) => [adminNode('dt', key), adminNode('dd', value)]));
  adminElement('admin-metrics').removeAttribute('aria-busy'); adminElement('admin-service').removeAttribute('aria-busy');
}
const adminColumns = { servers: ['サーバー', 'ID', '保護', '認証ロール', '旧免除の要確認', '同期', '更新日時'], users: ['表示名 / ユーザー名', 'ID', '前回の認証', '二段階認証'], blacklist: ['ユーザー ID', '登録回数', '理由', '登録元サーバー', '更新日時'], audit: ['日時', '操作', 'サーバー ID', '実行者 ID'] };
async function adminList() {
  if (!adminState.me) return;
  const current = ++adminState.request, kind = adminState.kind;
  adminElement('admin-status').textContent = 'データを読み込み中…';
  const head = document.createElement('tr'); head.append(...adminColumns[kind].map(label => { const cell = adminNode('th', label); cell.scope = 'col'; return cell; }));
  if (kind !== 'audit') { const cell = adminNode('th', '操作'); cell.scope = 'col'; head.append(cell); }
  adminElement('admin-head').replaceChildren(head);
  adminElement('admin-body').replaceChildren(); adminElement('admin-empty').hidden = true;
  adminElement('admin-list-region').setAttribute('aria-busy', 'true');
  adminState.next = null; adminElement('admin-prev').disabled = true; adminElement('admin-next').disabled = true;
  adminElement('admin-page').textContent = `${adminState.page} ページ`;
  try {
  await afterPagePaint();
  if (current !== adminState.request) return;
  const data = await adminApi(`${kind}?${new URLSearchParams({ q: adminState.q, page: adminState.page })}`);
  if (current !== adminState.request) return;
  const rows = data.rows.map(row => {
    const values = kind === 'servers' ? [row.name, row.guild_id, !row.version ? '未設定' : row.enabled === 'true' ? '有効' : '停止中', row.role_id || '未選択', `${row.unresolved} 件`, row.last_error || (row.locked_until ? '同期中' : row.available_at ? '待機中' : '待機なし'), adminDate(row.updated_at)] : kind === 'users' ? [row.display_name || row.username, row.id, adminDate(row.verified_at), row.mfa_enabled ? '設定済み' : '未設定'] : kind === 'blacklist' ? [row.user_id, row.count, row.reason, row.source_guild_id || '運営者登録 / 移行', adminDate(row.updated_at)] : [adminDate(row.created_at), row.action, row.guild_id || '全体', row.actor_id || 'BOT / 移行'];
    const tr = document.createElement('tr'); tr.append(...values.map(value => adminNode('td', value)));
    if (kind !== 'audit') {
      const cell = document.createElement('td');
      const action = kind === 'users' ? 'user.delete' : kind === 'blacklist' ? 'blacklist.delete' : row.connected ? 'server.leave' : 'server.delete';
      const id = row.id || row.user_id || row.guild_id;
      if (kind === 'users' && id === adminState.me.user.id) cell.textContent = '運営者本人';
      else {
        const button = adminNode('button', adminActionNames[action]); button.type = 'button'; button.className = 'button danger-outline'; button.dataset.adminAction = action; button.dataset.targetId = id;
        button.disabled = adminState.preparing; button.setAttribute('aria-label', `${button.textContent}（${id}）`); button.addEventListener('click', () => adminPrepare(action, id)); cell.append(button);
      }
      tr.append(cell);
    }
    return tr;
  });
  adminElement('admin-body').replaceChildren(...rows); adminElement('admin-empty').hidden = !!rows.length;
  adminState.next = data.next; adminElement('admin-prev').disabled = adminState.page === 1; adminElement('admin-next').disabled = !data.next; adminElement('admin-page').textContent = `${adminState.page} ページ`;
  adminElement('admin-status').textContent = `表示を更新しました。このページは ${rows.length} 件です。`;
  } catch (error) { if (current === adminState.request) throw error; }
  finally { if (current === adminState.request) adminElement('admin-list-region').removeAttribute('aria-busy'); }
}
async function adminLoad(work) { adminElement('admin-error').hidden = true; try { await work(); } catch (error) { adminError(error); } }
document.querySelectorAll('[data-admin-tab]').forEach(button => button.addEventListener('click', () => {
  adminState.kind = button.dataset.adminTab; adminState.page = 1; adminState.q = ''; adminElement('admin-search').value = '';
  for (const tab of document.querySelectorAll('[data-admin-tab]')) { tab.classList.toggle('active', tab === button); if (tab === button) tab.setAttribute('aria-current', 'page'); else tab.removeAttribute('aria-current'); }
  adminElement('admin-search-help').textContent = ({ servers: 'サーバー ID で検索できます。', users: 'ユーザー ID・ユーザー名・表示名で検索できます。', blacklist: 'ユーザー ID・登録理由で検索できます。', audit: 'サーバー ID・実行者 ID・操作の種類で検索できます。' })[adminState.kind];
  adminElement('admin-caption').textContent = button.textContent + '一覧'; adminLoad(adminList);
}));
adminElement('admin-search-form').addEventListener('submit', event => { event.preventDefault(); adminState.page = 1; adminState.q = adminElement('admin-search').value.trim(); adminLoad(adminList); });
adminElement('admin-prev').addEventListener('click', () => { if (adminState.page > 1) { adminState.page--; adminLoad(adminList); } });
adminElement('admin-next').addEventListener('click', () => { if (adminState.next) { adminState.page = adminState.next; adminLoad(adminList); } });
adminElement('admin-refresh').addEventListener('click', () => { document.dispatchEvent(new Event('az-admin-refresh')); adminLoad(async () => { await Promise.all([adminLoad(adminOverview), adminLoad(adminList), adminLoad(adminOperations)]); }); });
const adminActionNames = { 'user.delete': '登録情報を削除', 'server.delete': 'サーバー設定を削除', 'blacklist.delete': 'ブラックリストを解除', 'server.leave': 'BOT を脱退させる' };
async function adminOperations() {
  const { rows } = await adminApi('operations');
  const statuses = { running: '実行中・結果確認中', succeeded: '完了', failed: '失敗・削除なし', uncertain: '結果未確定・Discord 側を確認' };
  adminElement('admin-operations').replaceChildren(...rows.map(row => {
    const tr = document.createElement('tr');
    tr.append(...[adminDate(row.created_at), adminActionNames[row.action], row.target_id, statuses[row.status], row.reason].map(value => adminNode('td', value))); return tr;
  }));
  adminElement('admin-operations-empty').hidden = !!rows.length;
}
function adminConfirmValidity() {
  const current = adminState.confirmation;
  const reason = adminElement('admin-confirm-reason').value.trim();
  adminElement('admin-confirm-submit').disabled = adminState.executing || !current || Date.now() >= Date.parse(current.expiresAt) || adminElement('admin-confirm-id').value !== current.targetId || !reason || reason.length > 500 || (current.requiresMfa && !/^\d{6}$/.test(adminElement('admin-confirm-code').value));
}
async function adminPrepare(action, targetId) {
  if (adminState.preparing || adminState.executing) return;
  adminState.preparing = true;
  document.querySelectorAll('[data-admin-action]').forEach(button => { button.disabled = true; });
  await adminLoad(async () => {
    const current = await adminApi('actions/prepare', { method: 'POST', body: JSON.stringify({ action, targetId }) });
    adminState.confirmation = current; adminElement('admin-confirm-form').reset();
    adminElement('admin-confirm-title').textContent = current.title;
    adminElement('admin-confirm-target').textContent = `対象：${current.label}（ID: ${current.targetId}）`;
    adminElement('admin-confirm-impact').textContent = current.impact;
    adminElement('admin-confirm-mfa-field').hidden = !current.requiresMfa;
    adminElement('admin-confirm-code').required = current.requiresMfa;
    adminElement('admin-confirm-error').hidden = true; adminElement('admin-confirm-status').textContent = '';
    adminElement('admin-confirm-submit').textContent = current.title;
    adminConfirmValidity(); adminElement('admin-confirm').showModal(); adminElement('admin-confirm-id').focus();
  });
  adminState.preparing = false;
  document.querySelectorAll('[data-admin-action]').forEach(button => { button.disabled = false; });
}
for (const id of ['admin-confirm-id', 'admin-confirm-reason', 'admin-confirm-code']) adminElement(id).addEventListener('input', adminConfirmValidity);
adminElement('admin-confirm-cancel').addEventListener('click', () => { if (!adminState.executing) adminElement('admin-confirm').close(); });
adminElement('admin-confirm').addEventListener('cancel', event => { if (adminState.executing) event.preventDefault(); });
adminElement('admin-confirm').addEventListener('close', () => { adminState.confirmation = null; });
setInterval(() => {
  if (adminState.confirmation && !adminState.executing && Date.now() >= Date.parse(adminState.confirmation.expiresAt)) {
    adminState.confirmation = null; adminConfirmValidity();
    adminElement('admin-confirm-status').textContent = '確認の有効期限が切れました。キャンセルして対象を選び直してください。';
  }
}, 1000);
adminElement('admin-confirm-form').addEventListener('submit', async event => {
  event.preventDefault(); adminConfirmValidity();
  if (adminElement('admin-confirm-submit').disabled) return;
  const current = adminState.confirmation;
  const body = { token: current.token, confirmationId: adminElement('admin-confirm-id').value, reason: adminElement('admin-confirm-reason').value.trim() };
  if (current.requiresMfa) body.code = adminElement('admin-confirm-code').value;
  adminState.executing = true;
  for (const control of adminElement('admin-confirm-form').elements) control.disabled = true;
  adminElement('admin-confirm-status').textContent = '実行中です。結果を確認しています…';
  let message;
  try {
    const result = await adminApi('actions/execute', { method: 'POST', body: JSON.stringify(body) });
    message = result.message; adminElement('admin-confirm').close();
  } catch (error) {
    adminElement('admin-confirm-error').textContent = error.message; adminElement('admin-confirm-error').hidden = false;
    adminElement('admin-confirm-status').textContent = '再実行する場合はキャンセルして対象を選び直してください。';
    adminState.confirmation = null;
  } finally {
    adminState.executing = false;
    for (const control of adminElement('admin-confirm-form').elements) control.disabled = false;
    adminConfirmValidity();
  }
  await adminLoad(async () => { await Promise.all([adminLoad(adminOverview), adminLoad(adminList), adminLoad(adminOperations)]); });
  if (message) adminElement('admin-status').textContent = message;
});
adminLoad(async () => {
  await afterPagePaint();
  const response = await fetch('/api/me', { credentials: 'same-origin' });
  if (!response.ok) { location.href = '/dashboard/'; return; }
  adminState.me = await response.json();
  document.dispatchEvent(new Event('az-admin-ready'));
  await Promise.all([adminLoad(adminOverview), adminLoad(adminList), adminLoad(adminOperations)]);
});
