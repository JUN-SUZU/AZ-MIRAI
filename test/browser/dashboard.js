'use strict';
const assert = require('node:assert/strict');
const { assertTextContrast } = require('./contrast');
const crypto = require('node:crypto');
const os = require('node:os');
const path = require('node:path');
const { chromium } = require('playwright');
const { Pool } = require('pg');
const speakeasy = require('speakeasy');
const { encrypt } = require('../../src/security');
const Database = require('../../src/database');
const { createApp } = require('../../src/app');
const { Bot } = require('../../src/bot');
const { migrate } = require('../../scripts/migrate');
const { defaultSettings } = require('../../src/validation');
const { config, userId, guildId, roleId } = require('../helpers');
async function main() {
  if (!process.env.TEST_DATABASE_URL) throw new Error('TEST_DATABASE_URL にテスト用 DB を指定してください');
  const schema = `browser_az_${crypto.randomBytes(8).toString('hex')}`;
  const bootstrap = new Pool({ connectionString: process.env.TEST_DATABASE_URL });
  await bootstrap.query(`CREATE SCHEMA ${schema}`);
  const c = config({ DATABASE_URL: process.env.TEST_DATABASE_URL, SUPER_ADMIN_USER_ID: userId, IP_RISK_MODE: 'free' }); c.database.options = `-c search_path=${schema}`;
  const db = new Database(c);
  let browser, server;
  const avatarHash = 'a_0123456789abcdef0123456789abcdef';
  const demoName = 'MIRAI Community', secondId = '567890123456789012', channelId = '678901234567890123';
  const connected = new Set([guildId, secondId]); let departures = 0, indexBuilding = true, firstCompleteEmpty = true, visibleGuildCount = 2;
  const bot = { guildIndex: { status: async () => ({ refreshing: indexBuilding, delayed: false }) }, isReady: () => true, guildIds: () => [...connected], activeSyncs: new Set(), guildMaintenance: new Set(), withGuildMaintenance: Bot.prototype.withGuildMaintenance, leaveGuild: async id => { departures++; connected.delete(id); }, listGuilds: async () => { if (indexBuilding) return []; if (firstCompleteEmpty) { firstCompleteEmpty = false; return []; } return ([{ id: guildId, name: demoName, memberCount: 1248, enabled: true, configured: true }, { id: secondId, name: '開発チーム', memberCount: 30, enabled: false, configured: false }]).slice(0, visibleGuildCount); },
    authorize: async id => ({ id, name: id === guildId ? demoName : '開発チーム', memberCount: 1248 }),
    resources: async () => ({ roles: [{ id: roleId, name: '認証済みメンバー' }], channels: [{ id: channelId, name: 'security-log' }], checks: [{ label: 'ロールの管理', ok: true }, { label: 'メッセージの管理', ok: true }, { label: 'メンバーのタイムアウト', ok: true }] }), validateSettings: async () => {} };
  try {
    await migrate(db); await db.upsertUser({ id: userId, username: 'dashboard-tester', global_name: 'コミュニティ管理者', avatar: avatarHash });
    await db.saveSettings(guildId, { ...defaultSettings(), roleId, enabled: true, blockVpn: true }, userId);
    await db.query('DELETE FROM role_jobs');
    for (let n = 0; n < 28; n++) await db.audit(guildId, userId, 'roles.queued');
    server = createApp({ config: c, db, bot, providers: { captcha: async () => true, ipRisk: async () => ({ country: null, vpn: null }) } }).listen(0, '127.0.0.1');
    await new Promise(resolve => server.once('listening', resolve)); c.APP_URL = `http://127.0.0.1:${server.address().port}`;
    browser = await chromium.launch({ headless: true });
    const context = await browser.newContext({ viewport: { width: 1440, height: 1100 } });
    await context.route('https://cdn.discordapp.com/**', route => route.fulfill({ contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="128" height="128"><rect width="128" height="128" fill="#5865f2"/></svg>' }));
    await context.addCookies([{ name: 'az_session', value: await db.createSession(userId), url: c.APP_URL, httpOnly: true, sameSite: 'Lax' }]);
    const page = await context.newPage(), errors = [], consoleErrors = [];
    page.on('pageerror', e => errors.push(e.message));
    page.on('console', e => { if (e.type() === 'error') consoleErrors.push(e.text()); });
    await page.route('https://challenges.cloudflare.com/turnstile/v0/api.js*', route => route.fulfill({ contentType: 'application/javascript', body: "window.turnstile={render:(target,options)=>{window.captchaCallback=options.callback;options.callback('test-captcha');return 'test-widget';},reset:()=>{queueMicrotask(()=>window.captchaCallback('test-captcha'));}};" }));
    const checkFonts = async target => {
      await target.evaluate(() => Promise.all(document.getAnimations().filter(animation => animation instanceof CSSTransition).map(animation => animation.finished.catch(() => {}))));
      const small = await target.evaluate(() => [...document.querySelectorAll('body *')].filter(el => el.getClientRects().length && ([...el.childNodes].some(n => n.nodeType === Node.TEXT_NODE && n.textContent.trim()) || el.matches('input,select,textarea')) && parseFloat(getComputedStyle(el).fontSize) < 14).map(el => ({ tag: el.tagName, id: el.id, size: getComputedStyle(el).fontSize })));
      assert.deepEqual(small, []); await assertTextContrast(target);
    };
    const checkSidebar = async () => {
      const result = await page.evaluate(() => {
        const sidebar = document.querySelector('.sidebar'), side = sidebar.getBoundingClientRect();
        const input = document.querySelector('#guild-search'), search = input.getBoundingClientRect();
        const container = document.querySelector('.server-picker-content').getBoundingClientRect();
        const targets = [...document.querySelectorAll('.personal-nav button,.personal-nav a,.guild-item,.sidebar .icon-button')].filter(el => el.getClientRects().length);
        return {
          overflow: sidebar.scrollWidth > sidebar.clientWidth,
          outside: targets.filter(el => { const r = el.getBoundingClientRect(); return r.left < side.left || r.right > side.left + sidebar.clientWidth + 1; }).map(el => el.id || el.className),
          small: targets.filter(el => { const r = el.getBoundingClientRect(); return r.width < 44 || r.height < 44; }).map(el => el.id || el.className),
          searchUsable: search.height >= 44,
          listFillsSidebar: innerWidth <= 720 || document.querySelector('#guild-list').children.length < 10 || side.bottom - document.querySelector('#guild-list').getBoundingClientRect().bottom <= parseFloat(getComputedStyle(sidebar).paddingBottom) + 6,
          searchFits: search.width > 0 && search.left >= container.left + 2 && search.right <= container.right - 2,
          wrappedLabels: [...document.querySelectorAll('.personal-nav button,.personal-nav a')].filter(el => el.getClientRects().length).filter(el => { const range = document.createRange(); range.selectNodeContents(el.querySelector('span') || el); return range.getBoundingClientRect().height > parseFloat(getComputedStyle(el).lineHeight) + 1; }).map(el => el.textContent.trim()),
          bounded: targets.every(el => { const css = getComputedStyle(el); return parseFloat(css.borderTopWidth) >= 1 && css.borderTopStyle !== 'none'; })
        };
      });
      assert.equal(result.overflow, false, JSON.stringify(result)); assert.deepEqual(result.outside, []);
      assert.deepEqual(result.small, []); assert.deepEqual(result.wrappedLabels, []); assert.equal(result.searchFits, true, JSON.stringify(result)); assert.equal(result.bounded, true); assert.equal(result.searchUsable, true); assert.equal(result.listFillsSidebar, true, JSON.stringify(result));
    };
    const checkHeader = async (target = page) => {
      assert.equal(await target.locator('.sidebar #session-account,.sidebar #logout').count(), 0);
      assert.equal(await target.locator('.topbar #user-name').isVisible(), true);
      assert.equal(await target.locator('.topbar #logout').isVisible(), true);
      const geometry = await target.evaluate(() => {
        const header = document.querySelector('.topbar'), box = header.getBoundingClientRect(), css = getComputedStyle(header);
        const account = document.querySelector('#session-account').getBoundingClientRect();
        const logout = document.querySelector('#logout').getBoundingClientRect();
        const identity = document.querySelector('.account-mini').getBoundingClientRect();
        const name = document.querySelector('#user-name'), nameStyle = getComputedStyle(name);
        return {
          rightAligned: Math.abs(account.right - (box.right - parseFloat(css.paddingRight))) <= 1,
          contained: [...document.querySelectorAll('#user-name,#user-avatar,#logout')].every(el => { const r = el.getBoundingClientRect(); return r.left >= box.left && r.right <= box.right && r.top >= box.top && r.bottom <= box.bottom; }),
          sameRow: Math.abs((identity.top + identity.height / 2) - (logout.top + logout.height / 2)) <= 1,
          nameSingleLine: name.getBoundingClientRect().height <= parseFloat(nameStyle.lineHeight) + 1,
          usable: logout.width >= 44 && logout.height >= 44,
          overflow: document.documentElement.scrollWidth > innerWidth
        };
      });
      assert.deepEqual(geometry, { rightAligned: true, contained: true, sameRow: true, nameSingleLine: true, usable: true, overflow: false });
    };
    // Personal tasks must remain usable while the complete guild list is still pending.
    let releaseList;
    const listGate = new Promise(resolve => { releaseList = resolve; });
    await page.route('**/api/guilds', async route => { await listGate; await route.continue(); });
    let releaseMe;
    const meGate = new Promise(resolve => { releaseMe = resolve; });
    await page.route('**/api/me', async route => { await meGate; await route.continue(); });
    await page.goto(`${c.APP_URL}/dashboard/`);
    await page.locator('#home-view').waitFor();
    assert.equal(await page.locator('body').evaluate(el => el.classList.contains('session-pending')), true);
    assert.equal(await page.locator('#home-verify-action').isDisabled(), true);
    assert.equal(await page.locator('#session-placeholder').isVisible(), true);
    assert.equal(await page.locator('.home-tasks').evaluate(el => getComputedStyle(el).display), 'grid');
    assert.equal(await page.locator('#home-guild-list').getAttribute('aria-busy'), 'true');
    await checkFonts(page);
    await page.screenshot({ path: path.join(os.tmpdir(), 'az-mirai-initial-loading.png'), fullPage: true });
    releaseMe();

    await page.locator('.personal-nav [data-view="account"]').click();
    await page.locator('#account-view').waitFor();
    await page.waitForFunction(() => document.querySelector('#user-avatar').naturalWidth > 0);
    assert.equal(await page.locator('#user-avatar').getAttribute('src'), `https://cdn.discordapp.com/avatars/${userId}/${avatarHash}.png?size=128`);
    await checkHeader();
    assert.equal(await page.locator('#guild-list .guild-item').count(), 0);
    const listResponse = page.waitForResponse(response => new URL(response.url()).pathname === '/api/guilds');
    releaseList(); assert.equal((await listResponse).status(), 200);
    await page.locator('.personal-nav [data-view="home"]').click();
    await page.locator('#home-index-status').waitFor();
    assert.equal(await page.locator('#home-guild-empty').isVisible(), false);
    indexBuilding = false;
    // The pending index is polled in the background; no manual reload or login is needed.
    await page.locator('#home-guild-list .home-guild').nth(1).waitFor();
    assert.equal(await page.locator('#home-index-status').isVisible(), false);
    assert.equal(firstCompleteEmpty, false);
    // A completed/empty response must not stop later automatic refreshes.
    visibleGuildCount = 1;
    await page.locator('#home-guild-list .home-guild').nth(1).waitFor({ state: 'hidden', timeout: 45000 });
    assert.equal(await page.locator('#guild-list .guild-item').count(), 1);
    visibleGuildCount = 2;
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    await page.locator('#home-guild-list .home-guild').nth(1).waitFor();
    assert.equal(await page.locator('#guild-list .guild-item').count(), 2);
    assert.equal(await page.locator('#home-verification-badge').textContent(), '未認証');
    // Long lists, narrow viewports and text zoom must keep borders inside the sidebar.
    const addLongGuildList = () => page.evaluate(() => {
      const list = document.querySelector('#guild-list'), template = list.querySelector('.guild-item');
      for (let n = list.children.length; n < 50; n++) { const item = template.cloneNode(true); item.querySelector('strong').textContent = '長いサーバー名と検索欄の表示を確認するテスト ' + n; list.append(item); }
    });
    for (const width of [1440, 1100, 760, 720, 390, 320]) {
      await page.setViewportSize({ width, height: 900 });
      if (width > 720) await page.waitForFunction(() => document.querySelector('#server-picker').open);
      else if (!await page.locator('#server-picker').evaluate(el => el.open)) await page.locator('#server-picker summary').click();
      await addLongGuildList();
      await page.locator('#guild-search').focus(); await checkSidebar(page); await checkHeader();
      await page.locator('#guild-search').fill('長い検索文字列 12345678901234567890'); await checkSidebar(page);
      await page.locator('#clear-guild-search').click(); await addLongGuildList();
      if (width === 320) {
        await page.evaluate(() => { document.documentElement.style.fontSize = '200%'; }); await checkSidebar(page); await checkHeader();
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
        await page.evaluate(() => { document.documentElement.style.fontSize = ''; });
      }
    }
    await page.evaluate(() => renderGuilds());
    await page.setViewportSize({ width: 1440, height: 1100 });
    await page.waitForFunction(() => document.querySelector('#server-picker').open);
    // Clicking the outer edge activates the complete navigation row.
    const accountButton = page.locator('.personal-nav [data-view="account"]'), accountBounds = await accountButton.boundingBox();
    await accountButton.click({ position: { x: accountBounds.width - 5, y: accountBounds.height - 5 } });
    await page.locator('#account-view').waitFor();
    await page.locator('.personal-nav [data-view="home"]').click();
    await page.screenshot({ path: path.join(os.tmpdir(), 'az-mirai-home-desktop.png'), fullPage: true });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForFunction(() => !document.querySelector('#server-picker').open);
    assert.equal(await page.locator('#server-picker').getAttribute('open'), null);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    await page.screenshot({ path: path.join(os.tmpdir(), 'az-mirai-home-mobile.png'), fullPage: true });
    await page.setViewportSize({ width: 320, height: 700 });
    await page.evaluate(() => { document.documentElement.style.fontSize = '200%'; });
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true); await checkFonts(page);
    await page.evaluate(() => { document.documentElement.style.fontSize = ''; });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.locator('#server-picker summary').click();
    await page.locator('#guild-search').fill(guildId);
    assert.equal(await page.locator('.guild-item').count(), 1);
    await page.locator('#clear-guild-search').click(); assert.equal(await page.locator('#guild-search').inputValue(), '');
    // Hold the response: the destination and URL must already be usable and styled.
    let releaseGuild, guildEntered;
    const guildGate = new Promise(resolve => { releaseGuild = resolve; });
    const guildRequested = new Promise(resolve => { guildEntered = resolve; });
    const detailPattern = `**/api/guilds/${guildId}`;
    await page.route(detailPattern, async route => { guildEntered(); await guildGate; await route.continue(); });
    await page.locator('.guild-item').first().click();
    await guildRequested;
    await page.locator('#server-feedback[data-state="loading"]').waitFor();
    assert.equal(await page.locator('#server-view').isVisible(), true);
    assert.equal(await page.locator('#home-view').isVisible(), false);
    assert.equal(new URL(page.url()).searchParams.get('guild'), guildId);
    assert.equal(await page.locator('#member-count').textContent(), '—');
    assert.equal(await page.locator('#settings-fields').evaluate(el => el.disabled), true);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    const shellBounds = await page.locator('#server-view .tabs').boundingBox();
    const metricsTop = await page.locator('#overview-panel .metrics').evaluate(el => el.getBoundingClientRect().top + scrollY);
    await page.screenshot({ path: path.join(os.tmpdir(), 'az-mirai-server-loading-mobile.png'), fullPage: true });
    await page.locator('.tabs [data-tab="settings"]').click();
    assert.equal(await page.locator('#settings-panel').isVisible(), true);
    assert.equal(await page.locator('#minAge').isDisabled(), true);
    releaseGuild();
    await page.locator('#server-feedback[data-state="ready"]').waitFor();
    await page.unroute(detailPattern);
    assert.equal(await page.locator('#settings-panel').isVisible(), true);
    assert.equal(new URL(page.url()).searchParams.get('tab'), 'settings');
    const readyBounds = await page.locator('#server-view .tabs').boundingBox();
    assert.equal(shellBounds.y, readyBounds.y); assert.equal(shellBounds.width, readyBounds.width);
    await page.locator('.tabs [data-tab="overview"]').click();
    assert.equal(await page.locator('#overview-panel .metrics').evaluate(el => el.getBoundingClientRect().top + scrollY), metricsTop);

    // Leaving an in-flight request must prevent its old error from replacing the new page.
    let releaseOld, oldEntered, oldDone;
    const oldGate = new Promise(resolve => { releaseOld = resolve; });
    const oldRequested = new Promise(resolve => { oldEntered = resolve; });
    const oldFinished = new Promise(resolve => { oldDone = resolve; });
    await page.route(detailPattern, async route => {
      oldEntered(); await oldGate;
      try { await route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ error: 'old request error' }) }); } catch {}
      oldDone();
    });
    await page.locator('.personal-nav [data-view="home"]').click();
    await page.locator('#home-guild-list [data-guild-id="' + guildId + '"]').click();
    await oldRequested;
    await page.locator('.personal-nav [data-view="account"]').click();
    releaseOld(); await oldFinished; await page.unroute(detailPattern);
    assert.equal(await page.locator('#account-view').isVisible(), true);
    assert.equal(await page.locator('#global-error').isVisible(), false);
    assert.equal(new URL(page.url()).searchParams.get('view'), 'account');

    // Failed loads retain the destination and disabled controls; retry restores editing.
    await page.route(detailPattern, route => route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ error: '一時的に取得できません。' }) }));
    await page.locator('.personal-nav [data-view="home"]').click();
    await page.locator('#home-guild-list [data-guild-id="' + guildId + '"]').click();
    await page.locator('#server-feedback[data-state="error"]').waitFor();
    assert.equal(await page.locator('#settings-fields').evaluate(el => el.disabled), true);
    assert.equal(await page.locator('#retry-guild').isEnabled(), true);
    await page.unroute(detailPattern); await page.locator('#retry-guild').click();
    await page.locator('#server-feedback[data-state="ready"]').waitFor();
    await page.locator('#guild-name').filter({ hasText: demoName }).waitFor();
    assert.equal(await page.locator('#server-picker').getAttribute('open'), null);
    await page.setViewportSize({ width: 1440, height: 1100 });
    assert.equal(await page.locator('#member-count').textContent(), '1,248');
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true);
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.screenshot({ path: path.join(os.tmpdir(), 'az-mirai-dashboard-desktop.png'), fullPage: true });
    await checkFonts(page); assert.equal(await page.locator('#admin-link').isVisible(), true);
    await page.locator('#guild-search').fill('開発'); assert.equal(await page.locator('.guild-item').count(), 1);
    await page.locator('#guild-search').fill('');
    await page.locator('.tabs [data-tab="settings"]').click();
    assert.equal(await page.locator('#save-settings').isDisabled(), true);
    assert.match(await page.locator('#feature-status').textContent(), /スパム検出: 利用できません/);
    assert.equal(await page.locator('input[name="antiSpam"]').isDisabled(), true);
    assert.equal(await page.locator('input[name="blockVpn"]').isDisabled(), true);
    assert.equal(await page.locator('input[name="blockVpn"]').isChecked(), true);
    assert.equal(await page.locator('#exemption-details').getAttribute('open'), null);
    await page.screenshot({ path: path.join(os.tmpdir(), 'az-mirai-settings-desktop.png'), fullPage: true });
    await checkFonts(page);
    await page.locator('#minAge').fill('18'); assert.equal(await page.locator('#save-settings').isEnabled(), true);
    assert.match(await page.locator('#settings-preview').textContent(), /18 歳以上/);
    assert.match(await page.locator('#settings-changes').textContent(), /13 歳 → 18 歳/);
    await page.locator('.tabs [data-tab="overview"]').click(); assert.equal(await page.locator('#pending-changes').isVisible(), true);
    await page.locator('#pending-changes button').click(); assert.equal(await page.locator('#minAge').inputValue(), '18');
    assert.equal(new URL(page.url()).searchParams.get('tab'), 'settings');
    await page.locator('#reset-settings').click(); assert.equal(await page.locator('#minAge').inputValue(), '13');
    await page.locator('#minAge').fill('18'); await page.locator('#save-settings').click();
    await page.locator('#toast').filter({ hasText: '設定を保存しました' }).waitFor();
    assert.equal((await db.getSettings(guildId)).minAge, 18); assert.equal(await page.locator('#save-settings').isDisabled(), true);
    assert.equal((await db.getSettings(guildId)).blockVpn, true);
    // The requested UI restriction is reversible in developer tools; the API still accepts false.
    await page.locator('input[name="blockVpn"]').evaluate(input => input.removeAttribute('disabled'));
    await page.locator('input[name="blockVpn"]').uncheck();
    const vpnSave = page.waitForResponse(response => new URL(response.url()).pathname === `/api/guilds/${guildId}/settings` && response.request().method() === 'PUT');
    await page.locator('#save-settings').click(); assert.equal((await vpnSave).status(), 200);
    await page.waitForFunction(() => document.querySelector('input[name="blockVpn"]').disabled && !document.querySelector('input[name="blockVpn"]').checked);
    assert.equal((await db.getSettings(guildId)).blockVpn, false);
    const vpnReload = page.waitForResponse(response => new URL(response.url()).pathname === `/api/guilds/${guildId}`);
    await page.locator('#refresh-server').click(); await vpnReload;
    await page.waitForFunction(() => !document.querySelector('#refresh-server').disabled && document.querySelector('input[name="blockVpn"]').disabled && !document.querySelector('input[name="blockVpn"]').checked);

    await page.locator('#minAge').fill('19');
    // A competing editor changes the same version; UI keeps the unsaved draft and reports conflict.
    await db.saveSettings(guildId, { ...await db.getSettings(guildId), minAge: 20 }, userId);
    await page.locator('#save-settings').click(); await page.locator('#global-error').filter({ hasText: '別の管理者' }).waitFor();
    assert.equal(await page.locator('#minAge').inputValue(), '19'); assert.equal(await page.locator('#save-settings').isEnabled(), true);
    assert.equal(await page.locator('#settings-conflict').isVisible(), true);
    page.once('dialog', dialog => dialog.dismiss()); await page.locator('#reload-conflict').click();
    assert.equal(await page.locator('#minAge').inputValue(), '19');
    page.once('dialog', dialog => dialog.accept()); await page.locator('#reload-conflict').click();
    await page.waitForFunction(() => document.querySelector('#minAge').value === '20');
    assert.equal(await page.locator('#settings-conflict').isVisible(), false);
    assert.equal(await page.locator('#save-settings').isDisabled(), true);
    await page.reload(); await page.locator('#settings-panel').waitFor(); await page.locator('#server-feedback[data-state="ready"]').waitFor();
    assert.equal(await page.locator('#minAge').inputValue(), '20');
    // Back navigation after a reload keeps its history index and protects an edited draft.
    await page.locator('.tabs [data-tab="overview"]').click();
    await page.locator('.tabs [data-tab="settings"]').click();
    await page.locator('#minAge').fill('22');
    const protectedUrl = page.url();
    page.once('dialog', dialog => dialog.dismiss()); await page.goBack();
    await page.waitForURL(protectedUrl); assert.equal(await page.locator('#settings-panel').isVisible(), true);
    assert.equal(await page.locator('#minAge').inputValue(), '22');
    page.once('dialog', dialog => dialog.accept()); await page.goBack();
    await page.locator('#overview-panel').waitFor(); assert.equal(await page.locator('#pending-changes').isVisible(), false);
    await page.goForward(); await page.locator('#settings-panel').waitFor(); await page.locator('#server-feedback[data-state="ready"]').waitFor(); assert.equal(await page.locator('#minAge').inputValue(), '20');
    await page.setViewportSize({ width: 320, height: 700 });
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true);
    await page.locator('.tabs [data-tab="audit"]').click(); await page.locator('#audit-body tr').first().waitFor();
    await page.locator('#audit-filter').selectOption('roles.queued');
    await page.waitForFunction(() => document.querySelector('#audit-body')?.children.length === 25 && document.querySelector('#audit-body tr td:nth-child(2)')?.textContent === 'ロール同期を要求');
    await page.locator('#audit-more').click(); await page.waitForFunction(() => document.querySelector('#audit-body')?.children.length === 28);
    await page.locator('.personal-nav [data-view="verify"]').click(); await page.locator('#verify-submit').waitFor(); await page.locator('#captcha-status').filter({ hasText: '人間確認が完了' }).waitFor();
    const today = new Date(), dateForAge = years => { const date = new Date(today); date.setUTCFullYear(date.getUTCFullYear() - years); return date.toISOString().slice(0, 10); };
    let verificationRequests = 0; page.on('request', req => { if (new URL(req.url()).pathname === '/api/verify') verificationRequests++; });
    for (const age of [0, 2, 5, 9]) {
      await page.locator('#birthday').fill(dateForAge(age));
      assert.equal(await page.locator('#birthday-warning').isVisible(), true); assert.match(await page.locator('#birthday-warning').textContent(), new RegExp(`${age} 歳`));
      assert.equal(await page.locator('#verify-submit').isDisabled(), true); assert.equal(await page.locator('#birthday').getAttribute('aria-invalid'), 'true');
    }
    assert.equal(verificationRequests, 0);
    for (const age of [10, 11, 12]) { await page.locator('#birthday').fill(dateForAge(age)); assert.equal(await page.locator('#verify-submit').isEnabled(), true); assert.equal(await page.locator('#birthday').getAttribute('aria-invalid'), 'false'); }
    await page.locator('#birthday').fill('2000-01-01'); await page.locator('#verify-submit').click();
    await page.locator('#toast').filter({ hasText: '認証が完了' }).waitFor(); assert.equal(await page.locator('#birthday').inputValue(), '');
    await page.locator('#account-view').waitFor();
    assert.equal(new URL(page.url()).searchParams.get('view'), 'account');
    assert.match(await page.locator('#account-verification').textContent(), /認証済み/);
    assert.ok(await page.evaluate(() => Number(document.documentElement.dataset.azVerificationCompletedAt) > 0));
    await page.waitForFunction(() => !document.querySelector('#verify-submit').disabled);
    const renewal = page.waitForResponse(response => new URL(response.url()).pathname === '/api/verify');
    await page.locator('.personal-nav [data-view="account"]').click(); await page.locator('.personal-nav [data-view="verify"]').click();
    const renewed = await renewal; assert.equal(renewed.status(), 200); assert.deepEqual(renewed.request().postDataJSON(), { captchaToken: 'test-captcha' });
    await page.waitForFunction(() => !document.querySelector('#verify-submit').disabled);
    await checkFonts(page);
    await page.locator('.personal-nav [data-view="account"]').click();
    const requestsBeforeHistory = verificationRequests;
    await page.goBack(); await page.locator('#account-view').waitFor();
    await page.goForward(); await page.locator('#account-view').waitFor();
    assert.equal(verificationRequests, requestsBeforeHistory);
    await page.locator('#extension-device-status').filter({ hasText: '連携している拡張機能はありません' }).waitFor();
    await page.locator('#extension-issue').click(); await page.locator('#extension-key-wrap').waitFor();
    const extensionKey = await page.locator('#extension-key').inputValue(); assert.match(extensionKey, /^[A-Za-z0-9_-]{43}$/);
    await page.locator('#extension-devices button').waitFor();
    await page.setViewportSize({ width: 320, height: 844 }); await checkFonts(page);
    await page.evaluate(() => { document.documentElement.style.fontSize = '200%'; }); await checkFonts(page);
    await page.evaluate(() => { document.documentElement.style.fontSize = ''; });
    await page.setViewportSize({ width: 1440, height: 1100 });
    await page.locator('.personal-nav [data-view="home"]').click();
    assert.equal(await page.locator('#extension-key').inputValue(), '');
    await page.locator('.personal-nav [data-view="account"]').click(); await page.locator('#extension-devices button').click();
    await page.locator('#extension-device-status').filter({ hasText: '連携している拡張機能はありません' }).waitFor();
    const revoked = await context.request.post(`${c.APP_URL}/api/extension/renew`, { headers: { Authorization: `Bearer ${extensionKey}` }, data: {} }); assert.equal(revoked.status(), 401);
    await page.locator('#mfa-setup').click(); await page.locator('#mfa-enrollment').waitFor();
    await checkFonts(page);
    assert.match(await page.locator('#mfa-secret').textContent(), /^[A-Z2-7]+$/);
    assert.match(await page.locator('#mfa-qr').getAttribute('src'), /^data:image\/png;base64,/);
    if (!await page.locator('#server-picker').evaluate(el => el.open)) await page.locator('#server-picker summary').click();
    await page.locator('.guild-item').first().click(); await page.locator('#server-view').waitFor(); await page.locator('#server-feedback[data-state="ready"]').waitFor();
    await page.setViewportSize({ width: 390, height: 844 });
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true);
    await page.screenshot({ path: path.join(os.tmpdir(), 'az-mirai-dashboard-mobile.png'), fullPage: true });
    await page.locator('.tabs [data-tab="settings"]').click();
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true);
    await page.screenshot({ path: path.join(os.tmpdir(), 'az-mirai-settings-mobile.png'), fullPage: true });
    await checkFonts(page);
    await page.locator('#minAge').fill('21'); assert.equal(await page.locator('#save-settings').isEnabled(), true);
    page.once('dialog', dialog => dialog.dismiss()); await page.locator('.personal-nav [data-view="account"]').click();
    assert.equal(await page.locator('#settings-panel').isVisible(), true);
    await page.locator('#reset-settings').click();
    assert.deepEqual(errors, []);
    // A legacy name must be reviewed explicitly, rendered as text and never silently adopted.
    await db.saveSettings(guildId, { ...await db.getSettings(guildId), enabled: false }, userId);
    await db.query('UPDATE guild_settings SET legacy_excluded_usernames=$2 WHERE guild_id=$1', [guildId, JSON.stringify(['<img src=x onerror=alert(1)>'])]);
    await page.locator('#refresh-server').click();
    await page.locator('#legacy-exemptions').waitFor();
    assert.equal(await page.locator('#legacy-exemptions-list img').count(), 0);
    assert.equal(await page.locator('#legacy-exemptions-list').textContent(), '<img src=x onerror=alert(1)>');
    await page.locator('input[name="enabled"]').check();
    await page.locator('#save-settings').click();
    await page.locator('#global-error').filter({ hasText: '旧データの免除リスト' }).waitFor();
    assert.equal((await db.getSettings(guildId)).enabled, false);
    await page.locator('#legacy-exemptions-reviewed').check(); await page.locator('#save-settings').click();
    await page.locator('#toast').filter({ hasText: '設定を保存しました' }).waitFor();
    assert.equal((await db.getSettings(guildId)).enabled, true);
    assert.deepEqual((await db.query('SELECT legacy_excluded_usernames FROM guild_settings WHERE guild_id=$1', [guildId])).rows[0].legacy_excluded_usernames, []);
    await page.evaluate(() => { document.documentElement.style.fontSize = '200%'; });
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true); await checkFonts(page);
    await page.evaluate(() => { document.documentElement.style.fontSize = ''; });
    const admin = await context.newPage(); admin.on('pageerror', e => errors.push(e.message));
    let releaseOverview;
    const overviewGate = new Promise(resolve => { releaseOverview = resolve; });
    await admin.route('**/api/admin/overview', async route => { await overviewGate; await route.continue(); });
    await admin.goto(`${c.APP_URL}/admin/`);
    await admin.locator('#admin-body tr').first().waitFor();
    assert.equal(await admin.locator('#admin-metrics .metric').count(), 6);
    assert.equal(await admin.locator('#admin-metrics').getAttribute('aria-busy'), 'true');
    releaseOverview(); await admin.locator('#admin-metrics:not([aria-busy])').waitFor();
    await checkFonts(admin);
    let releaseUsers, usersDone;
    const usersGate = new Promise(resolve => { releaseUsers = resolve; });
    const usersFinished = new Promise(resolve => { usersDone = resolve; });
    await admin.route('**/api/admin/users?*', async route => { await usersGate; try { await route.continue(); } finally { usersDone(); } });
    await admin.locator('[data-admin-tab="users"]').click();
    assert.match(await admin.locator('#admin-head').textContent(), /表示名/);
    assert.equal(await admin.locator('#admin-body tr').count(), 0);
    assert.equal(await admin.locator('#admin-list-region').getAttribute('aria-busy'), 'true');
    await admin.locator('[data-admin-tab="blacklist"]').click();
    await admin.locator('#admin-list-region:not([aria-busy])').waitFor();
    releaseUsers(); await usersFinished;
    await admin.unroute('**/api/admin/users?*');
    assert.match(await admin.locator('#admin-head').textContent(), /登録回数/);

    await admin.locator('[data-admin-tab="users"]').click(); await admin.locator('#admin-search-help').filter({ hasText: 'ユーザー ID' }).waitFor();
    await admin.locator('#admin-search').fill('dashboard-tester'); await admin.locator('#admin-search-form button').click(); await admin.locator('#admin-body').filter({ hasText: userId }).waitFor();
    await admin.setViewportSize({ width: 320, height: 700 }); assert.equal(await admin.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true); await checkFonts(admin);
    await admin.screenshot({ path: path.join(os.tmpdir(), 'az-mirai-admin-mobile.png'), fullPage: true });
    // Destructive UI checks use disposable records and a fake Discord client only.
    const disposable = '789012345678901234';
    await db.upsertUser({ id: disposable, username: 'disposable-user' });
    await db.query("INSERT INTO blacklist(user_id,reason) VALUES($1,'<img src=x onerror=alert(1)>')", [disposable]);
    await db.saveSettings(secondId, { ...defaultSettings(), roleId, enabled: true }, userId);
    const selectAdmin = async kind => {
      const response = admin.waitForResponse(res => new URL(res.url()).pathname === `/api/admin/${kind}`);
      await admin.locator(`[data-admin-tab="${kind}"]`).click(); await response;
    };
    const openAction = async (action, id) => {
      await admin.locator(`[data-admin-action="${action}"][data-target-id="${id}"]`).click();
      await admin.locator('#admin-confirm').waitFor();
      assert.equal(await admin.locator('#admin-confirm-id').evaluate(el => el === document.activeElement), true);
      assert.equal(await admin.locator('#admin-confirm-submit').isDisabled(), true);
    };
    const confirmAction = async id => {
      await admin.locator('#admin-confirm-id').fill(id); await admin.locator('#admin-confirm-reason').fill('<img src=x onerror=alert(1)> browser test');
      const result = admin.waitForResponse(res => new URL(res.url()).pathname === '/api/admin/actions/execute');
      await admin.locator('#admin-confirm-submit').click(); assert.equal((await result).status(), 200);
      await admin.locator('#admin-confirm').waitFor({ state: 'hidden' });
      await admin.locator('#admin-status').filter({ hasText: '実行しました' }).waitFor();
    };
    await selectAdmin('users'); await openAction('user.delete', disposable); await checkFonts(admin);
    await admin.screenshot({ path: path.join(os.tmpdir(), 'az-mirai-admin-confirm-mobile.png'), fullPage: true });
    assert.equal(await admin.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    await admin.locator('#admin-confirm-id').fill(userId); await admin.locator('#admin-confirm-reason').fill('wrong ID');
    assert.equal(await admin.locator('#admin-confirm-submit').isDisabled(), true);
    await admin.keyboard.press('Escape'); assert.equal((await db.query('SELECT id FROM users WHERE id=$1', [disposable])).rowCount, 1);
    await openAction('user.delete', disposable); await confirmAction(disposable);
    assert.equal((await db.query('SELECT id FROM users WHERE id=$1', [disposable])).rowCount, 0);
    assert.equal((await db.query('SELECT user_id FROM blacklist WHERE user_id=$1', [disposable])).rowCount, 1);
    assert.equal(await admin.locator('#admin-operations img').count(), 0);
    await selectAdmin('blacklist'); await openAction('blacklist.delete', disposable); await confirmAction(disposable);
    assert.equal((await db.query('SELECT user_id FROM blacklist WHERE user_id=$1', [disposable])).rowCount, 0);
    await selectAdmin('servers'); await openAction('server.leave', secondId);
    assert.match(await admin.locator('#admin-confirm-impact').textContent(), /保存済みのサーバー設定は残/);
    await confirmAction(secondId); assert.equal(departures, 1); assert.equal((await db.getSettings(secondId)).enabled, false);
    await openAction('server.delete', secondId); await confirmAction(secondId);
    assert.equal((await db.query('SELECT guild_id FROM guild_settings WHERE guild_id=$1', [secondId])).rowCount, 0);
    const ownerSecret = speakeasy.generateSecret().base32;
    await db.query('UPDATE users SET totp_secret=$2,totp_last_counter=-1 WHERE id=$1', [userId, encrypt(ownerSecret, c.DATA_ENCRYPTION_KEY)]);
    await db.query("INSERT INTO blacklist(user_id,reason) VALUES($1,'MFA browser test')", [disposable]);
    await selectAdmin('blacklist'); await openAction('blacklist.delete', disposable);
    assert.equal(await admin.locator('#admin-confirm-mfa-field').isVisible(), true);
    await admin.locator('#admin-confirm-id').fill(disposable); await admin.locator('#admin-confirm-reason').fill('MFA test');
    assert.equal(await admin.locator('#admin-confirm-submit').isDisabled(), true);
    await admin.locator('#admin-confirm-code').fill(speakeasy.totp({ secret: ownerSecret, encoding: 'base32' })); await confirmAction(disposable);
    assert.equal((await db.query('SELECT user_id FROM blacklist WHERE user_id=$1', [disposable])).rowCount, 0);
    await db.query('UPDATE users SET totp_secret=NULL WHERE id=$1', [userId]);
    assert.equal((await db.getSettings(guildId)).enabled, true); assert.deepEqual(errors, []);
    // An imported profile has no active verification yet; it still needs no birthday re-entry.
    await db.query('UPDATE users SET verified_at=NULL WHERE id=$1', [userId]);
    await page.reload(); await page.locator('#settings-panel').waitFor(); await page.locator('#server-feedback[data-state="ready"]').waitFor();
    const legacyRenewal = page.waitForResponse(response => new URL(response.url()).pathname === '/api/verify');
    await page.locator('.personal-nav [data-view="verify"]').click();
    const restored = await legacyRenewal; assert.equal(restored.status(), 200); assert.deepEqual(restored.request().postDataJSON(), { captchaToken: 'test-captcha' });
    await page.locator('#account-view').waitFor();
    assert.equal(new URL(page.url()).searchParams.get('view'), 'account');
    // Use the Discord default when no custom avatar exists; failed CDN images fall back locally.
    const avatarPage = await context.newPage();
    let testAvatar = null;
    await avatarPage.route('**/api/me', async route => {
      const response = await route.fetch(), data = await response.json();
      data.user.avatar = testAvatar; data.user.displayName = '長いアカウント名'.repeat(10);
      await route.fulfill({ response, json: data });
    });
    await avatarPage.goto(c.APP_URL + '/dashboard/?view=account');
    await avatarPage.locator('#session-account').waitFor();
    await avatarPage.waitForFunction(() => document.querySelector('#user-avatar').naturalWidth > 0);
    assert.equal(await avatarPage.locator('#user-avatar').getAttribute('src'), `https://cdn.discordapp.com/embed/avatars/${(BigInt(userId) >> 22n) % 6n}.png`);
    await avatarPage.setViewportSize({ width: 320, height: 800 });
    await avatarPage.evaluate(() => { document.documentElement.style.fontSize = '200%'; });
    assert.equal(await avatarPage.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    await checkFonts(avatarPage); await checkHeader(avatarPage);
    assert.equal(await avatarPage.locator('#user-name').getAttribute('title'), '長いアカウント名'.repeat(10));
    testAvatar = 'fedcba9876543210fedcba9876543210';
    await avatarPage.route('https://cdn.discordapp.com/avatars/**', route => route.fulfill({ status: 404, body: '' }));
    await avatarPage.reload();
    await avatarPage.waitForFunction(() => { const avatar = document.querySelector('#user-avatar'); return avatar.getAttribute('src') === '/assets/account.svg' && avatar.naturalWidth > 0; });
    const logoutContext = await browser.newContext();
    await logoutContext.addCookies([{ name: 'az_session', value: await db.createSession(userId), url: c.APP_URL, httpOnly: true, sameSite: 'Lax' }]);
    const logoutPage = await logoutContext.newPage();
    await logoutPage.route('https://cdn.discordapp.com/**', route => route.abort());
    await logoutPage.goto(c.APP_URL + '/dashboard/?view=account');
    await logoutPage.locator('.topbar #logout').click();
    await logoutPage.waitForURL(c.APP_URL + '/');
    assert.equal(await logoutPage.locator('a[href="/auth/discord"]').count(), 1);
    await logoutPage.goto(c.APP_URL + '/dashboard/'); await logoutPage.locator('#login-view').waitFor();
    assert.equal(await logoutPage.locator('#session-account').isVisible(), false);
    await logoutContext.close();
    await avatarPage.close();
    // Deliberately provoked conflict and service failures may produce HTTP console messages.
    assert.ok(consoleErrors.every(e => e.includes('409') || e.includes('503')), consoleErrors.join('\n'));
    const anonymous = await browser.newPage(); await anonymous.goto(`${c.APP_URL}/dashboard/`); await anonymous.locator('#login-view').waitFor();
    await checkFonts(anonymous); await anonymous.goto(c.APP_URL + '/'); await checkFonts(anonymous);
    assert.equal(await anonymous.locator('a[href="/auth/discord"]').count(), 1);
    assert.equal(await anonymous.locator('a[href="/dashboard/"]').count(), 0);
    const landing = await context.newPage(); await landing.goto(c.APP_URL + '/');
    assert.equal(await landing.locator('a[href="/dashboard/"]').count(), 1); assert.equal(await landing.locator('a[href="/auth/discord"]').count(), 0); await landing.close();
    await anonymous.keyboard.press('Tab'); assert.equal(await anonymous.locator('.skip-link').evaluate(el => el === document.activeElement), true);
    await anonymous.keyboard.press('Enter'); assert.equal(await anonymous.locator('#home-main').evaluate(el => el === document.activeElement), true);
    const missing = await anonymous.goto(c.APP_URL + '/not-a-page'); assert.equal(missing.status(), 404); await checkFonts(anonymous);
    console.log('Browser checks passed: standard server search input and full-height desktop list, single-row right-aligned header account and logout, Discord custom/default avatars and image failure fallback, narrow screens and long account names, header logout session invalidation, bounded sidebar targets, search border containment, long list scrolling, six viewport widths and complete navigation row hit targets, automatic recovery after completed empty index, continued refresh after completion and immediate refresh on tab return, styled shell before session data, immediate page and URL before server response, stable tab geometry, safe cancellation and retry, parallel admin loads and stale response protection, index preparation and automatic refresh, home before guild list, session-aware single landing entry, URL restore/back/forward and unsaved navigation guard, change comparison and conflict recovery, desktop/mobile, fonts >=14px, 200% text, keyboard skip link, age 0–12, captcha-only automatic renewal, owner administration with deletion/departure confirmations and history, settings conflict, VPN disabled attribute removal and saved false, audit, extension key issuance/revocation and secret clearing at 320px/200% text, MFA and anonymous access.');
    console.log(`Screenshots: ${path.join(os.tmpdir(), 'az-mirai-dashboard-desktop.png')}, ${path.join(os.tmpdir(), 'az-mirai-dashboard-mobile.png')}`);
  } finally {
    if (browser) await browser.close();
    if (server) await new Promise(resolve => server.close(resolve));
    await db.close(); await bootstrap.query(`DROP SCHEMA ${schema} CASCADE`); await bootstrap.end();
  }
}
main().catch(e => { console.error(e); process.exitCode = 1; });
