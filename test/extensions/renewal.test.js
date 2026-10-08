'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const core = require('../../extensions/src/core');
const root = path.resolve(__dirname, '../..'), secret = 'x'.repeat(43);
function event() { const listeners = []; return { addListener: fn => listeners.push(fn), emit: (...args) => listeners.forEach(fn => fn(...args)), first: (...args) => listeners[0](...args) }; }
async function worker(initial = {}) {
  const data = structuredClone(initial), alarms = new Map(), origins = new Set(), calls = [], badges = [], permissionRemovals = [];
  let now = 1800000000000;
  const ext = {
    runtime: { id: 'test-extension', getURL: file => `chrome-extension://test-extension/${file}`, onMessage: event(), onStartup: event(), onInstalled: event(), onUpdateAvailable: event(), reload: () => { w.reloads++; } },
    storage: { local: { get: async () => structuredClone(data), set: async value => Object.assign(data, structuredClone(value)), remove: async key => { delete data[key]; }, setAccessLevel: async () => {} } },
    action: { setBadgeText: async value => badges.push(value.text), setTitle: async () => {} },
    alarms: { get: async name => structuredClone(alarms.get(name)), create: async (name, value) => alarms.set(name, structuredClone(value)), clear: async name => alarms.delete(name), onAlarm: event() },
    // No tabs, windows, scripting or notifications APIs are available to this worker.
    permissions: { contains: async ({ origins: requested }) => requested.every(value => origins.has(value)), remove: async ({ origins: requested }) => { permissionRemovals.push(...requested); requested.forEach(value => origins.delete(value)); }, onRemoved: event() }
  };
  const w = { data, alarms, origins, calls, badges, permissionRemovals, ext, reloads: 0, reply: null, advance: milliseconds => { now += milliseconds; } };
  const context = vm.createContext({ chrome: ext, URL, AbortController, setTimeout, clearTimeout, navigator: { onLine: true }, Date: class extends Date { static now() { return now; } }, fetch: async (url, options) => {
    calls.push({ url, options });
    if (w.reply) return w.reply(url, options);
    return { ok: true, headers: { get: () => null }, json: async () => url.endsWith('/api/me') ? { user: { hasVerificationProfile: true, verifiedAt: new Date(now).toISOString() }, csrfToken: 'csrf' } : url.endsWith('/link') ? { ok: true, token: secret } : { ok: true, completedAt: new Date(now).toISOString() } };
  } });
  vm.runInContext(fs.readFileSync(path.join(root, 'extensions/src/core.js'), 'utf8'), context);
  vm.runInContext(fs.readFileSync(path.join(root, 'extensions/src/background.js'), 'utf8'), context);
  const idle = () => vm.runInContext('queue', context);
  const popup = { id: ext.runtime.id, url: ext.runtime.getURL('popup.html') };
  const send = (message, sender = popup) => new Promise(resolve => ext.runtime.onMessage.first(message, sender, resolve));
  const save = async (value = {}, token) => { const settings = { ...core.defaults, origin: 'https://mirai.example.org', enabled: true, ...value }; origins.add(core.permission(settings.origin)); return send({ type: 'save-settings', settings, token }); };
  const alarm = async name => { ext.alarms.onAlarm.emit({ name: name || core.alarm }); await idle(); };
  await idle(); return Object.assign(w, { context, idle, send, save, alarm });
}
test('site settings and device keys reject unsafe input and preserve the exact port', () => {
  for (const origin of ['javascript:alert(1)', 'file:///tmp/test', 'https://name:secret@example.org', 'https://example.org/?token=secret', 'https://example.org/#secret', 'https://example.org/unrelated']) assert.throws(() => core.settings({ ...core.defaults, origin }));
  for (const intervalMinutes of [0, 14, 1441, 15.5, NaN]) assert.throws(() => core.settings({ ...core.defaults, origin: 'https://example.org', intervalMinutes }));
  assert.equal(core.permission('http://localhost:3000'), 'http://localhost:3000/*');
  assert.equal(core.validToken(secret), true); for (const value of ['', secret + 'x', '<script>', null]) assert.equal(core.validToken(value), false);
});
test('disabled by default; startup restores alarms without opening pages or sending requests', async () => {
  const w = await worker(); assert.equal(w.alarms.size, 0); assert.equal(w.calls.length, 0);
  await w.save(); w.alarms.clear(); w.ext.runtime.onStartup.emit(); await w.idle();
  assert.equal(w.alarms.get(core.alarm).periodInMinutes, 60); assert.equal(w.calls.length, 0);
});
test('initial linking uses the existing session once; renewal sends only its scoped bearer key', async () => {
  const w = await worker(); await w.save(); await w.alarm();
  assert.deepEqual(w.calls.map(item => new URL(item.url).pathname), ['/api/me', '/api/extension/link', '/api/extension/renew']);
  assert.equal(w.calls[0].options.credentials, 'include'); assert.equal(w.calls[1].options.headers['X-CSRF-Token'], 'csrf');
  assert.equal(w.calls[2].options.credentials, 'omit'); assert.equal(w.calls[2].options.headers.Authorization, 'Bearer ' + secret);
  for (const call of w.calls) assert.equal(call.options.redirect, 'error');
  assert.equal(w.data.progress.kind, 'success'); assert.equal(w.data.progress.active, null); assert.equal(w.alarms.has(core.retry), false);
  w.advance(3600000); await w.alarm(); assert.equal(w.calls.length, 4); assert.ok(w.calls[3].url.endsWith('/renew'));
  assert.ok(w.badges.every(value => value === ''));
});
test('concurrent alarms and manual clicks deduplicate background requests', async () => {
  const w = await worker(); await w.save({}, secret); await Promise.all([w.alarm(), w.alarm(), w.send({ type: 'renew-now' })]); assert.equal(w.calls.length, 1);
});
test('HTTP failure and Retry-After stay silent and suppress premature retries', async () => {
  const w = await worker(); await w.save({}, secret);
  w.reply = async () => ({ ok: false, status: 429, headers: { get: () => '900' } }); await w.alarm();
  assert.equal(w.data.progress.kind, 'error'); assert.equal(w.alarms.get(core.retry).when, w.context.Date.now() + 900000);
  await w.send({ type: 'renew-now' }); await w.alarm(); assert.equal(w.calls.length, 1);
  w.advance(900001); w.reply = null; await w.alarm(core.retry); assert.equal(w.data.progress.kind, 'success');
});
test('revoked keys are never silently replaced with a new cookie credential', async () => {
  const w = await worker(); await w.save({}, secret);
  w.reply = async () => ({ ok: false, status: 401, headers: { get: () => null } }); await w.alarm();
  assert.equal(w.data.progress.kind, 'unlinked'); w.advance(300001); await w.alarm(core.retry);
  assert.ok(w.calls.every(call => call.url.endsWith('/renew'))); assert.equal(w.data.credential.token, secret);
});
test('initial login or profile unavailability never starts an interactive flow', async () => {
  for (const status of [401, 403, 409]) {
    const w = await worker(); await w.save(); w.reply = async () => ({ ok: false, status, headers: { get: () => null } });
    await w.alarm(); assert.equal(w.calls.length, 1); assert.equal(w.data.progress.kind, 'linking'); assert.equal(w.data.credential, undefined);
  }
});
test('offline and network failures retry without exposing response details', async () => {
  const w = await worker(); await w.save({}, secret); w.context.navigator.onLine = false; await w.alarm();
  assert.equal(w.data.progress.kind, 'offline'); assert.equal(w.calls.length, 0);
  w.advance(300001); w.context.navigator.onLine = true; w.reply = async () => { throw new Error('private network details'); }; await w.alarm(core.retry);
  assert.equal(w.data.progress.kind, 'error'); assert.ok(!JSON.stringify(w.data.progress).includes('private'));
});
test('untrusted page messages cannot mutate settings or receive stored credentials', async () => {
  const w = await worker(); await w.save({}, secret);
  for (const sender of [{ id: 'other', url: w.ext.runtime.getURL('popup.html') }, { id: w.ext.runtime.id, url: 'https://mirai.example.org/dashboard/' }, { id: w.ext.runtime.id, url: w.ext.runtime.getURL('popup.html'), frameId: 1 }]) {
    assert.equal((await w.send({ type: 'get-state' }, sender)).ok, false); assert.equal((await w.send({ type: 'stop' }, sender)).ok, false);
  }
  assert.equal((await w.send({ type: 'page-status', kind: 'success' })).ok, false);
  assert.ok(!JSON.stringify(await w.send({ type: 'get-state' })).includes(secret));
});
test('changing origins discards the previous key and grant; permission removal stops scheduling', async () => {
  const w = await worker(); await w.save({ origin: 'https://first.example.org' }, secret); await w.save();
  assert.equal(w.data.credential, undefined); assert.deepEqual(w.permissionRemovals, ['https://first.example.org/*']);
  w.origins.clear(); w.ext.permissions.onRemoved.emit(); await w.idle();
  assert.equal(w.data.settings.enabled, false); assert.equal(w.alarms.size, 0); await w.alarm(); assert.equal(w.calls.length, 0);
});
test('pause clears retries; migration drops obsolete tab ownership without accessing tabs', async () => {
  const w = await worker({ settings: { ...core.defaults, origin: 'https://mirai.example.org', enabled: true, closeOnSuccess: true }, progress: { active: { tabId: 42 }, retryAt: 1800000300000 } });
  assert.equal(w.data.progress.active, null); assert.equal(w.data.settings.closeOnSuccess, undefined); assert.equal(w.alarms.has(core.watchdog), false);
  await w.send({ type: 'stop' }); assert.equal(w.alarms.size, 0); await w.alarm(); assert.equal(w.calls.length, 0);
});
test('all browser variants request only scheduling/storage and optional site access', () => {
  for (const name of ['chromium', 'firefox', 'safari']) {
    const manifest = JSON.parse(fs.readFileSync(path.join(root, `extensions/manifests/${name}.json`)));
    assert.deepEqual(manifest.permissions, ['alarms', 'storage']); assert.equal(manifest.host_permissions, undefined);
    assert.equal(manifest.content_scripts, undefined); assert.equal(manifest.externally_connectable, undefined);
    assert.deepEqual(manifest.optional_host_permissions, ['https://*/*', 'http://*/*']);
  }
});
test('a verified store update waits for renewal and preserves credentials/settings before reload', async () => {
  const w = await worker(); await w.save({}, secret);
  let enter, release; const entered = new Promise(resolve => { enter = resolve; }), gate = new Promise(resolve => { release = resolve; });
  w.reply = async () => { enter(); await gate; return { ok: true, headers: { get: () => null }, json: async () => ({ ok: true, completedAt: new Date(w.context.Date.now()).toISOString() }) }; };
  const pending = w.alarm(); await entered;
  w.ext.runtime.onUpdateAvailable.emit({ version: '1.3.0' }); assert.equal(w.reloads, 0);
  release(); await pending; await w.idle();
  assert.equal(w.reloads, 1); assert.equal(w.data.progress.kind, 'success'); assert.equal(w.data.credential.token, secret); assert.equal(w.data.settings.enabled, true);
});
