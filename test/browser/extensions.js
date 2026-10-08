'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const http = require('node:http');
const path = require('node:path');
const { chromium } = require('playwright');
const { build } = require('../../scripts/build-extensions');
const { assertTextContrast } = require('./contrast');
const root = path.resolve(__dirname, '../..');
async function checkNativePopup(context, worker, extensionId) {
  // An ordinary tab has an existing viewport and cannot expose popup autosizing bugs.
  // Browser action popups are CDP targets that Playwright does not list as pages.
  const session = await context.newCDPSession(context.pages()[0]);
  let target, sequence = 0;
  try {
    await worker.evaluate(() => chrome.action.openPopup());
    for (let attempt = 0; attempt < 50 && !target; attempt++) {
      target = (await session.send('Target.getTargets')).targetInfos.find(item => item.url === `chrome-extension://${extensionId}/popup.html`);
      if (!target) await new Promise(resolve => setTimeout(resolve, 100));
    }
    assert.ok(target, 'The browser action must open an actual extension popup');
    const { sessionId } = await session.send('Target.attachToTarget', { targetId: target.targetId, flatten: false });
    const send = (method, params) => new Promise((resolve, reject) => {
      const id = ++sequence;
      const cleanup = () => { clearTimeout(timer); session.off('Target.receivedMessageFromTarget', receive); };
      const receive = event => {
        if (event.sessionId !== sessionId) return;
        const message = JSON.parse(event.message);
        if (message.id !== id) return;
        cleanup();
        if (message.error) reject(new Error(message.error.message)); else resolve(message.result);
      };
      const timer = setTimeout(() => { cleanup(); reject(new Error(`Popup CDP command timed out: ${method}`)); }, 5000);
      session.on('Target.receivedMessageFromTarget', receive);
      session.send('Target.sendMessageToTarget', { sessionId, message: JSON.stringify({ id, method, params }) }).catch(error => { cleanup(); reject(error); });
    });
    const evaluate = async expression => {
      const result = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
      assert.equal(result.exceptionDetails, undefined, 'Native popup JavaScript should succeed');
      return result.result.value;
    };
    await evaluate('new Promise(resolve => { if (document.readyState === "complete") resolve(); else window.addEventListener("load", resolve, { once: true }); })');
    for (const zoom of [100, 200]) {
      await evaluate(`document.documentElement.style.fontSize = '${zoom}%'; new Promise(resolve => setTimeout(resolve, 300))`);
      const layout = await evaluate(`(() => {
        const controls = [...document.querySelectorAll('input:not([type=checkbox]), button')].map(element => {
          const box = element.getBoundingClientRect(); return { tag: element.tagName, left: box.left, right: box.right, width: box.width, height: box.height };
        });
        return { width: innerWidth, scrollWidth: document.documentElement.scrollWidth, bodyWidth: document.body.getBoundingClientRect().width, controls };
      })()`);
      assert.ok(layout.width >= 360 && layout.width <= 400, `Native popup must retain a usable width at ${zoom}%: ${JSON.stringify(layout)}`);
      assert.equal(layout.bodyWidth, 360);
      assert.ok(layout.scrollWidth <= layout.width, 'Native popup must not scroll horizontally');
      assert.ok(layout.controls.every(box => box.left >= 0 && box.right <= layout.width && box.width >= (box.tag === 'INPUT' ? 200 : 44) && box.height >= 44), `Popup controls must fit and remain usable: ${JSON.stringify(layout)}`);
    }
    await evaluate('document.documentElement.style.fontSize = ""; new Promise(resolve => setTimeout(resolve, 300))');
    const screenshot = await send('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(path.join(os.tmpdir(), 'az-mirai-extension-native-popup.png'), Buffer.from(screenshot.data, 'base64'));
  } finally {
    if (target) await session.send('Target.closeTarget', { targetId: target.targetId }).catch(() => {});
    await session.detach();
  }
}
async function main() {
  build();
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'az-mirai-extension-'));
  const extension = path.join(profile, 'extension');
  let context, verifiedAt = null, requests = 0, loggedIn = true, failure = null;
  const secret = 'browser-test-'.padEnd(43, 'x'), sessionCookie = 'isolated-test-session';
  const seen = [];
  const server = http.createServer(async (request, response) => {
    const url = new URL(request.url, 'http://localhost'); seen.push(url.pathname);
    const json = (value, status = 200) => { response.writeHead(status, { 'Content-Type': 'application/json', ...(status === 429 ? { 'Retry-After': '900' } : {}) }); response.end(JSON.stringify(value)); };
    if (url.pathname === '/api/me') {
      if (!loggedIn || !request.headers.cookie?.includes(`az_session=${sessionCookie}`)) return json({ error: 'No existing login' }, 401);
      return json({ user: { verifiedAt: new Date().toISOString(), hasVerificationProfile: true }, csrfToken: 'test-csrf', mfaPending: false });
    }
    if (url.pathname === '/api/extension/link') {
      assert.ok(request.headers.cookie?.includes(`az_session=${sessionCookie}`)); assert.equal(request.headers['x-csrf-token'], 'test-csrf');
      return json({ ok: true, token: secret });
    }
    if (url.pathname === '/api/extension/renew') {
      const parts = []; for await (const chunk of request) parts.push(chunk);
      assert.deepEqual(JSON.parse(Buffer.concat(parts).toString()), {});
      assert.equal(request.headers.authorization, 'Bearer ' + secret);
      assert.equal(request.headers.cookie, undefined, 'Recurring renewal must not depend on website cookies');
      if (failure) return json({ error: 'Simulated failure' }, failure);
      requests++; verifiedAt = new Date().toISOString(); return json({ ok: true, completedAt: verifiedAt });
    }
    response.writeHead(404); response.end('No authentication pages exist in this fixture');
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const origin = `http://127.0.0.1:${server.address().port}`;
  fs.cpSync(path.join(root, 'extensions/dist/chromium'), extension, { recursive: true });
  // Native extension permission prompts are not exposed in headless mode.
  // Only this disposable fixture pregrants the exact isolated test origin.
  const manifest = JSON.parse(fs.readFileSync(path.join(extension, 'manifest.json')));
  manifest.host_permissions = [`${origin}/*`];
  fs.writeFileSync(path.join(extension, 'manifest.json'), JSON.stringify(manifest));
  try {
    context = await chromium.launchPersistentContext(profile, { channel: 'chromium', headless: true, args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`] });
    await context.addCookies([{ name: 'az_session', value: sessionCookie, url: origin, httpOnly: true, sameSite: 'Lax' }]);
    let [worker] = context.serviceWorkers(); if (!worker) worker = await context.waitForEvent('serviceworker');
    const extensionId = new URL(worker.url()).hostname;
    await checkNativePopup(context, worker, extensionId);
    const popup = await context.newPage(); const errors = [], opened = [];
    context.on('page', page => { opened.push(page); page.on('pageerror', problem => errors.push(problem.message)); });
    await popup.goto(`chrome-extension://${extensionId}/popup.html`);
    await popup.locator('#status').filter({ hasText: '停止中' }).waitFor();
    assert.equal(await popup.locator('#enabled').isChecked(), false);
    await popup.locator('#origin').fill(origin); await popup.locator('#enabled').check(); await popup.locator('#save').click();
    await popup.locator('#feedback').filter({ hasText: '設定を保存しました' }).waitFor();
    const state = () => worker.evaluate(() => chrome.storage.local.get(['settings', 'progress', 'credential']));
    const waitState = async kind => {
      for (let n = 0; n < 100; n++) { const data = await state(); if (data.progress?.kind === kind) return data; await popup.waitForTimeout(100); }
      throw new Error(`Extension did not reach ${kind}; current status: ${(await state()).progress?.kind}`);
    };
    const trigger = async (reset = true) => {
      if (reset) await worker.evaluate(async () => { const { progress } = await chrome.storage.local.get('progress'); await chrome.storage.local.set({ progress: { ...progress, lastAttemptAt: null, retryAt: null } }); });
      await worker.evaluate(() => chrome.alarms.create('az-mirai-renewal', { when: Date.now() + 50 }));
    };
    await trigger(); await waitState('success'); assert.equal(requests, 1);
    assert.deepEqual(seen, ['/api/me', '/api/extension/link', '/api/extension/renew']);
    assert.equal((await state()).credential.token, secret);
    const permissions = await worker.evaluate(() => chrome.permissions.getAll());
    assert.deepEqual(permissions.origins, [`${origin}/*`]); assert.deepEqual(permissions.permissions.sort(), ['alarms', 'storage']);
    // A completed pairing continues with no website session, login or captcha.
    loggedIn = false; await context.clearCookies(); await trigger();
    await popup.waitForFunction(() => document.querySelector('#last-success').textContent !== '未実行');
    for (let n = 0; n < 50 && requests !== 2; n++) await popup.waitForTimeout(100);
    assert.equal(requests, 2); await waitState('success'); assert.equal(seen.filter(route => route === '/api/me').length, 1);
    failure = 429; await trigger(); await waitState('error');
    const delayed = await state(); assert.ok(delayed.progress.retryAt >= Date.now() + 890000);
    const attempts = seen.length; await trigger(false); await popup.waitForTimeout(200); assert.equal(seen.length, attempts);
    failure = 401; await trigger(); await waitState('unlinked');
    await trigger(); await popup.waitForTimeout(200); assert.equal(seen.filter(route => route === '/api/extension/link').length, 1);
    // Manual update uses the same hidden API request, never an authentication tab.
    failure = null; await worker.evaluate(async () => { const { progress } = await chrome.storage.local.get('progress'); await chrome.storage.local.set({ progress: { ...progress, lastAttemptAt: null, retryAt: null } }); });
    await popup.locator('#renew').click(); await waitState('success'); assert.equal(requests, 3);
    await popup.locator('#stop').click(); assert.equal((await state()).settings.enabled, false);
    assert.equal(await worker.evaluate(() => chrome.alarms.get('az-mirai-renewal')), undefined);
    assert.equal(await worker.evaluate(() => chrome.alarms.get('az-mirai-retry')), undefined);
    assert.deepEqual(opened, [], 'Neither successful renewals nor failures may open any tabs or windows');
    assert.ok(seen.every(route => ['/api/me', '/api/extension/link', '/api/extension/renew'].includes(route)));
    for (const width of [360, 400]) {
      await popup.setViewportSize({ width, height: 900 });
      for (const zoom of [100, 200]) {
        await popup.evaluate(zoom => { document.documentElement.style.fontSize = zoom + '%'; }, zoom);
        assert.equal(await popup.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
        await assertTextContrast(popup);
      }
    }
    await popup.evaluate(() => { document.documentElement.style.fontSize = ''; });
    await popup.screenshot({ path: path.join(os.tmpdir(), 'az-mirai-extension-popup.png'), fullPage: true });
    assert.deepEqual(errors, []);
    console.log('Extension browser checks passed: actual Chromium MV3 loading, native popup sizing at 100%/200%, HttpOnly/SameSite cookie enrollment, background API renewal after cookie expiry, zero authentication pages/tabs, silent failure/backoff/revocation, manual background update, pause, contrast and overflow. Native permission-dialog confirmation requires a manual browser check.');
  } finally { if (context) await context.close(); await new Promise(resolve => server.close(resolve)); fs.rmSync(profile, { recursive: true, force: true }); }
}
main().catch(problem => { console.error(problem); process.exitCode = 1; });
