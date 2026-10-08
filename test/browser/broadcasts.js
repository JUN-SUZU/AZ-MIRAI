'use strict';
const assert = require('node:assert/strict');
const { assertTextContrast } = require('./contrast');
const crypto = require('node:crypto');
const os = require('node:os');
const path = require('node:path');
const { chromium } = require('playwright');
const { Pool } = require('pg');
const speakeasy = require('speakeasy');
const Database = require('../../src/database');
const { createApp } = require('../../src/app');
const { BroadcastWorker } = require('../../src/broadcasts');
const { migrate } = require('../../scripts/migrate');
const { defaultSettings } = require('../../src/validation');
const { encrypt } = require('../../src/security');
const { config, userId, guildId, roleId } = require('../helpers');
async function main() {
  if (!process.env.TEST_DATABASE_URL) throw new Error('TEST_DATABASE_URL を指定してください');
  const schema = `broadcast_browser_${crypto.randomBytes(8).toString('hex')}`, second = '456789012345678901';
  const bootstrap = new Pool({ connectionString: process.env.TEST_DATABASE_URL }); await bootstrap.query(`CREATE SCHEMA ${schema}`);
  const c = config({ DATABASE_URL: process.env.TEST_DATABASE_URL, SUPER_ADMIN_USER_ID: userId }); c.database.options = `-c search_path=${schema}`;
  const db = new Database(c), calls = []; let browser, server, rejectChannel = false;
  const guild = (id, name) => ({ id, name, channels: { fetch: async channelId => ({ id: channelId, guildId: id, type: 0, send: async payload => {
    if (rejectChannel) throw Object.assign(new Error('forbidden'), { status: 403 }); calls.push({ id, route: 'channel', payload }); return { id: '111111111111111111' };
  } }) }, fetchOwner: async () => ({ id: userId, send: async payload => { calls.push({ id, route: 'owner', payload }); return { id: '222222222222222222' }; } }) });
  const bot = { isReady: () => true, guildIds: () => [guildId, second], activeBroadcasts: new Set(), guildMaintenance: new Set(), client: { guilds: { cache: new Map([[guildId, guild(guildId, 'Alpha サーバー')], [second, guild(second, 'Beta サーバー')]]) } } };
  const worker = new BroadcastWorker({ db, bot });
  try {
    await migrate(db); await db.upsertUser({ id: userId, username: 'broadcast-owner' });
    await db.saveSettings(guildId, { ...defaultSettings(), notificationChannelId: roleId, notifyOwner: false }, userId);
    const secret = speakeasy.generateSecret().base32; await db.query('UPDATE users SET totp_secret=$2,totp_last_counter=-1 WHERE id=$1', [userId, encrypt(secret, c.DATA_ENCRYPTION_KEY)]);
    server = createApp({ config: c, db, bot, providers: {} }).listen(0, '127.0.0.1'); await new Promise(resolve => server.once('listening', resolve)); c.APP_URL = `http://127.0.0.1:${server.address().port}`;
    browser = await chromium.launch({ headless: true }); const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
    await context.addCookies([{ name: 'az_session', value: await db.createSession(userId), url: c.APP_URL, httpOnly: true, sameSite: 'Lax' }]);
    const page = await context.newPage(), errors = []; page.on('pageerror', error => errors.push(error.message));
    const checkLayout = async () => {
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
      const small = await page.evaluate(() => [...document.querySelectorAll('body *')].filter(el => el.getClientRects().length && ([...el.childNodes].some(n => n.nodeType === Node.TEXT_NODE && n.textContent.trim()) || el.matches('input,textarea')) && parseFloat(getComputedStyle(el).fontSize) < 14).map(el => el.id || el.tagName)); assert.deepEqual(small, []); await assertTextContrast(page);
    };
    await page.goto(c.APP_URL + '/admin/'); await page.locator('.broadcast-target input').nth(1).waitFor();
    await page.locator('#broadcast-content').fill('a'.repeat(1801)); assert.equal(await page.locator('#broadcast-content').getAttribute('aria-invalid'), 'true'); assert.equal(await page.locator('#broadcast-prepare').isDisabled(), true);
    await page.locator('#broadcast-content').fill('<img src=x onerror=alert(1)> @everyone 全体連絡'); assert.equal(await page.locator('#broadcast-prepare').isDisabled(), true);
    await page.locator('#broadcast-search').fill('Alpha'); await page.locator('#broadcast-select-visible').click(); await page.locator('#broadcast-search').fill('');
    assert.equal(await page.locator('.broadcast-target input:checked').count(), 1); assert.equal(await page.locator('#broadcast-prepare').isEnabled(), true);
    await page.locator('#broadcast-prepare').click(); await page.locator('#broadcast-confirm').waitFor();
    assert.equal(await page.locator('#broadcast-confirm-agree').evaluate(el => el === document.activeElement), true); assert.equal(await page.locator('#broadcast-confirm-send').isDisabled(), true);
    assert.equal(await page.locator('#broadcast-confirm-targets li').count(), 1); assert.equal(await page.locator('#broadcast-confirm-content img').count(), 0);
    await checkLayout(); await page.keyboard.press('Escape'); assert.equal(calls.length, 0); assert.equal((await db.query('SELECT count(*)::int AS n FROM admin_broadcast_recipients')).rows[0].n, 0);
    const openAndSend = async time => {
      await page.locator('#broadcast-prepare').click(); await page.locator('#broadcast-confirm').waitFor();
      assert.equal(await page.locator('#broadcast-confirm-mfa').isVisible(), true); await page.locator('#broadcast-confirm-agree').check(); assert.equal(await page.locator('#broadcast-confirm-send').isDisabled(), true);
      await page.locator('#broadcast-confirm-code').fill(speakeasy.totp({ secret, encoding: 'base32', time }));
      const result = page.waitForResponse(response => new URL(response.url()).pathname === '/api/admin/broadcasts/send'); await page.locator('#broadcast-confirm-send').click(); const response = await result; assert.equal(response.status(), 202);
      await page.locator('#broadcast-confirm').waitFor({ state: 'hidden' }); return (await response.json()).id;
    };
    const firstTime = Math.floor(Date.now() / 1000), first = await openAndSend(firstTime);
    await worker.tick(); assert.equal(calls.length, 1); assert.equal(calls[0].route, 'channel'); assert.equal(calls[0].id, guildId);
    await page.locator('#broadcast-refresh').click(); await page.locator('#broadcast-results').filter({ hasText: '成功・通知チャンネル' }).waitFor();
    await page.reload(); await page.locator('#broadcast-history [data-broadcast-id]').waitFor(); assert.equal(await page.locator('#broadcast-history [data-broadcast-id]').getAttribute('data-broadcast-id'), first);
    await page.locator('input[name="broadcast-scope"][value="all"]').check(); await page.locator('#broadcast-content').fill('全サーバーへの続報');
    await page.locator('#broadcast-count').filter({ hasText: '全 2 件' }).waitFor(); const all = await openAndSend(firstTime + 30);
    rejectChannel = true; await worker.tick(); await worker.tick(); assert.equal(calls.length, 3); assert.equal(calls[1].route, 'owner'); assert.equal(calls[2].route, 'owner');
    await page.locator('#broadcast-refresh').click(); await page.locator('#broadcast-detail-title').filter({ hasText: `#${all}` }).waitFor(); await page.locator('#broadcast-results').filter({ hasText: '成功・所有者 DM に切替' }).waitFor();
    assert.equal(await page.locator('#broadcast-results tr').count(), 2); await checkLayout();
    await page.evaluate(() => { document.documentElement.style.fontSize = '200%'; }); await checkLayout(); await page.evaluate(() => { document.documentElement.style.fontSize = ''; });
    await page.setViewportSize({ width: 320, height: 700 }); await checkLayout(); await page.screenshot({ path: path.join(os.tmpdir(), 'az-mirai-broadcast-mobile.png'), fullPage: true });
    assert.deepEqual(errors, []); console.log('Broadcast browser checks passed: selected/all targets, search preservation, cancel, immutable preview, MFA, channel/owner fallback, persisted results, mobile and 200% text.');
  } finally { await worker.stop(); if (browser) await browser.close(); if (server) await new Promise(resolve => server.close(resolve)); await db.close(); await bootstrap.query(`DROP SCHEMA ${schema} CASCADE`); await bootstrap.end(); }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
