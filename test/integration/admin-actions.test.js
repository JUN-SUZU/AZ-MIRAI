'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { Pool } = require('pg');
const request = require('supertest');
const speakeasy = require('speakeasy');
const Database = require('../../src/database');
const { Bot } = require('../../src/bot');
const { createApp } = require('../../src/app');
const { migrate } = require('../../scripts/migrate');
const { defaultSettings } = require('../../src/validation');
const { encrypt } = require('../../src/security');
const { config, userId, guildId, roleId } = require('../helpers');

test('Owner administrative deletion and Discord departure', { skip: !process.env.TEST_DATABASE_URL }, async t => {
  const schema = `admin_az_${crypto.randomBytes(8).toString('hex')}`;
  const bootstrap = new Pool({ connectionString: process.env.TEST_DATABASE_URL });
  await bootstrap.query(`CREATE SCHEMA ${schema}`);
  const c = config({ DATABASE_URL: process.env.TEST_DATABASE_URL, SUPER_ADMIN_USER_ID: userId }); c.database.options = `-c search_path=${schema}`;
  const db = new Database(c), target = '456789012345678901', offline = '567890123456789012';
  let departures = 0, discordFailure = false;
  const guild = { name: 'Test server', leave: async () => { departures++; if (discordFailure) throw new Error('simulated Discord timeout'); bot.client.guilds.cache.delete(guildId); } };
  const bot = Object.assign(Object.create(Bot.prototype), { config: c, db, isReady: () => true, activeSyncs: new Set(), guildMaintenance: new Set(), client: { guilds: { cache: new Map([[guildId, guild]]) } } });
  const app = createApp({ config: c, db, bot, providers: {} });
  let raw, csrf;
  const post = (url, body, cookie = raw, csrfToken = csrf) => request(app).post(`/api/admin/${url}`).set('Cookie', `az_session=${cookie}`).set('Origin', c.APP_URL).set('X-CSRF-Token', csrfToken).send(body);
  const prepare = async (action, targetId) => (await post('actions/prepare', { action, targetId }).expect(200)).body;
  const execute = (op, extra = {}) => post('actions/execute', { token: op.token, confirmationId: op.targetId, reason: '<img src=x onerror=alert(1)> test reason', ...extra });
  const count = async (table, field, id) => (await db.query(`SELECT count(*)::int AS n FROM ${table} WHERE ${field}=$1`, [id])).rows[0].n;
  try {
    await migrate(db);
    for (const id of [userId, target]) await db.upsertUser({ id, username: 'test-user' });
    raw = await db.createSession(userId); csrf = (await db.getSession(raw)).csrf_token;
    const outsider = await db.createSession(target), otherCsrf = (await db.getSession(outsider)).csrf_token;
    await db.saveSettings(guildId, { ...defaultSettings(), enabled: true, roleId }, target);
    await db.saveSettings(offline, defaultSettings(), target);
    await db.query('DELETE FROM role_jobs');
    await db.query("INSERT INTO blacklist(user_id,reason) VALUES($1,'test')", [target]);
    await t.test('owner authorization, CSRF, MFA-pending sessions and self-deletion are enforced', async () => {
      await request(app).post('/api/admin/actions/prepare').send({}).expect(401);
      await post('actions/prepare', { action: 'user.delete', targetId: userId }, outsider, otherCsrf).expect(403);
      await request(app).post('/api/admin/actions/prepare').set('Cookie', `az_session=${raw}`).send({}).expect(403);
      const pending = await db.createSession(userId, true), pendingCsrf = (await db.getSession(pending)).csrf_token;
      await post('actions/prepare', { action: 'user.delete', targetId: target }, pending, pendingCsrf).expect(403);
      await post('actions/prepare', { action: 'user.delete', targetId: userId }).expect(400);
      await post('actions/prepare', { action: 'audit.delete', targetId: target }).expect(400);
    });
    await t.test('confirmation is bound to session, target, expiry and unchanged data', async () => {
      const op = await prepare('blacklist.delete', target);
      assert.equal(op.requiresMfa, false); assert.ok(op.impact.includes('ロール'));
      await execute(op, { confirmationId: guildId }).expect(400);
      await execute(op, { reason: ' ' }).expect(400);
      const second = await db.createSession(userId), secondCsrf = (await db.getSession(second)).csrf_token;
      await post('actions/execute', { token: op.token, confirmationId: target, reason: 'test' }, second, secondCsrf).expect(409);
      await db.query("UPDATE admin_operations SET expires_at=now()-interval '1 second'");
      await execute(op).expect(409);
      const stale = await prepare('blacklist.delete', target);
      await db.query("UPDATE blacklist SET reason='changed' WHERE user_id=$1", [target]);
      await execute(stale).expect(409); assert.equal(await count('blacklist', 'user_id', target), 1);
    });
    await t.test('user deletion cascades sessions, clears settings references, queues roles, preserves blacklist and audits', async () => {
      await db.query('UPDATE users SET birthday_encrypted=$2,totp_secret=$2,initial_age=20,initial_verified_at=now(),legacy_auth_date=$3 WHERE id=$1', [target, encrypt('test-secret', c.DATA_ENCRYPTION_KEY), 'legacy-test']);
      const op = await prepare('user.delete', target);
      await execute(op).expect(200); await execute(op).expect(409);
      assert.equal(await count('users', 'id', target), 0); assert.equal(await count('sessions', 'user_id', target), 0);
      assert.equal(await count('guild_settings', 'updated_by', target), 0); assert.equal(await count('guild_settings', 'guild_id', guildId), 1);
      assert.equal(await count('blacklist', 'user_id', target), 1); assert.equal(await count('role_jobs', 'guild_id', guildId), 1);
      const audit = (await db.query("SELECT details FROM audit_events WHERE action='admin.user.delete'")).rows[0].details;
      assert.equal(audit.targetId, target); assert.ok(audit.reason.includes('<img'));
      await request(app).get('/api/me').set('Cookie', `az_session=${outsider}`).expect(401);
    });
    await t.test('blacklist deletion is atomic and queues synchronization', async () => {
      const op = await prepare('blacklist.delete', target); await execute(op).expect(200);
      assert.equal(await count('blacklist', 'user_id', target), 0);
      assert.equal(await count('role_jobs', 'guild_id', guildId), 1);
    });
    await t.test('audit failure rolls back deletion and queue changes', async () => {
      await db.upsertUser({ id: target, username: 'rollback-user' }); const session = await db.createSession(target);
      const op = await prepare('user.delete', target), originalAudit = db.audit;
      db.audit = async (...args) => { if (args[2] === 'admin.user.delete') throw new Error('simulated final audit failure'); return originalAudit.apply(db, args); };
      try { await execute(op).expect(500); } finally { db.audit = originalAudit; }
      assert.equal(await count('users', 'id', target), 1); assert.ok(await db.getSession(session));
      assert.equal((await db.query('SELECT status FROM admin_operations WHERE target_id=$1 ORDER BY id DESC LIMIT 1', [target])).rows[0].status, 'failed');
    });
    await t.test('a change between claim and mutation is rechecked before deletion', async () => {
      await db.query('DELETE FROM rate_limits');
      const op = await prepare('user.delete', target), transaction = db.transaction;
      db.transaction = async function(work) {
        const result = await transaction.call(this, work);
        if (result?.action === 'user.delete') await this.query("UPDATE users SET username='concurrent change' WHERE id=$1", [target]);
        return result;
      };
      try { await execute(op).expect(409); } finally { db.transaction = transaction; }
      assert.equal((await db.query('SELECT username FROM users WHERE id=$1', [target])).rows[0].username, 'concurrent change');
    });
    await t.test('enabled MFA requires a fresh one-use code for each operation', async () => {
      await db.query('DELETE FROM rate_limits');
      const secret = speakeasy.generateSecret().base32;
      await db.query('UPDATE users SET totp_secret=$2,totp_last_counter=-1 WHERE id=$1', [userId, encrypt(secret, c.DATA_ENCRYPTION_KEY)]);
      const op = await prepare('user.delete', target); assert.equal(op.requiresMfa, true);
      await execute(op).expect(403);
      const code = speakeasy.totp({ secret, encoding: 'base32' }); await execute(op, { code }).expect(200);
      await db.upsertUser({ id: target, username: 'second-user' });
      const second = await prepare('user.delete', target); await execute(second, { code }).expect(403);
      assert.equal(await count('users', 'id', target), 1);
      await db.query('UPDATE users SET totp_secret=NULL WHERE id=$1', [userId]);
    });
    await t.test('server deletion requires departure and no active synchronization', async () => {
      await post('actions/prepare', { action: 'server.delete', targetId: guildId }).expect(409);
      await db.enqueue(offline);
      await db.query("UPDATE role_jobs SET locked_until=now()+interval '1 minute' WHERE guild_id=$1", [offline]);
      await post('actions/prepare', { action: 'server.delete', targetId: offline }).expect(409);
      await db.query('UPDATE role_jobs SET locked_until=NULL WHERE guild_id=$1', [offline]);
      const op = await prepare('server.delete', offline); await execute(op).expect(200);
      assert.equal(await count('guild_settings', 'guild_id', offline), 0); assert.equal(await count('role_jobs', 'guild_id', offline), 0);
      assert.equal(await count('users', 'id', target), 1); assert.ok(await count('audit_events', 'guild_id', offline));
    });
    await t.test('departure failure preserves settings and records uncertain status without an automatic retry', async () => {
      const op = await prepare('server.leave', guildId); discordFailure = true;
      await execute(op).expect(503); await execute(op).expect(409);
      assert.equal(departures, 1); assert.equal((await db.getSettings(guildId)).enabled, true);
      assert.equal((await db.query("SELECT status FROM admin_operations WHERE action='server.leave' ORDER BY id DESC LIMIT 1")).rows[0].status, 'uncertain');
      discordFailure = false;
    });
    await t.test('departure is serialized with synchronization, retains settings, disables protection and clears jobs', async () => {
      const op = await prepare('server.leave', guildId);
      bot.activeSyncs.add(guildId); await execute(op).expect(409); bot.activeSyncs.delete(guildId);
      await bot.withGuildMaintenance(guildId, async () => { await assert.rejects(() => bot.syncGuild(guildId)); await assert.rejects(() => bot.withGuildMaintenance(guildId, async () => {}), { status: 409 }); });
      await execute(op).expect(200); await execute(op).expect(409);
      assert.equal(departures, 2); assert.equal(bot.guildIds().includes(guildId), false);
      const settings = await db.getSettings(guildId); assert.equal(settings.enabled, false); assert.equal(settings.roleId, roleId);
      assert.equal(await count('role_jobs', 'guild_id', guildId), 0); assert.equal(await count('users', 'id', target), 1);
      const deletion = await prepare('server.delete', guildId); await execute(deletion).expect(200);
      assert.equal(await count('guild_settings', 'guild_id', guildId), 0);
      const history = (await request(app).get('/api/admin/operations').set('Cookie', `az_session=${raw}`).expect(200)).body;
      assert.ok(history.rows.some(row => row.status === 'succeeded')); assert.ok(!JSON.stringify(history).includes('token_hash')); assert.ok(!JSON.stringify(history).includes('fingerprint'));
    });
    await t.test('operation history follows audit retention without discarding unfinished operations', async () => {
      await db.query("UPDATE admin_operations SET finished_at=now()-interval '100 days' WHERE status<>'pending'");
      await db.query("UPDATE admin_operations SET expires_at=now()-interval '1 second' WHERE status='pending'");
      await db.query("INSERT INTO admin_operations(token_hash,session_hash,actor_id,action,target_id,fingerprint,status,expires_at) VALUES($1,$2,$3,'server.leave',$4,$5,'running',now()-interval '100 days')", ['a'.repeat(64), 'b'.repeat(64), userId, guildId, 'c'.repeat(64)]);
      await db.cleanup();
      const remaining = (await db.query('SELECT status FROM admin_operations')).rows;
      assert.deepEqual(remaining, [{ status: 'running' }]);
      assert.equal(await count('users', 'id', target), 1);
    });
  } finally {
    await db.close(); await bootstrap.query(`DROP SCHEMA ${schema} CASCADE`); await bootstrap.end();
  }
});
