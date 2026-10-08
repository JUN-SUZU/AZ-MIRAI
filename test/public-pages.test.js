'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const request = require('supertest');
const { createApp } = require('../src/app');
const { config } = require('./helpers');
const paths = ['extensions', 'privacy', 'terms', 'safety', 'donate', 'contact', 'sitemap'];
function app(overrides = {}) {
  const unexpected = () => { throw new Error('Public pages must not access authentication or the database'); };
  return createApp({ config: config(overrides), db: { query: unexpected, consumeRateLimit: unexpected, getSession: unexpected }, bot: { isReady: unexpected }, providers: {} });
}
test('public pages are readable without login, database access, scripts or cookies', async () => {
  const site = app();
  for (const name of paths) {
    const r = await request(site).get(`/${name}/`).expect(200).expect('Content-Type', /html/);
    assert.match(r.text, /<html lang="ja">/); assert.match(r.text, /id="public-main"/);
    assert.match(r.text, new RegExp(`href="/${name}/" aria-current="page"`));
    assert.match(r.text, /href="\/assets\/app.css"/);
    assert.equal(r.headers['set-cookie'], undefined); assert.equal(r.headers['cache-control'], 'no-cache');
    assert.match(r.headers['content-security-policy'], /object-src 'none'/);
    assert.doesNotMatch(r.text, /<script|<iframe/);
  }
  for (const [before, after] of [['antispam', 'safety'], ['map', 'sitemap']]) {
    await request(site).get(`/${before}/`).expect(301).expect('Location', `/${after}/`);
    await request(site).get(`/${before}`).expect(301).expect('Location', `/${after}/`);
  }
});
test('privacy reflects the current retention and IP modes without leaking credentials', async () => {
  for (const [mode, label] of [['disabled', '外部 IP 判定サービスを使用していません'], ['free', 'ip-api の無料版'], ['pro', 'ip-api Pro'], ['custom', '運営者が指定した外部 IP 判定サービス']]) {
    const site = app({ IP_RISK_MODE: mode, IP_API_KEY: 'private-pro-key', IP_RISK_URL: 'https://private-provider.test/{ip}?key=private-custom-key', SESSION_HOURS: '72', VERIFICATION_DAYS: '7', AUDIT_RETENTION_DAYS: '14', ENABLE_MESSAGE_CONTENT: 'true' });
    const r = await request(site).get('/privacy/').expect(200);
    assert.ok(r.text.includes(label)); assert.match(r.text, /認証後 7 日間/); assert.match(r.text, /最終更新から 14 日/); assert.match(r.text, /有効時間は 72 時間/);
    assert.match(r.text, /スパム検出のため Discord メッセージ本文を受信/);
    assert.doesNotMatch(r.text, /private-pro-key|private-custom-key|private-provider|test-only|postgresql:\/\//);
    if (mode === 'free') assert.match(r.text, /HTTP で送信/);
  }
});
test('public contact settings are escaped and optional destinations stay absent', async () => {
  const site = app({ PUBLIC_OPERATOR_NAME: '<img src=x onerror=alert(1)> & operator', PUBLIC_CONTACT_EMAIL: 'support@example.com', PUBLIC_SUPPORT_URL: 'https://support.example.com/?a=1&b=2', PUBLIC_CONTACT_FORM_URL: 'https://forms.example.com/', PUBLIC_ISSUES_URL: 'https://code.example.com/issues', PUBLIC_DONATION_URL: 'https://donate.example.com/', PUBLIC_SOURCE_URL: 'https://code.example.com/source' });
  const r = await request(site).get('/contact/').expect(200);
  assert.match(r.text, /&lt;img src=x onerror=alert\(1\)&gt; &amp; operator/);
  assert.doesNotMatch(r.text, /<img src=x|support@example.com|mailto:/); assert.match(r.text, /id="contact-email-start"/); assert.match(r.text, /src="\/assets\/contact.js"/);
  assert.match(r.text, /href="https:\/\/support.example.com\/\?a=1&amp;b=2"/);
  assert.match(r.text, /href="https:\/\/forms.example.com\/"/); assert.match(r.text, /href="https:\/\/code.example.com\/source"/);
  assert.match((await request(site).get('/donate/')).text, /href="https:\/\/donate.example.com\/"/);
  const empty = await request(app()).get('/contact/').expect(200);
  assert.match(empty.text, /連絡先は、現在掲載されていません/); assert.doesNotMatch(empty.text, /href="(?:mailto:|https:)/);
  assert.match((await request(app()).get('/donate/')).text, /寄付窓口を案内していません/);
});
test('configuration rejects unsafe public links and email headers', () => {
  for (const field of ['PUBLIC_SUPPORT_URL', 'PUBLIC_CONTACT_FORM_URL', 'PUBLIC_ISSUES_URL', 'PUBLIC_DONATION_URL', 'PUBLIC_SOURCE_URL']) {
    for (const value of ['javascript:alert(1)', 'data:text/html,test', 'http://example.com', 'https://user:password@example.com', 'https://' + 'a'.repeat(2049)]) assert.throws(() => config({ [field]: value }));
    assert.equal(config({ [field]: ' https://example.com/path ' })[field], 'https://example.com/path');
  }
  assert.throws(() => config({ PUBLIC_CONTACT_EMAIL: 'support@example.com\r\nBcc:other@example.com' }));
  assert.throws(() => config({ PUBLIC_OPERATOR_NAME: ' ' }));
  assert.throws(() => config({ PUBLIC_OPERATOR_NAME: 'a'.repeat(101) }));
});


test('email disclosure requires same-origin JSON, server-side captcha and shared rate limiting', async () => {
  const c = config({ PUBLIC_CONTACT_EMAIL: 'private-contact@example.com' });
  let attempts = 0, calls = [], failProvider = false;
  const site = createApp({ config: c, db: { consumeRateLimit: async (key, limit, seconds) => {
    assert.match(key, /^contact-email:/); assert.equal(limit, 5); assert.equal(seconds, 300);
    attempts++; return { allowed: attempts <= limit, retryAfter: 120 };
  } }, bot: {}, providers: { captcha: async (...args) => { calls.push(args); if (failProvider) throw new Error('private provider failure'); return args[0] === 'valid-email-token'; } } });
  const body = { captchaToken: 'valid-email-token' };
  const post = () => request(site).post('/contact/email').set('Origin', c.APP_URL);
  const hidden = await request(site).get('/contact/').expect(200);
  assert.doesNotMatch(hidden.text, /private-contact@example.com|mailto:/);
  assert.doesNotMatch((await request(site).get('/assets/contact.js').expect(200)).text, /private-contact@example.com/);
  await request(site).post('/contact/email').send(body).expect(403);
  await request(site).post('/contact/email').set('Origin', 'https://attacker.example').send(body).expect(403);
  await post().type('form').send(body).expect(415);
  assert.equal(attempts, 0); assert.equal(calls.length, 0);
  await post().send({}).expect(400);
  await post().send({ captchaToken: 'invalid-token' }).expect(403);
  assert.equal(calls.length, 1); assert.equal(calls[0][2], 'contact_email');
  failProvider = true;
  const failed = await post().send(body).expect(500);
  assert.doesNotMatch(JSON.stringify(failed.body), /private-contact|private provider/);
  failProvider = false;
  const good = await post().send(body).expect(200).expect('Cache-Control', 'no-store');
  assert.deepEqual(good.body, { email: c.PUBLIC_CONTACT_EMAIL }); assert.equal(good.headers['set-cookie'], undefined);
  await post().send(body).expect(200);
  const limited = await post().send(body).expect(429).expect('Retry-After', '120');
  assert.doesNotMatch(JSON.stringify(limited.body), /private-contact/);
  assert.equal(calls.length, 4);
  await request(app()).post('/contact/email').set('Origin', c.APP_URL).send(body).expect(404);
});
