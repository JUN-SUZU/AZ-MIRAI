'use strict';
const broadcastState = { targets: [], selected: new Set(), ready: false, preparing: false, sending: false, confirmation: null, current: null, request: 0, refreshing: false, active: false, pendingRefresh: false, pendingTargets: false };
const broadcastRoute = target => target.channelId ? `通知チャンネル ${target.channelId}（送信不可なら所有者 DM）` : '所有者 DM';
const broadcastScope = () => document.querySelector('input[name="broadcast-scope"]:checked').value;
function broadcastError(error) { adminElement('broadcast-error').textContent = error.message; adminElement('broadcast-error').hidden = false; }
function broadcastValidity() {
  const all = broadcastScope() === 'all', count = all ? broadcastState.targets.length : broadcastState.selected.size;
  const length = adminElement('broadcast-content').value.trim().length;
  adminElement('broadcast-selection').hidden = all;
  adminElement('broadcast-count').textContent = all ? `参加中の全 ${count} 件に送信します。` : `${count} 件を選択しています。`;
  adminElement('broadcast-length').textContent = `${length} / 1800 文字`;
  adminElement('broadcast-content').setAttribute('aria-invalid', String(length > 1800));
  adminElement('broadcast-prepare').disabled = !broadcastState.ready || broadcastState.preparing || broadcastState.sending || !count || (!all && count > 250) || !length || length > 1800;
}
function broadcastRenderTargets() {
  adminElement('broadcast-targets').replaceChildren(...broadcastState.targets.map(target => {
    const label = document.createElement('label'); label.className = 'broadcast-target'; label.dataset.search = `${target.name} ${target.guildId}`.toLocaleLowerCase();
    const checkbox = document.createElement('input'); checkbox.type = 'checkbox'; checkbox.value = target.guildId; checkbox.checked = broadcastState.selected.has(target.guildId);
    const span = adminNode('span', target.name); span.append(adminNode('small', `ID: ${target.guildId}`), adminNode('small', broadcastRoute(target))); label.append(checkbox, span);
    checkbox.addEventListener('change', () => { if (checkbox.checked) broadcastState.selected.add(target.guildId); else broadcastState.selected.delete(target.guildId); broadcastValidity(); });
    return label;
  }));
  broadcastFilter(); broadcastValidity();
}
function broadcastFilter() { const q = adminElement('broadcast-search').value.trim().toLocaleLowerCase(); document.querySelectorAll('.broadcast-target').forEach(label => { label.hidden = !label.dataset.search.includes(q); }); }
async function broadcastTargets() {
  try {
    const { targets } = await adminApi('broadcasts/targets'); broadcastState.targets = targets; broadcastState.ready = true;
    broadcastState.selected = new Set([...broadcastState.selected].filter(id => targets.some(target => target.guildId === id)));
    broadcastRenderTargets(); adminElement('broadcast-status').textContent = `${targets.length} 件の参加サーバーから送信先を選べます。`;
  } catch (error) { broadcastState.ready = false; broadcastValidity(); throw error; }
}
const broadcastResultText = row => ({ channel_sent: '成功・通知チャンネル', owner_fallback: '成功・所有者 DM に切替', owner_setting: '成功・所有者 DM', owner_dm_closed: '失敗・所有者が DM を受け取れません', owner_rejected: '失敗・所有者 DM を拒否されました', owner_unavailable: '失敗・所有者を取得できません', channel_uncertain: '未確定・チャンネルの送信結果を確認', owner_uncertain: '未確定・所有者 DM の送信結果を確認', interrupted: '未確定・配信処理が中断されました', not_member: '未送信・BOT が脱退済み', guild_unavailable: '未送信・サーバーが利用不可' })[row.result_code] || ({ pending: '順番待ち', sending: '送信中' })[row.status] || row.status;
async function broadcastDetail(id) {
  const sequence = ++broadcastState.request; broadcastState.current = id;
  const { broadcast, recipients } = await adminApi(`broadcasts/${id}`);
  if (sequence !== broadcastState.request) return;
  if (broadcast.status === 'queued') broadcastState.active = true;
  adminElement('broadcast-detail').hidden = false; adminElement('broadcast-detail-title').textContent = `配信 #${broadcast.id} の結果（${recipients.length} 件）`;
  adminElement('broadcast-detail-content').textContent = broadcast.content;
  adminElement('broadcast-results').replaceChildren(...recipients.map(row => {
    const tr = document.createElement('tr'); tr.append(...[row.guild_name, row.guild_id, row.route === 'channel' ? `チャンネル ${row.destination_id}` : row.route === 'owner' ? '所有者 DM' : row.channel_id ? `通知チャンネル ${row.channel_id}` : '所有者 DM', broadcastResultText(row)].map(value => adminNode('td', value))); return tr;
  }));
}
async function broadcastHistory() {
  const { rows } = await adminApi('broadcasts'); broadcastState.active = rows.some(row => row.status === 'queued');
  adminElement('broadcast-history').replaceChildren(...rows.map(row => {
    const tr = document.createElement('tr'); tr.append(...[adminDate(row.queued_at), `${row.total} 件${row.scope === 'all' ? '（全サーバー）' : ''}`, row.sent, row.failed, row.uncertain, row.skipped, row.remaining].map(value => adminNode('td', value)));
    const cell = document.createElement('td'), button = adminNode('button', '結果を見る'); button.type = 'button'; button.className = 'button subtle'; button.dataset.broadcastId = row.id; button.setAttribute('aria-label', `配信 #${row.id} の結果を見る`);
    button.addEventListener('click', () => broadcastDetail(row.id).catch(broadcastError)); cell.append(button); tr.append(cell); return tr;
  }));
  adminElement('broadcast-history-empty').hidden = !!rows.length;
  if (!broadcastState.current && rows.length) broadcastState.current = rows[0].id;
  if (broadcastState.current) await broadcastDetail(broadcastState.current);
}
async function broadcastRefresh(withTargets = false) {
  if (broadcastState.refreshing) { broadcastState.pendingRefresh = true; broadcastState.pendingTargets ||= withTargets; return; } broadcastState.refreshing = true;
  adminElement('broadcast-error').hidden = true;
  try { const results = await Promise.allSettled([broadcastHistory(), ...(withTargets ? [broadcastTargets()] : [])]); for (const result of results) if (result.status === 'rejected') broadcastError(result.reason); }
  finally { broadcastState.refreshing = false; if (broadcastState.pendingRefresh) { const targets = broadcastState.pendingTargets; broadcastState.pendingRefresh = false; broadcastState.pendingTargets = false; broadcastRefresh(targets); } }
}
function broadcastConfirmValidity() {
  const current = broadcastState.confirmation;
  adminElement('broadcast-confirm-send').disabled = broadcastState.sending || !current || Date.now() >= Date.parse(current.expiresAt) || !adminElement('broadcast-confirm-agree').checked || (current.requiresMfa && !/^\d{6}$/.test(adminElement('broadcast-confirm-code').value));
}
adminElement('broadcast-search').addEventListener('input', broadcastFilter);
adminElement('broadcast-content').addEventListener('input', broadcastValidity);
document.querySelectorAll('input[name="broadcast-scope"]').forEach(radio => radio.addEventListener('change', broadcastValidity));
adminElement('broadcast-select-visible').addEventListener('click', () => { document.querySelectorAll('.broadcast-target:not([hidden]) input').forEach(input => { input.checked = true; broadcastState.selected.add(input.value); }); broadcastValidity(); });
adminElement('broadcast-clear').addEventListener('click', () => { broadcastState.selected.clear(); broadcastRenderTargets(); });
adminElement('broadcast-form').addEventListener('submit', async event => {
  event.preventDefault(); broadcastValidity(); if (adminElement('broadcast-prepare').disabled) return;
  broadcastState.preparing = true; broadcastValidity(); adminElement('broadcast-error').hidden = true;
  for (const control of adminElement('broadcast-form').elements) control.disabled = true;
  try {
    const current = await adminApi('broadcasts/prepare', { method: 'POST', body: JSON.stringify({ scope: broadcastScope(), guildIds: broadcastScope() === 'all' ? [] : [...broadcastState.selected], content: adminElement('broadcast-content').value.trim() }) });
    broadcastState.confirmation = current; adminElement('broadcast-confirm-form').reset();
    adminElement('broadcast-confirm-count').textContent = `${current.scope === 'all' ? '参加中の全' : '選択した'} ${current.targets.length} 件のサーバーに送信します。`;
    adminElement('broadcast-confirm-targets').replaceChildren(...current.targets.map(target => adminNode('li', `${target.name}（${target.guildId}）: ${broadcastRoute(target)}`)));
    adminElement('broadcast-confirm-content').textContent = current.content;
    adminElement('broadcast-confirm-mfa').hidden = !current.requiresMfa; adminElement('broadcast-confirm-code').required = current.requiresMfa;
    adminElement('broadcast-confirm-send').textContent = `${current.targets.length} 件への送信を開始する`;
    adminElement('broadcast-confirm-error').hidden = true; adminElement('broadcast-confirm-status').textContent = '';
    broadcastConfirmValidity(); adminElement('broadcast-confirm').showModal(); adminElement('broadcast-confirm-agree').focus();
  } catch (error) { broadcastError(error); }
  finally { broadcastState.preparing = false; for (const control of adminElement('broadcast-form').elements) control.disabled = false; broadcastValidity(); }
});
for (const id of ['broadcast-confirm-agree', 'broadcast-confirm-code']) adminElement(id).addEventListener('input', broadcastConfirmValidity);
adminElement('broadcast-confirm-cancel').addEventListener('click', () => { if (!broadcastState.sending) adminElement('broadcast-confirm').close(); });
adminElement('broadcast-confirm').addEventListener('cancel', event => { if (broadcastState.sending) event.preventDefault(); });
adminElement('broadcast-confirm').addEventListener('close', () => { broadcastState.confirmation = null; });
adminElement('broadcast-confirm-form').addEventListener('submit', async event => {
  event.preventDefault(); broadcastConfirmValidity(); if (adminElement('broadcast-confirm-send').disabled) return;
  const current = broadcastState.confirmation, body = { token: current.token, confirmationCount: current.targets.length };
  if (current.requiresMfa) body.code = adminElement('broadcast-confirm-code').value;
  broadcastState.sending = true; for (const control of adminElement('broadcast-confirm-form').elements) control.disabled = true;
  adminElement('broadcast-confirm-status').textContent = '送信を受け付けています…';
  try {
    const result = await adminApi('broadcasts/send', { method: 'POST', body: JSON.stringify(body) });
    broadcastState.current = result.id; adminElement('broadcast-confirm').close();
    adminElement('broadcast-content').value = ''; broadcastState.selected.clear(); broadcastRenderTargets();
    await broadcastRefresh(); adminElement('broadcast-status').textContent = result.message;
  } catch (error) {
    adminElement('broadcast-confirm-error').textContent = error.message; adminElement('broadcast-confirm-error').hidden = false;
    adminElement('broadcast-confirm-status').textContent = '配信履歴を確認してください。やり直す場合はキャンセルして、送信先と本文を選び直してください。';
    broadcastState.confirmation = null; await broadcastRefresh();
  } finally {
    broadcastState.sending = false; for (const control of adminElement('broadcast-confirm-form').elements) control.disabled = false;
    broadcastConfirmValidity(); broadcastValidity();
  }
});
adminElement('broadcast-refresh').addEventListener('click', () => broadcastRefresh(true));
document.addEventListener('az-admin-refresh', () => broadcastRefresh(true));
if (adminState.me) broadcastRefresh(true); else document.addEventListener('az-admin-ready', () => broadcastRefresh(true), { once: true });
setInterval(() => {
  if (broadcastState.confirmation && !broadcastState.sending && Date.now() >= Date.parse(broadcastState.confirmation.expiresAt)) { broadcastState.confirmation = null; broadcastConfirmValidity(); adminElement('broadcast-confirm-status').textContent = '確認の有効期限が切れました。キャンセルして送信先を選び直してください。'; }
}, 1000);
setInterval(() => { if (broadcastState.active && !document.hidden) broadcastRefresh(); }, 5000);
document.addEventListener('visibilitychange', () => { if (!document.hidden && adminState.me) broadcastRefresh(); });
