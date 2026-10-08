'use strict';
if (typeof importScripts === 'function') importScripts('core.js');
const ext = globalThis.browser || globalThis.chrome, core = globalThis.AZMiraiRenewal;
let queue = Promise.resolve(), renewing = false;
function serial(work) { const next = queue.then(() => work()); queue = next.catch(() => {}); return next; }
async function read() {
  const data = await ext.storage.local.get(['settings', 'progress', 'credential']);
  return { settings: { ...core.defaults, ...data.settings }, progress: { kind: 'idle', lastSuccessAt: null, lastAttemptAt: null, retryAt: null, ...data.progress }, credential: data.credential || null };
}
async function progress(value) {
  const next = { ...(await read()).progress, ...value, active: null, updatedAt: Date.now() };
  await ext.storage.local.set({ progress: next });
  // Background failures stay silent. Status is available only when the user opens the popup.
  await ext.action.setBadgeText({ text: '' });
  await ext.action.setTitle({ title: 'AZ-MIRAI 自動再認証' });
  return next;
}
async function schedule(reset = false) {
  const { settings, progress: state } = await read();
  await ext.alarms.clear(core.watchdog); // Remove the tab-based protocol's obsolete alarm.
  if (!settings.enabled || !settings.origin) { await ext.alarms.clear(core.alarm); await ext.alarms.clear(core.retry); return; }
  const alarm = await ext.alarms.get(core.alarm);
  if (reset || !alarm || alarm.periodInMinutes !== settings.intervalMinutes) {
    await ext.alarms.create(core.alarm, { delayInMinutes: reset ? 1 : Math.max(1, settings.intervalMinutes - (Date.now() - (state.lastAttemptAt || 0)) / 60000), periodInMinutes: settings.intervalMinutes });
  }
  if (state.retryAt && !await ext.alarms.get(core.retry)) await ext.alarms.create(core.retry, { when: Math.max(Date.now() + 60000, state.retryAt) });
}
async function json(origin, route, options = {}) {
  const controller = new AbortController(), timeout = setTimeout(() => controller.abort(), 20000);
  try {
    const response = await fetch(origin + route, { credentials: 'omit', cache: 'no-store', redirect: 'error', ...options, signal: controller.signal });
    const retryAfter = response.headers.get('Retry-After');
    if (!response.ok) { const error = new Error('Background request failed'); error.status = response.status; error.retryAfter = retryAfter; throw error; }
    return await response.json();
  } finally { clearTimeout(timeout); }
}
async function link(settings) {
  // Enrollment reuses an already completed website login once. No page is opened.
  const me = await json(settings.origin, '/api/me', { credentials: 'include' });
  if (me.mfaPending || !me.user?.hasVerificationProfile || !me.user?.verifiedAt || !me.csrfToken) { const error = new Error('Not linked'); error.status = 409; throw error; }
  const result = await json(settings.origin, '/api/extension/link', { method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': me.csrfToken }, body: '{}' });
  if (!result.ok || !core.validToken(result.token)) throw new Error('Invalid linking response');
  const credential = { origin: settings.origin, token: result.token };
  await ext.storage.local.set({ credential });
  return credential;
}
async function begin(manual = false) {
  if (renewing) return;
  const { settings, progress: state } = await read();
  if (!settings.origin || (!manual && !settings.enabled)) return;
  if (state.retryAt > Date.now()) return;
  if (state.lastAttemptAt && Date.now() - state.lastAttemptAt < 1000) return;
  if (!await ext.permissions.contains({ origins: [core.permission(settings.origin)] })) { await progress({ kind: 'permission' }); return; }
  renewing = true;
  let credential = (await read()).credential;
  const recoveryAt = Date.now() + 120000;
  await progress({ kind: 'waiting', lastAttemptAt: Date.now(), retryAt: recoveryAt });
  if (settings.enabled) await ext.alarms.create(core.retry, { when: recoveryAt });
  try {
    if (globalThis.navigator?.onLine === false) throw new Error('Offline');
    if (!credential || credential.origin !== settings.origin) credential = await link(settings);
    const result = await json(settings.origin, '/api/extension/renew', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${credential.token}` }, body: '{}' });
    const completedAt = Date.parse(result.completedAt);
    if (!result.ok || !Number.isFinite(completedAt)) throw new Error('Invalid renewal response');
    await progress({ kind: 'success', lastSuccessAt: completedAt, retryAt: null });
    await ext.alarms.clear(core.retry);
  } catch (problem) {
    let seconds = Number(problem.retryAfter);
    if (!Number.isFinite(seconds) || seconds <= 0) seconds = Math.max(0, (Date.parse(problem.retryAfter) - Date.now()) / 1000) || 300;
    seconds = Math.min(86400, Math.max(60, seconds));
    const kind = problem.status === 401 || problem.status === 403 || problem.status === 409 ? (credential ? 'unlinked' : 'linking') : globalThis.navigator?.onLine === false ? 'offline' : 'error';
    const retryAt = Date.now() + seconds * 1000;
    await progress({ kind, retryAt });
    if (settings.enabled) await ext.alarms.create(core.retry, { when: retryAt });
    // Never open a tab, notification, permission prompt, captcha or login flow here.
    // Retain invalid credentials: silently issuing a replacement would undo revocation.
  } finally { renewing = false; }
}
async function handle(message, sender) {
  if (sender.id !== ext.runtime.id || sender.url !== ext.runtime.getURL('popup.html') || sender.frameId > 0) return { ok: false };
  if (message?.type === 'get-state') { const { settings, progress: state, credential } = await read(); return { ok: true, settings, progress: state, linked: credential?.origin === settings.origin, alarm: await ext.alarms.get(core.alarm) }; }
  if (message?.type === 'save-settings') {
    const settings = core.settings(message.settings), previous = await read();
    if (message.token && !core.validToken(message.token)) throw new Error('Invalid token');
    if (!await ext.permissions.contains({ origins: [core.permission(settings.origin)] })) throw new Error('Permission denied');
    if (previous.settings.origin !== settings.origin) await ext.storage.local.remove('credential');
    if (message.token) await ext.storage.local.set({ credential: { origin: settings.origin, token: message.token } });
    await ext.storage.local.set({ settings });
    await progress({ kind: settings.enabled ? 'scheduled' : 'idle', retryAt: null, ...(message.token ? { lastAttemptAt: null } : {}), ...(previous.settings.origin !== settings.origin ? { lastSuccessAt: null, lastAttemptAt: null } : {}) });
    await ext.alarms.clear(core.retry); await schedule(true);
    if (previous.settings.origin && previous.settings.origin !== settings.origin) await ext.permissions.remove({ origins: [core.permission(previous.settings.origin)] });
    return { ok: true };
  }
  if (message?.type === 'renew-now') { await begin(true); return { ok: true }; }
  if (message?.type === 'stop') {
    const { settings } = await read(); await ext.storage.local.set({ settings: { ...settings, enabled: false } }); await schedule(); await progress({ kind: 'idle', retryAt: null }); return { ok: true };
  }
  return { ok: false };
}
ext.runtime.onMessage.addListener((message, sender, reply) => {
  serial(() => handle(message, sender)).then(reply, () => reply({ ok: false, error: '設定を保存できませんでした。URL・連携キー・アクセス許可を確認してください。' }));
  return true;
});
ext.alarms.onAlarm.addListener(alarm => {
  if ([core.alarm, core.retry].includes(alarm.name)) serial(() => begin()).catch(() => progress({ kind: 'error' }));
});
ext.permissions.onRemoved.addListener(() => serial(async () => {
  const { settings } = await read();
  if (settings.origin && !await ext.permissions.contains({ origins: [core.permission(settings.origin)] })) {
    await ext.storage.local.set({ settings: { ...settings, enabled: false } }); await schedule(); await progress({ kind: 'permission', retryAt: null });
  }
}).catch(() => {}));
ext.runtime.onStartup.addListener(() => serial(schedule).catch(() => {}));
ext.runtime.onInstalled.addListener(() => serial(schedule).catch(() => {}));
// Store updates are verified by the browser and applied after in-flight work.
// This does not download or execute remote code, or enable updates for ZIP builds.
ext.runtime.onUpdateAvailable?.addListener(() => serial(async () => {
  if (typeof ext.runtime.reload === 'function') ext.runtime.reload();
}).catch(() => {}));
serial(async () => {
  if (ext.storage.local.setAccessLevel) await ext.storage.local.setAccessLevel({ accessLevel: 'TRUSTED_CONTEXTS' });
  // Drop obsolete tab IDs without touching any browser tabs, including restored ones.
  const { settings, progress: state } = await read();
  await ext.storage.local.set({ settings: core.settingsOrDefault(settings), progress: { ...state, active: null } });
  await ext.action.setBadgeText({ text: '' });
  await schedule();
}).catch(() => {});
