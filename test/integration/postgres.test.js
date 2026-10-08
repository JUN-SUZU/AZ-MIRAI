'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { Pool } = require('pg');
const request = require('supertest');
const speakeasy = require('speakeasy');
const Database = require('../../src/database');
const { createApp } = require('../../src/app');
const { migrate } = require('../../scripts/migrate');
const { prepareLegacy, importLegacy } = require('../../scripts/import-legacy');
const { config, userId, guildId, roleId } = require('../helpers');
const { defaultSettings } = require('../../src/validation');
const { hash, encrypt, decrypt } = require('../../src/security');

test('PostgreSQL-backed authentication, authorization and persistence', { skip: !process.env.TEST_DATABASE_URL }, async t => {
  const schema = `test_az_${crypto.randomBytes(8).toString('hex')}`;
  const bootstrap = new Pool({ connectionString: process.env.TEST_DATABASE_URL });
  await bootstrap.query(`CREATE SCHEMA ${schema}`);
  const c = config({ DATABASE_URL: process.env.TEST_DATABASE_URL });
  c.database.options = `-c search_path=${schema}`;
  const db = new Database(c);
  let authorized = true, captcha = true;
  const bot = { isReady: () => true, guildIds: () => [guildId], listGuilds: async () => [{ id: guildId, name: 'テスト', memberCount: 20 }],
    authorize: async id => { if (!authorized || id !== guildId) { const e = new Error('権限なし'); e.status = 403; throw e; } return { id: guildId, name: '<script>alert(1)</script>', memberCount: 20 }; },
    resources: async () => ({ roles: [{ id: roleId, name: 'verified' }], channels: [], checks: [] }), validateSettings: async () => {} };
  const providers = { oauthUser: async () => ({ id: userId, username: 'tester' }), captcha: async () => captcha, ipRisk: async () => ({ country: null, vpn: null }) };
  const app = createApp({ config: c, db, bot, providers });
  let csrf, raw;
  const client = request.agent(app);
  const mutate = (agent, method, url, body) => agent[method](url).set('Origin', c.APP_URL).set('X-CSRF-Token', csrf).send(body);
  try {
    await migrate(db); await migrate(db);
    await t.test('migrations are idempotent and static serving protects source files', async () => {
      assert.equal((await db.query('SELECT count(*)::int AS n FROM schema_migrations')).rows[0].n, 9);
      for (const url of ['/src/config.js', '/.env', '/.git/config', '/assets/../../.env']) await request(app).get(url).expect(404);
      const home = await request(app).get('/').expect(200);
      assert.ok(home.headers['content-security-policy'].includes("frame-ancestors 'none'"));
      await request(app).get('/dashboard/').expect(200);
    });
    await t.test('unauthenticated and forged OAuth requests are rejected; state is single-use', async () => {
      await client.get('/api/me').expect(401);
      await client.get('/auth/discord/callback?code=x&state=forged').expect(403);
      const start = await client.get('/auth/discord').expect(302);
      const state = new URL(start.headers.location).searchParams.get('state');
      const logged = await client.get(`/auth/discord/callback?code=test&state=${state}`).expect(302);
      const cookie = logged.headers['set-cookie'].find(v => v.startsWith('az_session='));
      assert.match(cookie, /HttpOnly/); assert.match(cookie, /SameSite=Lax/);
      raw = cookie.split(';')[0].split('=')[1];
      const persisted = (await db.query('SELECT token_hash FROM sessions')).rows[0]; assert.equal(persisted.token_hash, hash(raw)); assert.notEqual(persisted.token_hash, raw);
      await client.get(`/auth/discord/callback?code=test&state=${state}`).set('Cookie', `az_oauth=${state}`).expect(403);
      csrf = (await client.get('/api/me').expect(200)).body.csrfToken;
    });
    await t.test('landing presents one session-aware entry without caching another user login state', async () => {
      const guest = await request(app).get('/').expect(200);
      assert.equal((guest.text.match(/href="\/auth\/discord"/g) || []).length, 1);
      assert.equal((guest.text.match(/href="\/dashboard\/"/g) || []).length, 0);
      const signedIn = await client.get('/').expect(200);
      assert.equal((signedIn.text.match(/href="\/dashboard\/"/g) || []).length, 1);
      assert.equal((signedIn.text.match(/href="\/auth\/discord"/g) || []).length, 0);
      assert.match(signedIn.headers['cache-control'], /no-store/); assert.match(signedIn.headers.vary, /Cookie/);
      const expired = await request(app).get('/').set('Cookie', 'az_session=expired').expect(200);
      assert.match(expired.text, /id="home-entry"[^>]*href="\/auth\/discord"/);
      await db.query('UPDATE sessions SET mfa_pending=true WHERE token_hash=$1', [hash(raw)]);
      const pending = await client.get('/').expect(200); assert.match(pending.text, /ログインを完了する/);
      await db.query('UPDATE sessions SET mfa_pending=false WHERE token_hash=$1', [hash(raw)]);
    });
    await t.test('CSRF, JSON parsing and server permissions are enforced', async () => {
      const settings = { ...defaultSettings(), enabled: true, roleId };
      await client.put(`/api/guilds/${guildId}/settings`).send(settings).expect(403);
      await client.put(`/api/guilds/${guildId}/settings`).set('Origin', 'https://attacker.test').set('X-CSRF-Token', csrf).send(settings).expect(403);
      const invalid = await client.put(`/api/guilds/${guildId}/settings`).set('Origin', c.APP_URL).set('X-CSRF-Token', csrf).set('Content-Type', 'application/json').send('{secret-invalid-json').expect(400);
      assert.ok(!invalid.text.includes('secret-invalid-json'));
      authorized = false;
      await client.get(`/api/guilds/${guildId}`).expect(403);
      await mutate(client, 'put', `/api/guilds/${guildId}/settings`, settings).expect(403);
      await client.get(`/api/guilds/${guildId}/audit`).expect(403);
      authorized = true;
    });
    await t.test('settings persist with audit and job; stale concurrent edits cannot overwrite', async () => {
      const settings = { ...defaultSettings(), enabled: true, roleId };
      const response = await mutate(client, 'put', `/api/guilds/${guildId}/settings`, settings).expect(200);
      assert.equal(response.body.settings.version, 1);
      assert.deepEqual((await db.query('SELECT managed_role_ids FROM guild_settings')).rows[0].managed_role_ids, [roleId]);
      const concurrent = await Promise.all([db.saveSettings(guildId, { ...settings, version: 1, minAge: 14 }, userId).then(() => 200).catch(e => e.status), db.saveSettings(guildId, { ...settings, version: 1, minAge: 15 }, userId).then(() => 200).catch(e => e.status)]);
      assert.deepEqual(concurrent.sort(), [200, 409]);
      assert.equal((await db.getSettings(guildId)).version, 2);
      assert.equal((await db.query("SELECT count(*)::int AS n FROM audit_events WHERE action='settings.updated'")).rows[0].n, 2);
      assert.equal((await db.query('SELECT count(*)::int AS n FROM role_jobs')).rows[0].n, 1);
      const current = await db.getSettings(guildId), audit = db.audit;
      db.audit = async () => { throw new Error('simulated audit write failure'); };
      await assert.rejects(() => db.saveSettings(guildId, { ...current, minAge: 18 }, userId)); db.audit = audit;
      assert.equal((await db.getSettings(guildId)).version, 2);
      await mutate(client, 'put', `/api/guilds/${guildId}/settings`, { ...current, injected: true }).expect(400);
    });
    await t.test('shared rate limits remain atomic across concurrent requests', async () => {
      const rows = await Promise.all(Array.from({ length: 10 }, () => db.consumeRateLimit('concurrent-test', 3, 60)));
      assert.equal(rows.filter(r => r.allowed).length, 3);
    });
    await t.test('captcha and minimum age cannot be bypassed; plaintext birthdays and IPs are not stored', async () => {
      const payload = { birthday: '2000-01-01', language: 'ja', captchaToken: 'test' };
      captcha = false; await mutate(client, 'post', '/api/verify', payload).expect(403);
      captcha = true; await mutate(client, 'post', '/api/verify', { ...payload, birthday: '2020-01-01' }).expect(403);
      const younger = new Date(); younger.setUTCFullYear(younger.getUTCFullYear() - 11);
      await mutate(client, 'post', '/api/verify', { ...payload, birthday: younger.toISOString().slice(0, 10) }).expect(200);
      assert.equal((await db.query('SELECT age FROM users WHERE id=$1', [userId])).rows[0].age, 11);
      await mutate(client, 'post', '/api/verify', payload).expect(200);
      const user = (await db.query('SELECT * FROM users WHERE id=$1', [userId])).rows[0];
      assert.ok(user.verified_at); assert.equal(user.language, 'ja'); assert.equal(user.vpn, null);
      assert.equal(user.birthday, undefined); assert.equal(user.ip, undefined);
      assert.equal(decrypt(user.birthday_encrypted, c.DATA_ENCRYPTION_KEY), payload.birthday);
      assert.ok(!user.birthday_encrypted.includes(payload.birthday));
    });
    await t.test('expired verification profiles persist and renew with only captcha without changing initial data', async () => {
      await db.query('DELETE FROM rate_limits');
      const before = (await db.query('SELECT * FROM users WHERE id=$1', [userId])).rows[0];
      await db.query("UPDATE users SET verified_at=now()-interval '100 days',age=10,country='JP',vpn=false,risk_checked_at=now()-interval '100 days' WHERE id=$1", [userId]);
      await db.query("INSERT INTO ip_risk_cache(cache_key,country,vpn,expires_at,updated_at) VALUES($1,'JP',false,now()-interval '7 hours',now()-interval '1 day'),($2,'JP',false,now()-interval '100 days',now()-interval '100 days')", ['recent-test-key', 'expired-test-key']);
      await db.cleanup();
      const retained = (await db.query('SELECT * FROM users WHERE id=$1', [userId])).rows[0];
      assert.ok(retained.verified_at); assert.equal(retained.birthday_encrypted, before.birthday_encrypted);
      assert.equal(retained.initial_verified_at.getTime(), before.initial_verified_at.getTime());
      assert.equal(retained.country, null); assert.equal(retained.vpn, null); assert.equal(retained.age, 10);
      assert.deepEqual((await db.query('SELECT cache_key FROM ip_risk_cache ORDER BY cache_key')).rows.map(r => r.cache_key), ['recent-test-key']);
      const me = await client.get('/api/me').expect(200); assert.equal(me.body.user.hasVerificationProfile, true); assert.ok(!JSON.stringify(me.body).includes(before.birthday_encrypted));
      await mutate(client, 'post', '/api/verify', { captchaToken: 'test' }).expect(200);
      const after = (await db.query('SELECT * FROM users WHERE id=$1', [userId])).rows[0];
      assert.ok(after.verified_at > retained.verified_at); assert.equal(after.initial_age, before.initial_age); assert.equal(after.initial_language, before.initial_language);
      assert.equal(after.initial_verified_at.getTime(), before.initial_verified_at.getTime());
      assert.equal(after.birthday_encrypted, before.birthday_encrypted); assert.ok(after.age >= 25); assert.equal(after.language, before.language);
    });
    await t.test('MFA enrollment encrypts secrets and invalidates previous sessions', async () => {
      const otherRaw = await db.createSession(userId);
      const extension = (await mutate(client, 'post', '/api/extension/devices', {}).expect(200)).body.token;
      const setup = await mutate(client, 'post', '/api/mfa/setup', {}).expect(200);
      const secret = setup.body.secret;
      const pending = (await db.getSession(raw)).pending_totp_secret; assert.ok(!pending.includes(secret));
      const code = speakeasy.totp({ secret, encoding: 'base32' });
      await mutate(client, 'post', '/api/mfa/enable', { code }).expect(200);
      assert.equal((await db.query('SELECT id FROM extension_devices WHERE token_hash=$1', [hash(extension)])).rowCount, 0);
      await request(app).post('/api/extension/renew').set('Authorization', `Bearer ${extension}`).send({}).expect(401);
      assert.equal(await db.getSession(otherRaw), null); assert.equal(await db.getSession(raw), null);
      const me = (await client.get('/api/me').expect(200)).body; csrf = me.csrfToken;
      assert.equal(me.user.mfaEnabled, true); assert.equal(me.user.totp_secret, undefined);
      const pendingClient = request.agent(app);
      const pendingRaw = await db.createSession(userId, true);
      const pendingMe = await pendingClient.get('/api/me').set('Cookie', `az_session=${pendingRaw}`).expect(200);
      await pendingClient.get('/api/guilds').set('Cookie', `az_session=${pendingRaw}`).expect(403);
      await pendingClient.post('/api/mfa/login').set('Cookie', `az_session=${pendingRaw}`).set('Origin', c.APP_URL).set('X-CSRF-Token', pendingMe.body.csrfToken).send({ code }).expect(403);
      // Simulate the next valid time step without waiting or relaxing production verification.
      await db.query('UPDATE users SET totp_last_counter=-1 WHERE id=$1', [userId]);
      const success = await pendingClient.post('/api/mfa/login').set('Cookie', `az_session=${pendingRaw}`).set('Origin', c.APP_URL).set('X-CSRF-Token', pendingMe.body.csrfToken).send({ code }).expect(200);
      assert.ok(success.headers['set-cookie'][0].startsWith('az_session=')); assert.equal(await db.getSession(pendingRaw), null);
      await pendingClient.get('/api/guilds').expect(200);
    });
    await t.test('audit pagination and database rollback preserve record boundaries', async () => {
      for (let n = 0; n < 28; n++) await db.audit(guildId, userId, 'roles.queued');
      const first = await client.get(`/api/guilds/${guildId}/audit?action=roles.queued`).expect(200);
      assert.equal(first.body.events.length, 25); assert.ok(first.body.next);
      const next = await client.get(`/api/guilds/${guildId}/audit?action=roles.queued&before=${first.body.next}`).expect(200);
      assert.equal(next.body.events.length, 3); assert.ok(!next.body.events.some(e => first.body.events.some(f => f.id === e.id)));
      await client.get(`/api/guilds/${guildId}/audit?before=9999999999999999999`).expect(400);
      const importedId = '456789012345678901';
      const prepared = prepareLegacy({ account: { [importedId]: { username: 'imported' }, [userId]: { username: 'duplicate' } }, server: {}, blacklist: {} }, c.DATA_ENCRYPTION_KEY);
      await assert.rejects(() => importLegacy(db, prepared));
      assert.equal((await db.query('SELECT * FROM users WHERE id=$1', [importedId])).rowCount, 0);
      prepared.users = prepared.users.filter(u => u.id !== userId); await importLegacy(db, prepared);
      assert.equal((await db.query('SELECT verified_at FROM users WHERE id=$1', [importedId])).rows[0].verified_at, null);
    });
    await t.test('imported roles stay unmanaged and unresolved legacy exemptions require explicit review', async () => {
      const legacyGuildId = '678901234567890123';
      const prepared = prepareLegacy({ account: {}, server: { [legacyGuildId]: { role: roleId, excluded: ['unresolved-member'] } }, blacklist: {} }, c.DATA_ENCRYPTION_KEY);
      await importLegacy(db, prepared);
      const row = (await db.query('SELECT * FROM guild_settings WHERE guild_id=$1', [legacyGuildId])).rows[0];
      assert.deepEqual(row.managed_role_ids, []);
      assert.deepEqual(row.legacy_excluded_usernames, ['unresolved-member']);
      assert.equal(row.settings.enabled, false);
      const initial = await db.getSettings(legacyGuildId);
      await assert.rejects(() => db.saveSettings(legacyGuildId, { ...initial, enabled: true }, userId), { status: 409 });
      assert.equal((await db.getSettings(legacyGuildId)).version, 1);
      await db.saveSettings(legacyGuildId, { ...initial, enabled: true }, userId, { reviewLegacy: true });
      const reviewed = (await db.query('SELECT * FROM guild_settings WHERE guild_id=$1', [legacyGuildId])).rows[0];
      assert.deepEqual(reviewed.legacy_excluded_usernames, []);
      assert.deepEqual(reviewed.managed_role_ids, [roleId]);
    });
    await t.test('expired sessions, pending states and rate buckets are removed', async () => {
      const expired = await db.createSession(userId);
      await db.query("UPDATE sessions SET expires_at=now()-interval '1 minute' WHERE token_hash=$1", [hash(expired)]);
      assert.equal(await db.getSession(expired), null);
      await db.cleanup(); assert.equal((await db.query('SELECT token_hash FROM sessions WHERE token_hash=$1', [hash(expired)])).rowCount, 0);
    });
  } finally { await db.close(); await bootstrap.query(`DROP SCHEMA ${schema} CASCADE`); await bootstrap.end(); }
});
