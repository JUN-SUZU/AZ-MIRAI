'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { Pool } = require('pg');
const request = require('supertest');
const Database = require('../../src/database');
const { createApp } = require('../../src/app');
const { migrate } = require('../../scripts/migrate');
const { config, userId, guildId } = require('../helpers');
const { defaultSettings } = require('../../src/validation');
const { backfillProfiles } = require('../../scripts/backfill-profiles');
const { decrypt } = require('../../src/security');

test('global administration is restricted to the configured Discord ID', { skip: !process.env.TEST_DATABASE_URL }, async t => {
  const schema = `admin_az_${crypto.randomBytes(8).toString('hex')}`, ownerId = '987654321098765432';
  const bootstrap = new Pool({ connectionString: process.env.TEST_DATABASE_URL }); await bootstrap.query(`CREATE SCHEMA ${schema}`);
  const c = config({ DATABASE_URL: process.env.TEST_DATABASE_URL, SUPER_ADMIN_USER_ID: ownerId }); c.database.options = `-c search_path=${schema}`;
  const unconfigured = '456789012345678901';
  const db = new Database(c), bot = { isReady: () => true, guildIds: () => [guildId, unconfigured] };
  try {
    await migrate(db); await db.upsertUser({ id: ownerId, username: 'fictional-owner' }); await db.upsertUser({ id: userId, username: 'regular-admin' });
    await db.query('UPDATE users SET totp_secret=$2 WHERE id=$1', [userId, 'must-never-be-exposed']);
    await db.saveSettings(guildId, defaultSettings(), ownerId);
    const owner = await db.createSession(ownerId), regular = await db.createSession(userId), pending = await db.createSession(ownerId, true);
    const app = createApp({ config: c, db, bot, providers: {} });
    await t.test('anonymous, other users, forged headers and pending MFA cannot enter', async () => {
      await request(app).get('/api/admin/overview').expect(401);
      for (const raw of [regular, pending]) {
        await request(app).get('/api/admin/overview').set('Cookie', `az_session=${raw}`).set('X-Discord-User-ID', ownerId).expect(403);
        await request(app).get('/admin/').set('Cookie', `az_session=${raw}`).expect(403);
      }
      await request(app).get('/admin/').expect(302);
      assert.equal((await request(app).get('/api/me').set('Cookie', `az_session=${regular}`)).body.isOwner, false);
    });
    await t.test('owner can view every section, paginate and search without seeing secrets', async () => {
      await request(app).get('/admin/').set('Cookie', `az_session=${owner}`).expect(200);
      assert.equal((await request(app).get('/api/me').set('Cookie', `az_session=${owner}`)).body.isOwner, true);
      const stats = await request(app).get('/api/admin/overview').set('Cookie', `az_session=${owner}`).expect(200); assert.equal(stats.body.stats.users, 2);
      const servers = await request(app).get('/api/admin/servers').set('Cookie', `az_session=${owner}`).expect(200);
      assert.equal(servers.body.rows.find(row => row.guild_id === unconfigured).version, 0);
      for (let i = 0; i < 28; i++) await db.audit(guildId, ownerId, 'roles.queued');
      for (const kind of ['servers', 'users', 'blacklist', 'audit']) {
        const response = await request(app).get(`/api/admin/${kind}`).set('Cookie', `az_session=${owner}`).expect(200);
        assert.ok(Array.isArray(response.body.rows)); assert.ok(!response.text.includes('must-never-be-exposed')); assert.ok(!response.text.includes(c.DATA_ENCRYPTION_KEY));
      }
      const audit = await request(app).get('/api/admin/audit').set('Cookie', `az_session=${owner}`).expect(200); assert.equal(audit.body.next, 2);
      const page2 = await request(app).get('/api/admin/audit?page=2').set('Cookie', `az_session=${owner}`).expect(200); assert.ok(page2.body.rows.length > 0); assert.equal(page2.body.next, null);
      const searched = await request(app).get('/api/admin/users?q=regular-admin').set('Cookie', `az_session=${owner}`).expect(200); assert.equal(searched.body.rows.length, 1);
      const literal = await request(app).get('/api/admin/users?q=%25').set('Cookie', `az_session=${owner}`).expect(200); assert.equal(literal.body.rows.length, 0);
      await request(app).get('/api/admin/users?page=-1').set('Cookie', `az_session=${owner}`).expect(400);
    });
    await t.test('legacy profiles are encrypted, preserve original dates and require fresh captcha', async () => {
      const source = { [userId]: { birthday: '2000-01-01', lang: 'ja', authDate: 'original display date' }, [ownerId]: { birthday: 'not-a-date', lang: 'ja' } };
      assert.equal((await backfillProfiles(db, source, c.DATA_ENCRYPTION_KEY)).validProfiles, 1);
      assert.equal((await backfillProfiles(db, source, c.DATA_ENCRYPTION_KEY, true)).imported, 1);
      let user = (await db.query('SELECT * FROM users WHERE id=$1', [userId])).rows[0];
      assert.equal(user.verified_at, null); assert.equal(user.initial_verified_at, null); assert.equal(user.legacy_auth_date, 'original display date');
      assert.equal(decrypt(user.birthday_encrypted, c.DATA_ENCRYPTION_KEY), '2000-01-01');
      assert.equal((await backfillProfiles(db, source, c.DATA_ENCRYPTION_KEY, true)).imported, 0);
      const session = await db.getSession(regular); let accepted = false;
      const renewal = createApp({ config: c, db, bot, providers: { captcha: async () => accepted, ipRisk: async () => ({ country: null, vpn: null }) } });
      const me = await request(renewal).get('/api/me').set('Cookie', `az_session=${regular}`).expect(200); assert.equal(me.body.user.hasVerificationProfile, true);
      const submit = () => request(renewal).post('/api/verify').set('Cookie', `az_session=${regular}`).set('Origin', c.APP_URL).set('X-CSRF-Token', session.csrf_token).send({ captchaToken: 'test' });
      await submit().expect(403); accepted = true; await submit().expect(200);
      user = (await db.query('SELECT * FROM users WHERE id=$1', [userId])).rows[0]; assert.ok(user.verified_at); assert.ok(user.initial_verified_at);
      assert.equal(user.legacy_auth_date, 'original display date');
    });
    await t.test('expired owner sessions and an unconfigured owner fail closed', async () => {
      const disabled = createApp({ config: { ...c, SUPER_ADMIN_USER_ID: '' }, db, bot, providers: {} });
      await request(disabled).get('/api/admin/overview').set('Cookie', `az_session=${owner}`).expect(403);
      await db.query("UPDATE sessions SET expires_at=now()-interval '1 second' WHERE user_id=$1", [ownerId]);
      await request(app).get('/api/admin/overview').set('Cookie', `az_session=${owner}`).expect(401);
    });
  } finally { await db.close(); await bootstrap.query(`DROP SCHEMA ${schema} CASCADE`); await bootstrap.end(); }
});
