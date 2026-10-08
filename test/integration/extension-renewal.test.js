'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const request = require('supertest');
const { Pool } = require('pg');
const Database = require('../../src/database');
const { createApp } = require('../../src/app');
const { migrate } = require('../../scripts/migrate');
const { config, userId, guildId } = require('../helpers');
const { hash } = require('../../src/security');

test('scoped extension credentials and PostgreSQL background renewal', { skip: !process.env.TEST_DATABASE_URL }, async t => {
  const schema = `test_extension_${crypto.randomBytes(8).toString('hex')}`;
  const bootstrap = new Pool({ connectionString: process.env.TEST_DATABASE_URL });
  await bootstrap.query(`CREATE SCHEMA ${schema}`);
  const c = config({ DATABASE_URL: process.env.TEST_DATABASE_URL, TRUST_PROXY: 'loopback' }); c.database.options = `-c search_path=${schema}`;
  const db = new Database(c); let captchaCalls = 0, riskCalls = 0, lastIp, riskHook;
  const providers = { captcha: async () => { captchaCalls++; return true; }, ipRisk: async ip => { riskCalls++; lastIp = ip; if (riskHook) await riskHook(); return { country: 'JP', vpn: false }; } };
  const app = createApp({ config: c, db, bot: { guildIds: () => [guildId], isReady: () => true }, providers });
  let raw, csrf, key, initial;
  const signed = (method, route) => request(app)[method](route).set('Cookie', `az_session=${raw}`).set('Origin', c.APP_URL).set('X-CSRF-Token', csrf);
  const renew = (value = key, body = {}) => request(app).post('/api/extension/renew').set('Authorization', `Bearer ${value}`).set('X-Forwarded-For', '198.51.100.42').send(body);
  const login = async () => { raw = await db.createSession(userId); csrf = (await db.getSession(raw)).csrf_token; };
  try {
    await migrate(db); await migrate(db); await db.upsertUser({ id: userId, username: 'extension-owner' }); await login();
    await t.test('enrollment requires initial verification, a completed login and secret CSRF header', async () => {
      await signed('post', '/api/extension/devices').send({}).expect(409);
      await request(app).post('/api/extension/link').send({}).expect(401);
      await request(app).post('/api/extension/link').set('Cookie', `az_session=${raw}`).send({}).expect(403);
      await signed('post', '/api/extension/link').set('Origin', 'https://attacker.example').send({}).expect(403);
      await db.query('UPDATE sessions SET mfa_pending=true WHERE token_hash=$1', [hash(raw)]);
      await signed('post', '/api/extension/link').send({}).expect(403);
      await signed('post', '/api/extension/devices').send({}).expect(403);
      await db.query('UPDATE sessions SET mfa_pending=false WHERE token_hash=$1', [hash(raw)]);
      await db.query('DELETE FROM rate_limits');
      await signed('post', '/api/verify').send({ birthday: '2000-01-01', language: 'ja', captchaToken: 'initial-captcha' }).expect(200);
      initial = (await db.query('SELECT * FROM users WHERE id=$1', [userId])).rows[0];
      key = (await signed('post', '/api/extension/link').set('Origin', 'chrome-extension://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa').send({}).expect(200)).body.token;
      assert.match(key, /^[A-Za-z0-9_-]{43}$/);
      const device = (await db.query('SELECT * FROM extension_devices')).rows[0];
      assert.equal(device.token_hash, hash(key)); assert.ok(!JSON.stringify(device).includes(key));
    });
    await t.test('a device key authorizes only renewal; cookies, forged keys and injected profile/IP values are rejected', async () => {
      await request(app).post('/api/extension/renew').set('Cookie', `az_session=${raw}`).send({}).expect(401);
      await renew('invalid').expect(401); await renew('x'.repeat(43)).expect(401);
      await request(app).get('/api/me').set('Authorization', `Bearer ${key}`).expect(401);
      await request(app).get('/api/admin/stats').set('Authorization', `Bearer ${key}`).expect(401);
      const before = riskCalls;
      for (const body of [{ ip: '1.2.3.4' }, { userId: '999999999999999999' }, { birthday: '1990-01-01' }, { country: 'US' }]) await renew(key, body).expect(400);
      assert.equal(riskCalls, before);
      await db.query('DELETE FROM rate_limits');
    });
    await t.test('expired website sessions and verification do not interrupt background renewal or invoke captcha', async () => {
      await db.query("UPDATE sessions SET expires_at=now()-interval '1 day'");
      await db.query("UPDATE users SET verified_at=now()-interval '90 days' WHERE id=$1", [userId]);
      const response = await renew().expect(200);
      assert.deepEqual(Object.keys(response.body).sort(), ['completedAt', 'ok']); assert.match(response.headers['cache-control'], /no-store/);
      const user = (await db.query('SELECT * FROM users WHERE id=$1', [userId])).rows[0];
      assert.ok(Date.now() - user.verified_at.getTime() < 10000); assert.equal(lastIp, '198.51.100.42'); assert.equal(captchaCalls, 1);
      for (const column of ['initial_verified_at', 'initial_age', 'initial_language', 'birthday_encrypted', 'language']) assert.deepEqual(user[column], initial[column]);
      assert.equal(user.country, 'JP'); assert.equal(user.vpn, false); assert.ok(user.risk_checked_at);
      assert.equal(user.ip, undefined); assert.equal(user.birthday, undefined);
      assert.ok((await db.query('SELECT last_used_at FROM extension_devices')).rows[0].last_used_at);
      assert.equal((await db.query('SELECT count(*)::int AS n FROM role_jobs')).rows[0].n, 1);
      await login();
    });
    await t.test('management never returns keys and enforces ownership and CSRF', async () => {
      const list = await signed('get', '/api/extension/devices').expect(200); assert.equal(list.body.devices.length, 1); assert.ok(!list.text.includes(key));
      const id = list.body.devices[0].id;
      await request(app).delete(`/api/extension/devices/${id}`).set('Cookie', `az_session=${raw}`).send({}).expect(403);
      const otherId = '223456789012345678'; await db.upsertUser({ id: otherId, username: 'other-user' });
      const otherRaw = await db.createSession(otherId), other = await db.getSession(otherRaw);
      await request(app).delete(`/api/extension/devices/${id}`).set('Cookie', `az_session=${otherRaw}`).set('Origin', c.APP_URL).set('X-CSRF-Token', other.csrf_token).send({}).expect(404);
    });
    await t.test('an invalidated session cannot issue a new key after its initial authorization check', async () => {
      const transaction = db.transaction.bind(db);
      let enter, release; const entered = new Promise(resolve => { enter = resolve; }), gate = new Promise(resolve => { release = resolve; });
      db.transaction = async work => { enter(); await gate; return transaction(work); };
      const pending = signed('post', '/api/extension/devices').send({}).then(value => value);
      try {
        await entered; await db.query('DELETE FROM sessions WHERE token_hash=$1', [hash(raw)]); release();
        assert.equal((await pending).status, 401);
        assert.equal((await db.query('SELECT count(*)::int AS n FROM extension_devices')).rows[0].n, 1);
      } finally { release(); db.transaction = transaction; await login(); }
    });
    await t.test('network failure and audit write failure cannot partially update the user', async () => {
      const before = (await db.query('SELECT verified_at FROM users WHERE id=$1', [userId])).rows[0].verified_at;
      riskHook = async () => { throw new Error('private upstream detail'); };
      const failure = await renew().expect(500); assert.ok(!failure.text.includes('private')); riskHook = null;
      const audit = db.audit; db.audit = async () => { throw new Error('private database detail'); };
      const result = await renew().expect(500); assert.ok(!result.text.includes('private')); db.audit = audit;
      assert.deepEqual((await db.query('SELECT verified_at FROM users WHERE id=$1', [userId])).rows[0].verified_at, before);
    });
    await t.test('renewal limits are shared per user across devices', async () => {
      await db.query('DELETE FROM rate_limits');
      for (let n = 0; n < 5; n++) await renew().expect(200);
      const response = await renew().expect(429); assert.ok(Number(response.headers['retry-after']) > 0); assert.ok(response.body.retryAfter > 0);
      await db.query('DELETE FROM rate_limits');
    });
    await t.test('revocation during the network lookup prevents a late update', async () => {
      const before = (await db.query('SELECT verified_at FROM users WHERE id=$1', [userId])).rows[0].verified_at;
      let enter, release; const entered = new Promise(resolve => { enter = resolve; }), gate = new Promise(resolve => { release = resolve; });
      riskHook = async () => { enter(); await gate; };
      const pending = renew().then(value => value); await entered;
      const id = (await signed('get', '/api/extension/devices').expect(200)).body.devices[0].id;
      await signed('delete', `/api/extension/devices/${id}`).send({}).expect(200); release();
      assert.equal((await pending).status, 401); riskHook = null;
      assert.deepEqual((await db.query('SELECT verified_at FROM users WHERE id=$1', [userId])).rows[0].verified_at, before);
      await renew().expect(401);
    });
    await t.test('manual fallback keys persist across audit cleanup and cascade on account deletion', async () => {
      key = (await signed('post', '/api/extension/devices').send({}).expect(200)).body.token;
      await db.query("UPDATE extension_devices SET created_at=now()-interval '365 days',last_used_at=now()-interval '365 days'");
      await db.cleanup(); assert.equal((await db.query('SELECT count(*)::int AS n FROM extension_devices')).rows[0].n, 1);
      await renew().expect(200);
      await db.query('DELETE FROM users WHERE id=$1', [userId]); assert.equal((await db.query('SELECT count(*)::int AS n FROM extension_devices')).rows[0].n, 0);
      await renew().expect(401);
    });
  } finally { await db.close(); await bootstrap.query(`DROP SCHEMA ${schema} CASCADE`); await bootstrap.end(); }
});
