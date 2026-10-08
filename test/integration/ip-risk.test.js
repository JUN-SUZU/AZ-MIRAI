'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { Pool } = require('pg');
const request = require('supertest');
const Database = require('../../src/database');
const { migrate } = require('../../scripts/migrate');
const { createIpRisk } = require('../../src/ip-risk');
const { createApp } = require('../../src/app');
const { config, userId } = require('../helpers');

test('IP risk cache, shared rolling quota and provider switching', { skip: !process.env.TEST_DATABASE_URL }, async t => {
  const schema = `risk_az_${crypto.randomBytes(8).toString('hex')}`;
  const bootstrap = new Pool({ connectionString: process.env.TEST_DATABASE_URL });
  await bootstrap.query(`CREATE SCHEMA ${schema}`);
  const c = config({ DATABASE_URL: process.env.TEST_DATABASE_URL, IP_RISK_MODE: 'free', IP_RISK_REQUESTS_PER_MINUTE: '3' });
  c.database.options = `-c search_path=${schema}`;
  const db = new Database(c);
  let calls = 0, status = 200, headers = {}, body = { status: 'success', countryCode: 'JP', proxy: false }, urls = [];
  t.mock.method(globalThis, 'fetch', async url => {
    calls++; urls.push(url);
    await new Promise(resolve => setTimeout(resolve, 25));
    return { ok: status === 200, status, headers: new Headers(headers), json: async () => body };
  });
  const reset = async () => { await db.query('TRUNCATE ip_risk_cache,ip_risk_limits'); calls = 0; status = 200; headers = {}; body = { status: 'success', countryCode: 'JP', proxy: false }; urls = []; };
  try {
    await migrate(db);
    await t.test('concurrent processes coalesce the same IP and store only a keyed digest', async () => {
      const services = [createIpRisk(c, db), createIpRisk(c, db)];
      const results = await Promise.all(Array.from({ length: 8 }, (_, i) => services[i % 2]('1.1.1.1')));
      assert.equal(calls, 1); assert.ok(results.every(r => r.country === 'JP' && r.vpn === false));
      const stored = (await db.query('SELECT * FROM ip_risk_cache')).rows;
      assert.equal(stored.length, 1); assert.match(stored[0].cache_key, /^[a-f0-9]{64}$/);
      assert.ok(!JSON.stringify(stored).includes('1.1.1.1'));
      await services[0]('1.1.1.1'); assert.equal(calls, 1);
      await db.query("UPDATE ip_risk_cache SET expires_at=now()-interval '1 second'");
      await services[0]('1.1.1.1'); assert.equal(calls, 2);
    });
    await t.test('quota is shared between instances, uses a rolling minute and admits cached reads', async () => {
      await reset(); const risk = createIpRisk(c, db);
      await Promise.all(['1.1.1.1', '8.8.8.8', '9.9.9.9'].map(ip => createIpRisk(c, db)(ip)));
      await assert.rejects(() => risk('8.8.4.4'), e => e.status === 503 && e.retryAfter > 0);
      assert.equal(calls, 3); await risk('1.1.1.1'); assert.equal(calls, 3);
      await db.query("UPDATE ip_risk_limits SET requests=ARRAY[clock_timestamp()-interval '61 seconds',clock_timestamp()-interval '59 seconds',clock_timestamp()-interval '1 second']");
      await risk('8.8.4.4'); assert.equal(calls, 4);
      await assert.rejects(() => risk('4.4.4.4'), { status: 503 });
      assert.equal((await db.query('SELECT cardinality(requests) AS n FROM ip_risk_limits')).rows[0].n, 3);
    });
    await t.test('upstream quota headers and HTTP 429 persist a cooldown through provider recreation', async () => {
      await reset(); headers = { 'x-rl': '0', 'x-ttl': '70' };
      await createIpRisk(c, db)('1.1.1.1');
      await assert.rejects(() => createIpRisk(c, db)('8.8.8.8'), e => e.retryAfter >= 69);
      assert.equal(calls, 1);
      await reset(); status = 429; headers = { 'retry-after': '90' };
      await assert.rejects(() => createIpRisk(c, db)('1.1.1.1'), e => e.retryAfter === 90);
      await assert.rejects(() => createIpRisk(c, db)('8.8.8.8'), e => e.retryAfter >= 89);
      assert.equal(calls, 1);
    });
    await t.test('invalid responses consume quota, never enter the cache and cannot grant access', async () => {
      await reset(); body = { status: 'success', countryCode: 'JP', proxy: 'false' };
      const risk = createIpRisk(c, db);
      for (let i = 0; i < 3; i++) await assert.rejects(() => risk('1.1.1.1'), { status: 503 });
      await assert.rejects(() => risk('1.1.1.1'), { status: 503 }); assert.equal(calls, 3);
      assert.equal((await db.query('SELECT count(*)::int AS n FROM ip_risk_cache')).rows[0].n, 0);
    });
    await t.test('switching to pro uses HTTPS and a separate cache without persisting the key', async () => {
      await reset(); await createIpRisk(c, db)('1.1.1.1');
      const pro = { ...c, ...config({ IP_RISK_MODE: 'pro', IP_API_KEY: 'fictional-test-key', DATA_ENCRYPTION_KEY: c.DATA_ENCRYPTION_KEY }) };
      await createIpRisk(pro, db)('1.1.1.1'); assert.equal(calls, 2);
      assert.equal(new URL(urls[1]).protocol, 'https:');
      assert.equal(new URL(urls[1]).hostname, 'pro.ip-api.com');
      assert.equal(new URL(urls[1]).searchParams.get('key'), 'fictional-test-key');
      const stored = JSON.stringify((await db.query('SELECT * FROM ip_risk_cache')).rows) + JSON.stringify((await db.query('SELECT * FROM ip_risk_limits')).rows);
      assert.ok(!stored.includes('fictional-test-key')); assert.ok(!stored.includes('1.1.1.1'));
    });
    await t.test('retry guidance reaches the verification API and verification stays incomplete', async () => {
      await reset(); status = 429; headers = { 'retry-after': '90' };
      await db.upsertUser({ id: userId, username: 'test-user' });
      const raw = await db.createSession(userId), session = await db.getSession(raw);
      const app = createApp({ config: c, db, bot: { isReady: () => true }, providers: { captcha: async () => true, ipRisk: createIpRisk(c, db) } });
      const response = await request(app).post('/api/verify').set('Cookie', `az_session=${raw}`).set('Origin', c.APP_URL).set('X-CSRF-Token', session.csrf_token).send({ birthday: '2000-01-01', language: 'ja', captchaToken: 'test' }).expect(503);
      assert.equal(response.headers['retry-after'], '90'); assert.equal(response.body.retryAfter, 90);
      assert.equal((await db.query('SELECT verified_at FROM users WHERE id=$1', [userId])).rows[0].verified_at, null);
    });
  } finally { await db.close(); await bootstrap.query(`DROP SCHEMA ${schema} CASCADE`); await bootstrap.end(); }
});
