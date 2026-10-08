'use strict';
const $ = id => document.getElementById(id);
const state = { me: null, guilds: [], guild: null, selectedGuildId: null, guildLoading: false, guildController: null, dirty: false, saving: false, verifying: false, renewalSubmitted: false, tab: 'overview', view: null, nextAudit: null, captchaToken: '', captchaId: null, request: 0, auditRequest: 0, guildListRequest: 0, guildListLoading: false, guildListChecks: 0, guildListCheckedAt: 0, guildsLoaded: false, guildIndex: null, guildIndexTimer: null, restoring: false, routeIndex: 0 };
const form = $('settings-form');
const booleanFields = ['enabled', 'notifyOwner', 'blockBlacklist', 'blockVpn', 'requireMfa', 'antiSpam'];
const nullableFields = ['roleId', 'notificationChannelId', 'country', 'language'];
function node(tag, text, cls) { const n = document.createElement(tag); if (text !== undefined) n.textContent = text; if (cls) n.className = cls; return n; }
function error(message) { $('global-error').textContent = message; $('global-error').hidden = false; $('global-error').scrollIntoView({ block: 'nearest', behavior: matchMedia('(prefers-reduced-motion:reduce)').matches ? 'auto' : 'smooth' }); }
function toast(message) { $('global-error').hidden = true; $('toast').textContent = message; $('toast').hidden = false; }
function clearMessages() { $('toast').hidden = true; $('global-error').hidden = true; }
async function api(url, options = {}) {
  let response, body;
  const controller = new AbortController();
  const abort = () => controller.abort();
  if (options.signal?.aborted) abort(); else options.signal?.addEventListener('abort', abort, { once: true });
  const timeout = setTimeout(() => controller.abort(), url === '/api/guilds' ? 60000 : 30000);
  try {
    response = await fetch(url, { credentials: 'same-origin', ...options, signal: controller.signal, headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': state.me?.csrfToken || '', ...options.headers } });
    body = await response.json();
  } catch {
    throw new Error(options.method && options.method !== 'GET' ? '処理結果を確認できません。接続を確認し、再読み込みで保存状態を確認してください。' : '接続できません。ネットワークを確認して再試行してください。');
  } finally { clearTimeout(timeout); options.signal?.removeEventListener('abort', abort); }
  if (!response.ok) {
    if (response.status === 401) { state.me = null; ++state.request; ++state.auditRequest; ++state.guildListRequest; state.guildController?.abort(); state.guild = null; showOnly('login'); }
    const fields = body.fields?.map(f => `${fieldLabel(f.field)}: ${f.message}`).join('\n');
    const retry = Number(body.retryAfter || response.headers.get('Retry-After'));
    const problem = new Error((fields || body.error || '操作に失敗しました。') + (retry > 0 ? ` 約 ${retry} 秒後に再試行してください。` : ''));
    problem.status = response.status; throw problem;
  }
  return body;
}
const fieldLabel = key => ({ roleId: '認証ロール', notificationChannelId: '通知チャンネル', minAge: '最低年齢', excludedUserIds: '認証免除 ID', country: '国・地域', language: '言語', birthday: '生年月日', code: '認証コード' })[key.split('.')[0]] || key;
async function action(button, work) {
  const previous = [...button.childNodes].map(n => n.cloneNode(true));
  button.disabled = true; button.setAttribute('aria-busy', 'true'); button.textContent = '処理中…'; clearMessages();
  try { await work(); } catch (e) { error(e.message); }
  finally { button.replaceChildren(...previous); button.disabled = false; button.removeAttribute('aria-busy'); }
}
function showOnly(view) {
  $('extension-key').value = ''; $('extension-key').type = 'password'; $('extension-key-wrap').hidden = true;
  state.view = view; $('startup-recovery').hidden = true;
  const signedIn = !!state.me;
  if (signedIn || view === 'login') { document.body.classList.remove('session-pending'); $('session-status').textContent = ''; }
  document.querySelector('.personal-nav').hidden = !signedIn || state.me.mfaPending;
  $('server-picker').hidden = !signedIn || state.me.mfaPending;
  $('session-account').hidden = !signedIn;
  for (const v of ['home', 'login', 'mfa', 'server', 'verify', 'account', 'empty']) $(`${v}-view`).hidden = v !== view;
  document.querySelectorAll('[data-view]').forEach(b => { b.classList.toggle('active', b.dataset.view === view); if (b.closest('.personal-nav') && b.dataset.view === view) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current'); });
  $('breadcrumb').textContent = { home: 'ホーム', server: 'サーバー管理', verify: 'メンバー認証', account: 'アカウント', login: 'ログイン', mfa: '二段階認証', empty: 'サーバー管理' }[view];
}
function discard() {
  if (state.saving) return false;
  if (!state.dirty) return true;
  if (!window.confirm('保存されていない変更があります。変更を破棄して移動しますか？')) return false;
  if (state.guild) fillForm(); else state.dirty = false; return true;
}
function focusPage() {
  const heading = $(`${state.view}-view`).querySelector('h1');
  if (heading) { heading.tabIndex = -1; heading.focus({ preventScroll: true }); }
  if (matchMedia('(max-width:720px)').matches) $('main').scrollIntoView({ block: 'start' });
}
function writeRoute(replace = false) {
  if (state.restoring || !state.me || state.me.mfaPending) return;
  const url = new URL(location.href); url.search = ''; url.hash = '';
  if (state.view === 'server') { url.searchParams.set('guild', state.selectedGuildId); if (state.tab !== 'overview') url.searchParams.set('tab', state.tab); }
  else url.searchParams.set('view', state.view);
  if (url.href === location.href) return;
  if (!replace) state.routeIndex++;
  history[replace ? 'replaceState' : 'pushState']({ ...history.state, azIndex: state.routeIndex }, '', url);
}
function renderHome() {
  if (!state.me) return;
  const user = state.me.user, expires = user.verifiedAt ? new Date(new Date(user.verifiedAt).getTime() + state.me.features.verificationDays * 86400000) : null;
  const verified = expires && expires > new Date();
  $('home-verification-badge').textContent = verified ? '認証済み' : user.verifiedAt ? '有効期限切れ' : '未認証';
  $('home-verification-badge').className = `badge ${verified ? 'light' : 'warn'}`;
  $('home-verification-info').textContent = verified ? `有効期限: ${date(expires)}。ロールの付与には、各サーバーの条件も満たす必要があります。` : user.hasVerificationProfile ? '登録情報は保存されています。人間確認だけで認証を更新できます。' : '初回は生年月日と言語を登録し、人間確認を完了してください。';
  $('home-verify-action').textContent = verified ? '認証の状態を確認・更新' : user.hasVerificationProfile ? '人間確認で認証を更新' : 'メンバー認証を始める';
  $('home-mfa-badge').textContent = user.mfaEnabled ? '二段階認証 設定済み' : '二段階認証 未設定';
  $('home-mfa-badge').className = `badge ${user.mfaEnabled ? 'light' : 'warn'}`;
  $('home-mfa-info').textContent = user.mfaEnabled ? '認証アプリでログインを保護しています。アカウント画面から設定を確認できます。' : '認証アプリを追加すると、ログイン時に確認コードでアカウントを保護できます。';
  if (state.guildsLoaded) $('home-guild-list').replaceChildren();
  $('home-guild-list').setAttribute('aria-busy', String(!state.guildsLoaded));
  $('home-guild-empty').hidden = !state.guildsLoaded || !!state.guilds.length || !!state.guildIndex?.refreshing;
  $('home-index-status').hidden = !state.guildIndex?.refreshing;
  $('home-index-status').textContent = state.guildIndex?.delayed ? '管理サーバー情報の更新が遅れています。自動で再試行します。既存のサーバーへの直接リンクとメンバー認証は利用できます。' : '管理サーバー情報をバックグラウンドで準備しています。一覧は自動で更新されます。メンバー認証とアカウントは利用できます。';
  if (!state.guildsLoaded) return;
  const pending = state.guilds.filter(g => !g.configured).length;
  $('home-server-summary').textContent = `${state.guilds.length} 件のサーバーを管理できます。${pending ? ` 初期設定が必要: ${pending} 件。` : ''}`;
  for (const g of state.guilds) {
    const item = node('div', undefined, 'home-guild'); const text = node('div');
    text.append(node('h3', g.name), node('p', g.enabled ? '保護設定 有効' : g.configured ? '保護設定 停止中' : '初期設定が必要', 'muted small'));
    const button = node('button', g.configured ? 'サーバーを開く' : '初期設定を始める', 'button subtle'); button.type = 'button'; button.dataset.guildId = g.id; button.setAttribute('aria-label', `${g.name} ${button.textContent}`);
    button.addEventListener('click', () => loadGuild(g.id, false, g.configured ? 'overview' : 'settings').catch(e => error(e.message)));
    item.append(text, button); $('home-guild-list').append(item);
  }
}
function renderAccount(user) {
  $('user-name').textContent = user.displayName || user.username;
  $('user-name').title = user.displayName || user.username;
  const avatar = $('user-avatar');
  const validId = /^\d{1,20}$/.test(user.id);
  const validAvatar = typeof user.avatar === 'string' && /^(?:a_)?[a-f0-9]{32}$/i.test(user.avatar);
  // Discord CDN defaults use the snowflake, without converting its 64 bits to Number.
  const source = !validId ? '/assets/account.svg' : validAvatar
    ? `https://cdn.discordapp.com/avatars/${user.id}/${user.avatar}.png?size=128`
    : `https://cdn.discordapp.com/embed/avatars/${(BigInt(user.id) >> 22n) % 6n}.png`;
  avatar.onerror = () => { avatar.onerror = null; avatar.src = '/assets/account.svg'; };
  if (avatar.getAttribute('src') !== source) avatar.src = source;
}
async function refreshMe() {
  state.me = await api('/api/me');
  const user = state.me.user;
  renderAccount(user);
  $('account-name').textContent = user.displayName || user.username;
  $('account-id').textContent = user.id;
  const verified = user.verifiedAt && Date.now() - new Date(user.verifiedAt) < state.me.features.verificationDays * 86400000;
  $('account-verification').textContent = verified ? `認証済み · ${date(user.verifiedAt)}` : '未認証または期限切れ';
  $('verification-badge').textContent = verified ? '認証済み' : user.verifiedAt ? '有効期限切れ' : '未認証';
  $('verification-badge').className = `badge ${verified ? 'light' : 'warn'}`;
  $('verification-info').textContent = `人間確認と年齢・言語の入力で認証できます。有効期間は ${state.me.features.verificationDays} 日です。サーバーごとに追加条件があります。${user.verifiedAt ? ` 前回の認証: ${date(user.verifiedAt)}` : ''}`;
  $('verify-profile-fields').hidden = !!user.hasVerificationProfile;
  $('verify-renewal-note').hidden = !user.hasVerificationProfile;
  $('edit-verification-profile').hidden = !user.hasVerificationProfile;
  $('edit-verification-profile').textContent = '生年月日・言語を変更する';
  if (user.hasVerificationProfile) $('verification-info').textContent = `登録情報は保存されています。人間確認が完了すると、認証の有効期間を ${state.me.features.verificationDays} 日間更新できます。${user.verifiedAt ? `前回の認証: ${date(user.verifiedAt)}` : '引き継いだ登録情報を使って認証できます。'}`;
  updateBirthday();
  $('mfa-badge').textContent = user.mfaEnabled ? '設定済み' : '未設定';
  $('mfa-setup').hidden = user.mfaEnabled;
  $('mfa-disable-form').hidden = !user.mfaEnabled;
  $('mfa-enrollment').hidden = true;
  $('mfa-secret').textContent = ''; $('mfa-qr').removeAttribute('src');
  $('mfa-enable-form').reset(); $('mfa-disable-form').reset();
  if (state.me.mfaPending) showOnly('mfa');
  $('admin-link').hidden = !state.me.isOwner || state.me.mfaPending;
  for (const control of document.querySelectorAll('.personal-nav button,#home-view button,#mfa-setup')) control.disabled = !!state.me.mfaPending;
  $('verify-fields').disabled = !!state.me.mfaPending;
  $('extension-issue').disabled = !!state.me.mfaPending || !user.verifiedAt || !user.hasVerificationProfile;
  $('extension-reload').disabled = !!state.me.mfaPending;
  renderHome(); return state.me;
}
function date(value) { return new Intl.DateTimeFormat('ja-JP', { dateStyle: 'short', timeStyle: 'short' }).format(new Date(value)); }
function renderGuilds() {
  $('server-picker-current').textContent = state.view === 'server' ? $('guild-name').textContent : 'サーバーを選択';
  if (!state.guildsLoaded) return;
  $('guild-list').replaceChildren();
  const query = $('guild-search').value.trim().toLocaleLowerCase();
  const guilds = state.guilds.filter(g => g.name.toLocaleLowerCase().includes(query) || g.id.includes(query));
  $('guild-count').textContent = state.guilds.length;
  $('guild-search-result').textContent = query ? `${guilds.length} / ${state.guilds.length} 件を表示` : `${state.guilds.length} 件のサーバー`;
  $('clear-guild-search').hidden = !query;
  $('server-picker-current').textContent = state.view === 'server' ? $('guild-name').textContent : 'サーバーを選択';
  if (!guilds.length) { $('guild-list').append(node('p', !state.guilds.length && state.guildIndex?.refreshing ? '管理サーバー情報を準備中…' : state.guilds.length ? '一致するサーバーがありません。' : '管理できるサーバーがありません。', 'muted small')); return; }
  for (const g of guilds) {
    const b = node('button', undefined, `guild-item${state.selectedGuildId === g.id && state.view === 'server' ? ' active' : ''}`);
    b.type = 'button'; b.dataset.guildId = g.id; b.setAttribute('aria-label', `${g.name} を管理`);
    const icon = node('span', g.name.slice(0, 1), 'guild-icon'), text = node('span', undefined, 'guild-text');
    text.append(node('strong', g.name), node('small', g.enabled ? '保護設定 有効' : g.configured ? '保護設定 停止中' : '初期設定が必要'));
    b.append(icon, text, node('span', undefined, `dot${g.enabled ? '' : ' off'}`));
    if (state.selectedGuildId === g.id && state.view === 'server') b.setAttribute('aria-current', 'page');
    b.addEventListener('click', () => loadGuild(g.id).catch(e => error(e.message)));
    $('guild-list').append(b);
  }
}
async function reloadGuilds(quiet = false) {
  if (quiet && state.guildListLoading) return;
  clearTimeout(state.guildIndexTimer); state.guildIndexTimer = null;
  const request = ++state.guildListRequest; state.guildListLoading = true; let failed = false;
  $('guild-list').setAttribute('aria-busy', 'true');
  if (!quiet) $('guild-search-result').textContent = '管理サーバーの索引を読み込み中…';
  if (!quiet) $('home-server-summary').textContent = 'サーバー一覧を読み込み中です。メンバー認証とアカウントは利用できます。';
  try {
    const data = await api('/api/guilds');
    if (request !== state.guildListRequest || !state.me) return;
    const focused = document.activeElement, focusedGuild = focused?.dataset.guildId;
    const focusContainer = focusedGuild ? (focused.closest('#guild-list') ? $('guild-list') : $('home-guild-list')) : null;
    state.guildListCheckedAt = Date.now(); state.guildListChecks++;
    state.guilds = data.guilds; state.guildIndex = data.index; state.guildsLoaded = true; renderGuilds(); renderHome();
    if (focusedGuild && !focused.isConnected) {
      const replacement = focusContainer.querySelector(`[data-guild-id="${CSS.escape(focusedGuild)}"]`);
      (replacement || document.querySelector('.personal-nav [data-view="home"]')).focus({ preventScroll: true });
    }
  } catch (e) {
    failed = true;
    if (request === state.guildListRequest) {
      $('guild-search-result').textContent = '取得できませんでした。更新ボタンから再試行できます。';
      $('home-server-summary').textContent = '一覧を取得できませんでした。「一覧を更新」から再試行してください。';
    }
    throw e;
  } finally {
    if (request === state.guildListRequest) {
      state.guildListLoading = false; $('guild-list').removeAttribute('aria-busy');
      if (state.me && !state.me.mfaPending && !document.hidden) {
        const wait = failed || state.guildIndex?.delayed ? 15000 : state.guildIndex?.refreshing ? 4000 : !state.guilds.length && state.guildListChecks < 4 ? 2000 : 30000;
        state.guildIndexTimer = setTimeout(() => reloadGuilds(true).catch(() => {}), wait);
      }
    }
  }
}
function setOptions(id, options, value, prefix = '') {
  const select = $(id); select.replaceChildren(node('option', `${prefix || (id === 'roleId' ? 'ロール' : 'チャンネル')}を選択`));
  select.firstChild.value = '';
  for (const opt of options) { const o = node('option', `${prefix}${opt.name}`); o.value = opt.id; select.append(o); }
  if (value && !options.some(o => o.id === value)) { const o = node('option', `利用できない設定 (${value})`); o.value = value; select.append(o); }
  select.value = value || '';
}
function fillForm() {
  const data = state.guild, s = data.settings;
  setOptions('roleId', data.roles, s.roleId); setOptions('notificationChannelId', data.channels, s.notificationChannelId, '#');
  for (const key of booleanFields) form.elements[key].checked = s[key];
  for (const key of ['country', 'language']) {
    if (s[key] && ![...form.elements[key].options].some(o => o.value === s[key])) { const o = node('option', s[key]); o.value = s[key]; form.elements[key].append(o); }
    form.elements[key].value = s[key] || '';
  }
  form.elements.minAge.value = s.minAge;
  form.elements.excludedUserIds.value = s.excludedUserIds.join('\n');
  const legacy = data.legacyExcludedUsernames || [];
  $('legacy-exemptions').hidden = !legacy.length;
  $('legacy-exemptions-list').textContent = legacy.join(' / ');
  $('legacy-exemptions-reviewed').checked = false;
  form.elements.blockVpn.disabled = true;
  form.elements.country.disabled = !state.me.features.ipRisk && !s.country;
  form.elements.antiSpam.disabled = !state.me.features.antiSpam && !s.antiSpam;
  $('spam-hint').textContent = state.me.features.antiSpam ? '成人向けキーワード・招待リンク・@everyone の組み合わせを検出し、削除と最大 5 分のタイムアウトを行います。' : '現在は利用できません。旧設定がオンの場合はオフにして保存してください。利用開始には運営者によるメッセージ取得の設定が必要です。';
  $('vpn-hint').textContent = '通常の画面では変更できません。保存済みの設定を表示しています。' + (state.me.features.ipRisk ? '有効な場合、VPN・プロキシと判定された接続にはロールを付与せず、判定できない場合は認証を保留します。' : 'IP 情報サービスは未設定です。利用開始には運営者による設定が必要です。');
  $('feature-status').textContent = `国・地域 / VPN 判定: ${state.me.features.ipRisk ? '利用可能' : '未設定'}　｜　スパム検出: ${state.me.features.antiSpam ? '利用可能' : '利用できません'}`;
  $('role-help').textContent = data.roles.length ? '認証に通ったメンバーへ付与するロールです。Discord 側で、このロールに閲覧を許可するチャンネルを設定してください。BOT より下位の、安全なロールだけが表示されます。' : '選択できるロールがありません。Discord で認証用ロールを作り、BOT のロールをその上に配置し、「ロールの管理」権限を付けてから「最新の状態」を押してください。';
  $('exemption-details').open = !!s.excludedUserIds.length || !!legacy.length;
  state.dirty = false; $('settings-conflict').hidden = true; updateDirty();
}
function readForm() {
  const out = { version: state.guild.settings.version };
  for (const key of booleanFields) out[key] = form.elements[key].checked;
  for (const key of nullableFields) out[key] = form.elements[key].value || null;
  out.minAge = Number(form.elements.minAge.value);
  out.excludedUserIds = form.elements.excludedUserIds.value.split(/[\s,]+/).map(v => v.trim()).filter(Boolean);
  return out;
}
function updateDirty() {
  $('save-label').textContent = state.dirty ? '保存されていない変更があります' : '保存済み';
  $('save-hint').textContent = state.dirty ? '保存すると認証条件とロールの更新が始まります。' : '変更するとここから保存できます。';
  $('save-settings').disabled = !state.dirty || state.saving;
  $('reset-settings').disabled = !state.dirty || state.saving;
  $('pending-changes').hidden = !state.dirty || state.tab === 'settings';
  $('save-bar').classList.toggle('dirty', state.dirty);
  $('channel-field').hidden = form.elements.notifyOwner.checked;
  $('notificationChannelId').required = !form.elements.notifyOwner.checked;
  $('roleId').required = form.elements.enabled.checked;
  const draft = readForm(), warnings = [];
  if (draft.enabled && !state.guild.roles.some(r => r.id === draft.roleId)) warnings.push('認証ロールを選んでください。');
  if (draft.enabled && state.guild.checks.some(c => c.label === 'ロールの管理' && !c.ok)) warnings.push('Discord 側で BOT に「ロールの管理」を許可してください。');
  if (!state.me.features.ipRisk && (draft.blockVpn || draft.country)) warnings.push('IP 判定が未設定のため、この条件では保存できません。運営者に IP 情報サービスの設定を確認してください。');
  if (!state.me.features.antiSpam && draft.antiSpam) warnings.push('スパム検出は利用できません。オフにしてください。');
  if (!draft.notifyOwner && !state.guild.channels.some(c => c.id === draft.notificationChannelId)) warnings.push('通知チャンネルを選ぶか、所有者への DM 通知をオンにしてください。');
  if (draft.enabled && state.guild.legacyExcludedUsernames?.length && !$('legacy-exemptions-reviewed').checked) warnings.push('旧データの免除リストを確認してください。');
  $('settings-guidance').textContent = warnings.join(' '); $('settings-guidance').hidden = !warnings.length;
  $('settings-preview').textContent = draft.enabled ? `認証ロール: ${$('roleId').selectedOptions[0]?.textContent || '未選択'}。${draft.minAge} 歳以上${draft.blockBlacklist ? '・ブラックリスト照合' : ''}${draft.requireMfa ? '・二段階認証必須' : ''}${draft.blockVpn ? '・VPN 制限' : ''}${draft.country ? `・国 ${draft.country}` : ''}${draft.language ? `・言語 ${draft.language}` : ''}。免除 ${draft.excludedUserIds.length} 人。認証の有効期間は ${state.me.features.verificationDays} 日です。` : '保護は停止状態です。保存しても新たな認証ロールの付与は始まりません。これまで管理していたロールがある場合は解除します。';
  renderChanges();
}
const settingsLabels = { enabled: 'サーバー保護', notifyOwner: '所有者への DM 通知', blockBlacklist: 'ブラックリスト照合', blockVpn: 'VPN・プロキシ制限', requireMfa: '二段階認証の必須化', antiSpam: 'スパム検出', roleId: '認証ロール', notificationChannelId: '通知チャンネル', minAge: '最低年齢', country: '国・地域', language: '言語', excludedUserIds: '認証免除 ID' };
function settingValue(key, value) {
  if (booleanFields.includes(key)) return value ? '有効' : '無効';
  if (key === 'minAge') return `${value} 歳`;
  if (key === 'excludedUserIds') return value.length ? value.join('、') : 'なし';
  if (key === 'roleId' || key === 'notificationChannelId') return (key === 'roleId' ? state.guild.roles : state.guild.channels).find(o => o.id === value)?.name || value || '未選択';
  return value || '制限しない';
}
function renderChanges() {
  const draft = readForm(), saved = state.guild.settings, changes = [];
  for (const [key, label] of Object.entries(settingsLabels)) {
    if (JSON.stringify(draft[key]) === JSON.stringify(saved[key])) continue;
    const li = node('li'); li.append(node('strong', label), node('span', `${settingValue(key, saved[key])} → ${settingValue(key, draft[key])}`)); changes.push(li);
  }
  if ($('legacy-exemptions-reviewed').checked) changes.push(node('li', '旧データの免除名: 確認済みとしてリストから削除'));
  $('settings-changes').replaceChildren(...changes); $('settings-no-changes').hidden = !!changes.length;
  $('settings-changes-heading').textContent = `今回の変更（${changes.length} 件）`;
}

function renderOverview() {
  const d = state.guild, s = d.settings;
  $('guild-name').textContent = d.guild.name;
  $('guild-subtitle').replaceChildren(node('span', `サーバー ID: ${d.guild.id}`), node('span', `確認: ${date(new Date())}`));
  $('member-count').textContent = new Intl.NumberFormat('ja-JP').format(d.guild.memberCount);
  $('settings-count').textContent = d.events.find(e => e.action === 'settings.updated')?.count || 0;
  $('spam-count').textContent = d.events.find(e => e.action === 'moderation.spam')?.count || 0;
  $('protection-status').textContent = s.enabled ? '● 保護設定 有効' : s.version ? '○ 保護設定 停止中' : '○ セットアップ待ち';
  $('status-title').textContent = s.enabled ? 'サーバー保護は有効です' : s.version ? 'サーバー保護は停止中です' : '認証ロールを設定してください';
  $('status-description').textContent = s.enabled ? '認証したメンバーに、設定した条件に応じてロールを付与します。反映状況は下の同期状態で確認できます。' : '認証ロールを選んで、サーバーに合う保護ルールを設定してください。';
  const checks = [
    { label: '認証ロールの選択', ok: d.roles.some(r => r.id === s.roleId) },
    ...d.checks.filter(c => s.antiSpam || c.label === 'ロールの管理'),
    { label: '保護設定の有効化', ok: s.enabled }
  ];
  $('setup-checks').replaceChildren(...checks.map(c => { const li = node('li'); li.append(node('span', c.ok ? '✓' : '!', `check-icon${c.ok ? '' : ' missing'}`), node('span', `${c.label}${c.ok ? ' · OK' : ' · 要確認'}`)); return li; }));
  $('sync-status').textContent = !d.job ? (s.version ? '待機中の更新はありません。' : '設定を保存すると同期が始まります。') : d.job.last_error ? d.job.last_error : d.job.locked_until ? 'メンバーのロールを更新中です。' : 'ロールの更新を待機しています。';
  $('sync-roles').disabled = !s.version;
}
function prepareGuildShell(id, tab) {
  state.selectedGuildId = id; state.guild = null; state.guildLoading = true;
  state.dirty = false; state.nextAudit = null; ++state.auditRequest;
  const known = state.guilds.find(g => g.id === id);
  $('guild-name').textContent = known?.name || 'サーバー管理';
  $('guild-subtitle').replaceChildren(node('span', `サーバー ID: ${id}`), node('span', '確認: 読み込み中…'));
  $('protection-status').textContent = '確認中'; $('status-title').textContent = 'サーバー保護を確認しています';
  $('status-description').textContent = '設定と権限を読み込み、この場所に表示します。';
  for (const key of ['member-count', 'settings-count', 'spam-count']) $(key).textContent = '—';
  $('setup-checks').replaceChildren(...['認証ロール', 'BOT の権限', '保護設定'].map(label => {
    const item = node('li'); item.append(node('span', '…', 'check-icon'), node('span', `${label}を確認中`)); return item;
  }));
  $('sync-status').textContent = 'ロールの反映状態を確認中…'; $('sync-roles').disabled = true;
  form.reset(); setOptions('roleId', [], null); setOptions('notificationChannelId', [], null, '#');
  $('settings-fields').disabled = true; $('save-settings').disabled = true; $('reset-settings').disabled = true;
  $('legacy-exemptions').hidden = true; $('settings-conflict').hidden = true; $('settings-guidance').hidden = true;
  $('settings-preview').textContent = '保存済みの設定を読み込み中です。'; $('settings-changes').replaceChildren(); $('settings-no-changes').hidden = true;
  $('save-label').textContent = '設定を読み込み中'; $('save-hint').textContent = '確認が終わると設定を変更できます。'; $('save-bar').classList.remove('dirty');
  $('feature-status').textContent = '利用できる機能を確認しています。'; $('role-help').textContent = '選択できるロールを読み込み中です。';
  $('server-feedback').dataset.state = 'loading'; $('server-load-status').textContent = state.me ? 'サーバーの設定と最新の権限を確認中…' : 'ログイン状態を確認中…';
  $('retry-guild').disabled = true; $('refresh-server').disabled = !state.me;
  for (const panel of ['overview', 'settings', 'audit']) $(`${panel}-panel`).setAttribute('aria-busy', 'true');
  $('audit-table').removeAttribute('aria-busy'); $('audit-body').replaceChildren(); $('audit-empty').hidden = true; $('audit-more').hidden = true; $('audit-status').textContent = 'サーバーの権限を確認してから履歴を読み込みます。';
  showOnly('server'); setTab(tab, false); renderGuilds();
}
async function loadGuild(id, force = false, requestedTab = null, route = true) {
  if (!state.me || state.me.mfaPending || (!force && !discard())) return;
  clearMessages(); state.guildController?.abort();
  const controller = new AbortController(); state.guildController = controller;
  const requestId = ++state.request, tab = requestedTab || (force ? state.tab : 'overview');
  prepareGuildShell(id, tab);
  if (route) writeRoute();
  if (matchMedia('(max-width:720px)').matches) $('server-picker').open = false;
  if (!force) focusPage();
  try {
    await afterPagePaint();
    if (requestId !== state.request) return;
    const data = await api(`/api/guilds/${encodeURIComponent(id)}`, { signal: controller.signal });
    if (requestId !== state.request || state.view !== 'server' || state.selectedGuildId !== id) return;
    state.guild = data; state.guildLoading = false;
    $('settings-fields').disabled = false; fillForm(); renderOverview(); renderGuilds();
    for (const panel of ['overview', 'settings', 'audit']) $(`${panel}-panel`).removeAttribute('aria-busy');
    $('server-feedback').dataset.state = 'ready'; $('server-load-status').textContent = '最新の情報を表示しています。変更は保存すると反映されます。';
    setTab(state.tab, false);
  } catch (e) {
    if (requestId !== state.request || state.view !== 'server' || state.selectedGuildId !== id) return;
    state.guildLoading = false;
    for (const panel of ['overview', 'settings', 'audit']) $(`${panel}-panel`).removeAttribute('aria-busy');
    $('server-feedback').dataset.state = 'error'; $('server-load-status').textContent = e.message; $('retry-guild').disabled = false;
    $('save-label').textContent = '設定を取得できませんでした'; $('save-hint').textContent = '再試行してから設定を変更してください。';
  } finally { if (requestId === state.request) state.guildController = null; }
}
function setTab(tab, route = true) {
  if (!['overview', 'settings', 'audit'].includes(tab)) tab = 'overview';
  state.tab = tab;
  for (const t of ['overview', 'settings', 'audit']) $(`${t}-panel`).hidden = t !== tab;
  document.querySelectorAll('.tabs [data-tab]').forEach(b => { b.classList.toggle('active', b.dataset.tab === tab); if (b.dataset.tab === tab) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current'); });
  $('pending-changes').hidden = !state.dirty || tab === 'settings';
  if (route) writeRoute();
  if (tab === 'audit' && state.guild) loadAudit().catch(e => { if (state.view === 'server' && state.tab === 'audit') error(e.message); });
}
const actionLabels = { 'settings.updated': '保護設定を更新', 'moderation.spam': 'スパムを検出', 'roles.synced': 'ロール同期 完了', 'roles.failed': 'ロール同期 エラー', 'roles.queued': 'ロール同期を要求', 'migration.imported': 'MIRAI データを移行', 'blacklist.removed': 'ブラックリスト登録を解除' };
async function loadAudit(more = false) {
  if (!state.guild) return;
  const request = ++state.auditRequest, guildId = state.guild.guild.id, filter = $('audit-filter').value;
  const query = new URLSearchParams();
  if (more && state.nextAudit) query.set('before', state.nextAudit);
  if (filter) query.set('action', filter);
  if (!more) { $('audit-body').replaceChildren(); $('audit-empty').hidden = true; $('audit-more').hidden = true; }
  $('audit-table').setAttribute('aria-busy', 'true'); $('audit-status').textContent = '操作履歴を読み込み中…'; $('audit-more').disabled = true;
  try {
    await afterPagePaint();
    if (request !== state.auditRequest || state.view !== 'server' || state.tab !== 'audit') return;
    const data = await api(`/api/guilds/${guildId}/audit?${query}`);
    if (request !== state.auditRequest || state.view !== 'server' || state.guild?.guild.id !== guildId || $('audit-filter').value !== filter) return;
    if (!more) $('audit-body').replaceChildren();
    for (const event of data.events) {
      const row = node('tr');
      const detail = event.action === 'settings.updated' ? `設定バージョン ${event.details.version}` : ['roles.synced', 'roles.failed'].includes(event.action) ? `付与 ${event.details.granted || 0} / 解除 ${event.details.removed || 0}${event.action === 'roles.failed' ? ` / 失敗 ${event.details.failed || 0}${event.details.invalidRole ? ' / 認証ロールを要確認' : ''}` : ''}` : event.action === 'moderation.spam' ? `チャンネル ${event.details.channelId}` : event.action === 'blacklist.removed' ? `${event.details.userId} / ${event.details.reason}` : event.action === 'migration.imported' ? '保護停止状態で取り込み' : '—';
      [date(event.created_at), actionLabels[event.action] || event.action, event.actor_id || 'AZ-MIRAI BOT', detail].forEach((value, index) => { const cell = node('td', value); cell.dataset.label = ['日時', '操作', '実行者', '詳細'][index]; row.append(cell); });
      $('audit-body').append(row);
    }
    state.nextAudit = data.next; $('audit-more').hidden = !data.next; $('audit-empty').hidden = $('audit-body').children.length > 0;
    $('audit-status').textContent = `${$('audit-body').children.length} 件を表示${data.next ? '。続きがあります。' : '。'} ${filter ? actionLabels[filter] : 'すべての操作'}`;
  } catch (e) {
    if (request !== state.auditRequest || state.view !== 'server' || state.tab !== 'audit') return;
    $('audit-status').textContent = '履歴を取得できませんでした。種類を選び直すか、最新の状態に更新してください。';
    throw e;
  } finally {
    if (request === state.auditRequest) { $('audit-table').removeAttribute('aria-busy'); $('audit-more').disabled = false; }
  }
}
let captchaPromise;
function initCaptcha() {
  if (state.captchaId !== null) return;
  if (!captchaPromise) captchaPromise = new Promise((resolve, reject) => {
    const script = document.createElement('script'); script.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
    script.onload = resolve; script.onerror = () => { captchaPromise = null; script.remove(); reject(new Error('人間確認を読み込めません。ネットワークやブラウザーの拡張機能を確認し、画面を開き直してください。')); };
    document.head.append(script);
  });
  captchaPromise.then(() => {
    if (state.captchaId !== null) return;
    state.captchaId = window.turnstile.render('#captcha', { sitekey: state.me.features.siteKey, action: 'verify', language: 'ja', size: $('captcha').clientWidth < 300 ? 'compact' : 'flexible',
      callback: value => {
        state.captchaToken = value; updateBirthday(); $('captcha-status').textContent = '人間確認が完了しました。';
        if (state.view === 'verify' && state.me.user.hasVerificationProfile && $('verify-profile-fields').hidden && !state.renewalSubmitted) {
          state.renewalSubmitted = true;
          queueMicrotask(() => { if (state.view === 'verify' && !state.verifying) $('verify-form').requestSubmit(); });
        }
      },
      'expired-callback': () => { state.captchaToken = ''; $('verify-submit').disabled = true; $('captcha-status').textContent = '人間確認の有効期限が切れました。もう一度確認してください。'; },
      'error-callback': () => { state.captchaToken = ''; $('verify-submit').disabled = true; $('captcha-status').textContent = '人間確認に接続できません。時間をおいて再試行してください。'; }
    });
  }).catch(e => error(e.message));
}
function personalView(view, route = true, focus = true) {
  if (!state.me || state.me.mfaPending || !discard()) return;
  clearMessages(); ++state.request; ++state.auditRequest; state.guildController?.abort(); state.guildController = null; showOnly(view); renderGuilds(); renderHome();
  if (route) writeRoute(); if (focus) focusPage();
  if (view === 'home') refreshGuildsIfStale();
  if (view === 'account') afterPagePaint().then(() => { if (state.view === 'account') loadExtensionDevices(); });
  if (view === 'verify') {
    delete document.documentElement.dataset.azVerificationCompletedAt;
    const request = state.request;
    afterPagePaint().then(() => {
    if (request !== state.request || state.view !== 'verify') return;
    state.renewalSubmitted = false;
    if (state.captchaId !== null) { state.captchaToken = ''; updateBirthday(); window.turnstile.reset(state.captchaId); }
    else initCaptcha();
    });
  }
}
document.querySelectorAll('[data-view]').forEach(b => b.addEventListener('click', () => personalView(b.dataset.view)));
document.querySelectorAll('[data-tab]').forEach(b => b.addEventListener('click', e => { e.preventDefault(); if (state.me && state.selectedGuildId) setTab(b.dataset.tab); }));
$('guild-search').addEventListener('input', renderGuilds);
$('clear-guild-search').addEventListener('click', () => { $('guild-search').value = ''; renderGuilds(); $('guild-search').focus(); });
const mobileLayout = matchMedia('(max-width:720px)');
function resizePicker() { $('server-picker').open = !mobileLayout.matches; $('server-picker').querySelector('summary').tabIndex = mobileLayout.matches ? 0 : -1; }
mobileLayout.addEventListener('change', resizePicker); resizePicker();
$('server-picker').querySelector('summary').addEventListener('click', e => { if (!mobileLayout.matches) e.preventDefault(); else if (!$('server-picker').open) refreshGuildsIfStale(5000); });
$('reload-conflict').addEventListener('click', e => action(e.currentTarget, async () => { if (discard()) await loadGuild(state.selectedGuildId, true); }));
$('retry-guild').addEventListener('click', () => loadGuild(state.selectedGuildId, true));
$('retry-startup').addEventListener('click', e => action(e.currentTarget, boot));
for (const id of ['reload-guilds', 'home-reload-guilds']) $(id).addEventListener('click', e => action(e.currentTarget, () => reloadGuilds()));
$('refresh-server').addEventListener('click', e => action(e.currentTarget, async () => { if (discard()) await loadGuild(state.selectedGuildId, true); }));
$('logout').addEventListener('click', e => action(e.currentTarget, async () => { if (!discard()) return; await api('/api/logout', { method: 'POST', body: '{}' }); location.href = '/'; }));
$('sync-roles').addEventListener('click', e => {
  if (!state.guild || state.guildLoading) return;
  const guildId = state.guild.guild.id, request = state.request;
  action(e.currentTarget, async () => {
    try { await api(`/api/guilds/${guildId}/sync`, { method: 'POST', body: '{}' }); }
    catch (problem) { if (request === state.request) throw problem; return; }
    if (request !== state.request || state.view !== 'server') return;
    $('sync-status').textContent = '再同期を受け付けました。反映には時間がかかる場合があります。'; toast('ロールの再同期を受け付けました。');
  });
});
form.addEventListener('input', () => {
  if (!state.guild) return;
  const now = readForm(), old = state.guild.settings;
  state.dirty = Object.keys(now).some(k => JSON.stringify(now[k]) !== JSON.stringify(old[k])) || $('legacy-exemptions-reviewed').checked; updateDirty();
});
$('reset-settings').addEventListener('click', () => { fillForm(); clearMessages(); });
form.addEventListener('submit', async e => {
  e.preventDefault(); if (!state.guild || state.guildLoading || state.saving || !state.dirty) return;
  const data = readForm();
  const legacyReviewed = $('legacy-exemptions-reviewed').checked;
  if (data.enabled && state.guild.legacyExcludedUsernames?.length && !legacyReviewed) { error('旧データの免除リストを確認してから、確認チェックを入れてください。'); return; }
  if (data.excludedUserIds.some(id => !/^\d{17,20}$/.test(id)) || data.excludedUserIds.length > 100 || new Set(data.excludedUserIds).size !== data.excludedUserIds.length) { $('exemption-details').open = true; $('excludedUserIds').focus(); error('認証免除 ID は、重複しない 17〜20 桁の数字を最大 100 件入力してください。'); return; }
  state.saving = true; ++state.request;
  $('settings-fields').disabled = true; $('reset-settings').disabled = true;
  await action($('save-settings'), async () => {
    let result;
    try { result = await api(`/api/guilds/${state.guild.guild.id}/settings`, { method: 'PUT', body: JSON.stringify(data), headers: { 'X-Legacy-Exemptions-Reviewed': String(legacyReviewed) } }); }
    catch (e) { if (e.status === 409) $('settings-conflict').hidden = false; throw e; }
    if (legacyReviewed) state.guild.legacyExcludedUsernames = [];
    state.guild.settings = result.settings; state.guild.job = { locked_until: null }; fillForm();
    const updated = state.guild.events.find(e => e.action === 'settings.updated');
    if (updated) updated.count++; else state.guild.events.push({ action: 'settings.updated', count: 1 });
    renderOverview();
    const entry = state.guilds.find(g => g.id === state.guild.guild.id); if (entry) { entry.enabled = result.settings.enabled; entry.configured = true; renderGuilds(); renderHome(); }
    toast(result.message);
  });
  state.saving = false; $('settings-fields').disabled = false; updateDirty();
});
$('audit-filter').addEventListener('change', () => loadAudit().catch(e => error(e.message)));
$('audit-more').addEventListener('click', e => action(e.currentTarget, () => loadAudit(true)));
for (const [id, endpoint] of [['mfa-login-form', 'login'], ['mfa-enable-form', 'enable'], ['mfa-disable-form', 'disable']]) {
  $(id).addEventListener('submit', e => {
    e.preventDefault(); const f = e.currentTarget;
    action(f.querySelector('button'), async () => {
      await api(`/api/mfa/${endpoint}`, { method: 'POST', body: JSON.stringify({ code: f.elements.code.value }) });
      await refreshMe();
      if (endpoint === 'login') await boot();
      else { personalView('account'); toast(endpoint === 'enable' ? '二段階認証を設定しました。ほかのセッションを終了しました。' : '二段階認証を無効化しました。ほかのセッションを終了しました。'); }
    });
  });
}
$('mfa-setup').addEventListener('click', e => action(e.currentTarget, async () => { const result = await api('/api/mfa/setup', { method: 'POST', body: '{}' }); $('mfa-secret').textContent = result.secret; $('mfa-qr').src = result.qrCode; $('mfa-enrollment').hidden = false; $('enable-code').focus(); }));
let extensionRequest = 0;
async function loadExtensionDevices() {
  const request = state.request, load = ++extensionRequest;
  $('extension-device-status').textContent = '連携一覧を読み込み中…';
  try {
    const { devices } = await api('/api/extension/devices');
    if (request !== state.request || load !== extensionRequest || state.view !== 'account') return;
    $('extension-devices').replaceChildren();
    $('extension-device-status').textContent = devices.length ? `${devices.length} 件の拡張機能が連携しています。` : '連携している拡張機能はありません。';
    for (const device of devices) {
      const row = node('div', undefined, 'extension-device'), description = node('p', `登録: ${date(device.created_at)} · 最終更新: ${device.last_used_at ? date(device.last_used_at) : '未実行'}`, 'hint');
      const button = node('button', '連携を解除', 'button subtle'); button.type = 'button';
      button.setAttribute('aria-label', `${date(device.created_at)} に登録した拡張機能の連携を解除`);
      button.addEventListener('click', () => action(button, async () => { await api(`/api/extension/devices/${device.id}`, { method: 'DELETE', body: '{}' }); await loadExtensionDevices(); toast('拡張機能の連携を解除しました。'); }));
      row.append(description, button); $('extension-devices').append(row);
    }
  } catch { if (request === state.request && load === extensionRequest && state.view === 'account') $('extension-device-status').textContent = '連携一覧を読み込めません。「連携一覧を更新」で再試行できます。'; }
}
$('extension-reload').addEventListener('click', event => action(event.currentTarget, loadExtensionDevices));
$('extension-issue').addEventListener('click', event => action(event.currentTarget, async () => {
  const request = state.request;
  const result = await api('/api/extension/devices', { method: 'POST', body: '{}' });
  if (request !== state.request || state.view !== 'account') return;
  $('extension-key').value = result.token; $('extension-key-wrap').hidden = false; await loadExtensionDevices();
}));
$('extension-copy').addEventListener('click', event => action(event.currentTarget, async () => {
  if (navigator.clipboard?.writeText) { await navigator.clipboard.writeText($('extension-key').value); toast('連携キーをコピーしました。'); }
  else { $('extension-key').type = 'text'; $('extension-key').focus(); $('extension-key').select(); toast('連携キーを選択しました。コピーして拡張機能に保存してください。'); }
}));
function updateBirthday() {
  if (state.me?.user.hasVerificationProfile && $('verify-profile-fields').hidden) {
    $('birthday').required = false; $('birthday').setCustomValidity(''); $('birthday').setAttribute('aria-invalid', 'false');
    $('birthday-warning').hidden = true; $('verify-submit').disabled = !state.captchaToken; return true;
  }
  $('birthday').required = true;
  const input = $('birthday'), guidance = birthdayGuidance(input.value);
  $('birthday-warning').textContent = guidance.message;
  $('birthday-warning').hidden = !guidance.message;
  input.setAttribute('aria-invalid', String(!!input.value && !guidance.valid));
  input.setCustomValidity(guidance.valid ? '' : guidance.message || '生年月日を入力してください。');
  $('verify-submit').disabled = !state.captchaToken || !guidance.valid;
  return guidance.valid;
}
$('birthday').max = new Date().toISOString().slice(0, 10);
for (const event of ['input', 'change']) $('birthday').addEventListener(event, updateBirthday);
updateBirthday();
$('edit-verification-profile').addEventListener('click', () => {
  $('verify-profile-fields').hidden = !$('verify-profile-fields').hidden;
  $('edit-verification-profile').textContent = $('verify-profile-fields').hidden ? '生年月日・言語を変更する' : '保存済みの登録情報を使う';
  updateBirthday(); if (!$('verify-profile-fields').hidden) $('birthday').focus();
});
$('verify-form').addEventListener('submit', e => {
  e.preventDefault(); const f = e.currentTarget;
  if (state.verifying) return;
  if (!updateBirthday()) { $('birthday').focus(); $('birthday').reportValidity(); return; }
  state.verifying = true; state.renewalSubmitted = true;
  action($('verify-submit'), async () => {
    try {
      const payload = { captchaToken: state.captchaToken };
      if (!$('verify-profile-fields').hidden) Object.assign(payload, { birthday: f.elements.birthday.value, language: f.elements.language.value });
      const result = await api('/api/verify', { method: 'POST', body: JSON.stringify(payload) });
      f.elements.birthday.value = ''; updateBirthday(); await refreshMe();
      personalView('account', false); writeRoute(true);
      document.documentElement.dataset.azVerificationCompletedAt = String(Date.now());
      toast(result.message);
    } finally { state.captchaToken = ''; if (state.captchaId !== null) window.turnstile.reset(state.captchaId); }
  }).then(() => { state.verifying = false; updateBirthday(); });
});
window.addEventListener('beforeunload', e => { if (state.dirty) { e.preventDefault(); e.returnValue = ''; } });
function refreshGuildsIfStale(maxAge = 15000) {
  if (state.me && !state.me.mfaPending && !document.hidden && Date.now() - state.guildListCheckedAt >= maxAge) reloadGuilds(true).catch(() => {});
}
document.addEventListener('visibilitychange', () => { clearTimeout(state.guildIndexTimer); if (!document.hidden) refreshGuildsIfStale(0); });
window.addEventListener('focus', () => refreshGuildsIfStale());
window.addEventListener('pagehide', () => clearTimeout(state.guildIndexTimer));
function network() { $('connection').hidden = navigator.onLine; $('connection').replaceChildren(node('span', undefined, `dot${navigator.onLine ? '' : ' off'}`), node('span', navigator.onLine ? 'オンライン' : 'オフライン')); }
window.addEventListener('online', () => { network(); refreshGuildsIfStale(0); }); window.addEventListener('offline', network); network();
async function applyRoute(focus = true) {
  const params = new URL(location.href).searchParams, guild = params.get('guild');
  if (guild && /^\d{17,20}$/.test(guild)) await loadGuild(guild, false, params.get('tab') || 'overview', false);
  else personalView(['home', 'verify', 'account'].includes(params.get('view')) ? params.get('view') : 'home', false, focus);
}
let skipPop = false;
state.routeIndex = Number.isInteger(history.state?.azIndex) ? history.state.azIndex : 0;
history.replaceState({ ...history.state, azIndex: state.routeIndex }, '', location.href);
window.addEventListener('popstate', async e => {
  if (skipPop) { skipPop = false; return; }
  const destination = e.state?.azIndex ?? 0;
  if (!discard()) {
    const delta = state.routeIndex - destination;
    if (delta) { skipPop = true; history.go(delta); }
    return;
  }
  state.routeIndex = destination;
  try { await applyRoute(); } catch (e) { error(e.message); }
});
async function boot() {
  $('startup-recovery').hidden = true;
  try {
    await afterPagePaint();
    await refreshMe(); if (state.me.mfaPending) return;
    // Personal tasks and direct server links do not wait for the complete server list.
    const list = reloadGuilds().catch(e => { if (state.me) error(e.message); });
    const page = applyRoute(false);
    writeRoute(true);
    await page;
    await list;
  } catch (e) {
    if (e.status === 401) { clearMessages(); return; }
    $('startup-recovery').hidden = false; error(e.message);
  }
}
const initialParams = new URL(location.href).searchParams;
if (/^\d{17,20}$/.test(initialParams.get('guild') || '')) prepareGuildShell(initialParams.get('guild'), initialParams.get('tab') || 'overview');
else showOnly(['home', 'verify', 'account'].includes(initialParams.get('view')) ? initialParams.get('view') : 'home');
boot();
