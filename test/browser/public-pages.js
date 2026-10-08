'use strict';
const assert = require('node:assert/strict');
const { assertTextContrast } = require('./contrast');
const os = require('node:os');
const path = require('node:path');
const { chromium } = require('playwright');
const { createApp } = require('../../src/app');
const { config } = require('../helpers');
const { build } = require('../../scripts/build-extensions');
async function main() {
  build();
  const c = config({ PUBLIC_OPERATOR_NAME: '公開テスト運営者', PUBLIC_CONTACT_EMAIL: 'support@example.com', PUBLIC_DONATION_URL: 'https://donate.example.com/', PUBLIC_SUPPORT_URL: 'https://support.example.com/', PUBLIC_CONTACT_FORM_URL: 'https://forms.example.com/', IP_RISK_MODE: 'free' });
  let emailAttempts = 0;
  const server = createApp({ config: c, db: { consumeRateLimit: async () => ({ allowed: ++emailAttempts <= 5, retryAfter: 60 }) }, bot: {}, providers: { captcha: async (value, ip, action) => action === 'contact_email' && value === 'valid-token' } }).listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  const origin = `http://127.0.0.1:${server.address().port}`;
  c.APP_URL = origin;
  let browser;
  try {
    browser = await chromium.launch({ headless: true });
    const context = await browser.newContext({ javaScriptEnabled: false, viewport: { width: 1280, height: 900 } });
    const page = await context.newPage();
    const checkLayout = async () => {
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, `page overflows: ${page.url()}`);
      const small = await page.evaluate(() => [...document.querySelectorAll('body *')].filter(el => el.getClientRects().length && [...el.childNodes].some(n => n.nodeType === Node.TEXT_NODE && n.textContent.trim()) && parseFloat(getComputedStyle(el).fontSize) < 14).map(el => el.tagName));
      assert.deepEqual(small, []); await assertTextContrast(page);
    };
    for (const name of ['extensions', 'privacy', 'terms', 'safety', 'donate', 'contact', 'sitemap']) {
      const response = await page.goto(`${origin}/${name}/`); assert.equal(response.status(), 200);
      assert.equal(await page.locator('h1').count(), 1); assert.equal(await page.locator('main').isVisible(), true);
      assert.equal(await page.locator('.public-nav [aria-current=page]').getAttribute('href'), `/${name}/`);
      await checkLayout(); await page.keyboard.press('Tab'); assert.equal(await page.locator('.skip-link').evaluate(el => el === document.activeElement), true);
      await page.keyboard.press('Enter'); assert.equal(await page.locator('#public-main').evaluate(el => el === document.activeElement), true);
      await page.setViewportSize({ width: 320, height: 700 }); await checkLayout();
      await page.evaluate(() => { document.documentElement.style.fontSize = '200%'; }); await checkLayout();
      await page.evaluate(() => { document.documentElement.style.fontSize = ''; });
      if (name === 'contact') await page.screenshot({ path: path.join(os.tmpdir(), 'az-mirai-public-contact-mobile.png'), fullPage: true });
      await page.setViewportSize({ width: 1280, height: 900 });
      const localLinks = await page.locator('a[href^="/"]').evaluateAll(links => [...new Set(links.map(link => link.getAttribute('href')))]);
      for (const target of localLinks) assert.equal((await context.request.get(origin + target)).status(), 200, `broken link ${target}`);
      if (name === 'extensions') {
        assert.equal(await page.locator('.extension-download').count(), 3);
        const downloadEvent = page.waitForEvent('download');
        await page.locator('a[href="/extensions/downloads/chromium.zip"]').click();
        const download = await downloadEvent; assert.match(download.suggestedFilename(), /^az-mirai-chromium-\d+\.\d+\.\d+\.zip$/); assert.equal(await download.failure(), null);
        assert.match(await page.locator('#updates').textContent(), /ZIP版/);
        await page.setViewportSize({ width: 320, height: 700 });
        await page.locator('.extension-download details').first().locator('summary').click(); await checkLayout();
        await page.evaluate(() => { document.documentElement.style.fontSize = '200%'; }); await checkLayout();
        await page.screenshot({ path: path.join(os.tmpdir(), 'az-mirai-extension-downloads-mobile.png'), fullPage: true });
        await page.evaluate(() => { document.documentElement.style.fontSize = ''; }); await page.setViewportSize({ width: 1280, height: 900 });
      }
    }
    await page.goto(origin + '/'); await page.locator('footer a[href="/safety/"]').click(); assert.equal(new URL(page.url()).pathname, '/safety/');
    await page.goto(origin + '/dashboard/'); assert.equal(await page.locator('footer a[href="/privacy/"]').count(), 1);
    const interactive = await browser.newContext({ viewport: { width: 320, height: 700 } });
    await interactive.route('https://challenges.cloudflare.com/turnstile/v0/api.js*', route => route.fulfill({ contentType: 'application/javascript', body: `window.turnstile = {
      render(el, options) { window.emailOptions = options; el.textContent = 'テスト用の人間確認'; return 'email-widget'; },
      reset() {}, remove() {}
    };` }));
    const emailPage = await interactive.newPage(), errors = []; emailPage.on('pageerror', error => errors.push(error.message));
    const initial = await emailPage.goto(origin + '/contact/'); assert.ok(!(await initial.text()).includes('support@example.com'));
    assert.equal(await emailPage.locator('a[href^="mailto:"]').count(), 0);
    await emailPage.locator('#contact-email-start').click(); await emailPage.locator('#contact-email-captcha').filter({ hasText: 'テスト用の人間確認' }).waitFor();
    assert.equal(await emailPage.evaluate(() => window.emailOptions.action), 'contact_email');
    assert.equal(await emailPage.locator('#contact-email-start').isDisabled(), true);
    await emailPage.evaluate(() => window.emailOptions['expired-callback']()); assert.equal(await emailPage.locator('#contact-email-start').isEnabled(), true);
    await emailPage.locator('#contact-email-start').click();
    let response = emailPage.waitForResponse(r => new URL(r.url()).pathname === '/contact/email');
    await emailPage.evaluate(() => window.emailOptions.callback('bad-token')); assert.equal((await response).status(), 403);
    await emailPage.locator('#contact-email-status').filter({ hasText: '人間確認に失敗' }).waitFor();
    assert.equal(await emailPage.locator('a[href^="mailto:"]').count(), 0); assert.equal(await emailPage.locator('#contact-email-start').isEnabled(), true);
    await emailPage.locator('#contact-email-start').click();
    response = emailPage.waitForResponse(r => new URL(r.url()).pathname === '/contact/email');
    await emailPage.evaluate(() => window.emailOptions.callback('valid-token')); assert.equal((await response).status(), 200);
    await emailPage.locator('#contact-email-result').waitFor(); assert.equal(await emailPage.locator('#contact-email-result a').textContent(), 'support@example.com');
    assert.equal(await emailPage.locator('#contact-email-result a').getAttribute('href'), 'mailto:support@example.com');
    assert.equal(await emailPage.locator('#contact-email-start').isHidden(), true); assert.equal(emailAttempts, 2);
    assert.equal(await emailPage.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    await emailPage.evaluate(() => { document.documentElement.style.fontSize = '200%'; });
    assert.equal(await emailPage.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    await emailPage.reload(); assert.equal(await emailPage.locator('a[href^="mailto:"]').count(), 0);
    assert.deepEqual(errors, []);
    console.log('Public page browser checks passed: seven anonymous pages without JavaScript, actual extension ZIP download, navigation, local links, keyboard skip, minimum 14px, 320px width and 200% text including checksums; email hidden until server-approved captcha with expiry/retry handling.');
  } finally { if (browser) await browser.close(); await new Promise(resolve => server.close(resolve)); }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
