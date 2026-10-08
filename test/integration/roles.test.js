'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { Pool } = require('pg');
const { Collection, PermissionsBitField } = require('discord.js');
const Database = require('../../src/database');
const { Bot } = require('../../src/bot');
const { migrate } = require('../../scripts/migrate');
const { defaultSettings } = require('../../src/validation');
const { config, userId, guildId, roleId } = require('../helpers');
test('PostgreSQL role synchronization and concurrent worker leases', { skip: !process.env.TEST_DATABASE_URL }, async t => {
  const schema = `roles_az_${crypto.randomBytes(8).toString('hex')}`;
  const bootstrap = new Pool({ connectionString: process.env.TEST_DATABASE_URL }); await bootstrap.query(`CREATE SCHEMA ${schema}`);
  const c = config({ DATABASE_URL: process.env.TEST_DATABASE_URL }); c.database.options = `-c search_path=${schema}`;
  const db = new Database(c);
  const expiredId = '456789012345678901', unknownId = '567890123456789012', oldRole = '678901234567890123';
  const roles = new Collection([roleId, oldRole].map(id => [id, { id, editable: true, managed: false, permissions: new PermissionsBitField() }]));
  const member = (id, existing) => {
    const cache = new Collection(existing.map(role => [role, roles.get(role)]));
    return { id, user: { bot: false }, roles: { cache, add: async role => cache.set(role, roles.get(role)), remove: async role => cache.delete(role) } };
  };
  const members = new Collection([[userId, member(userId, [oldRole])], [expiredId, member(expiredId, [roleId])], [unknownId, member(unknownId, [roleId])]]);
  const guild = { id: guildId, roles: { cache: roles, fetch: async () => roles }, members: { cache: members, fetch: async () => members, fetchMe: async () => {}, me: { permissions: { has: () => true } } } };
  const bot = Object.assign(Object.create(Bot.prototype), { db, config: c, client: { guilds: { cache: new Collection([[guildId, guild]]) } }, syncingGuilds: new Set(), activeSyncs: new Set(), guildMaintenance: new Set(), isReady: () => true, busy: false, stopping: false });
  try {
    await migrate(db);
    await t.test('paused imports do not fetch members or change existing Discord roles', async () => {
      await db.query('INSERT INTO guild_settings(guild_id,settings) VALUES($1,$2)', [guildId, { ...defaultSettings(), roleId }]);
      const original = guild.members.fetch;
      guild.members.fetch = async () => { throw new Error('Member fetch must not happen during a paused import'); };
      await bot.syncGuild(guildId);
      assert.ok(members.get(expiredId).roles.cache.has(roleId));
      guild.members.fetch = original;
      await db.query('DELETE FROM guild_settings WHERE guild_id=$1', [guildId]);
    });
    for (const id of [userId, expiredId]) await db.upsertUser({ id, username: 'test-member' });
    await db.query('UPDATE users SET verified_at=now(),age=20 WHERE id=$1', [userId]);
    await db.query("UPDATE users SET verified_at=now()-interval '31 days',age=20 WHERE id=$1", [expiredId]);
    await db.saveSettings(guildId, { ...defaultSettings(), enabled: true, roleId: oldRole }, userId);
    await db.saveSettings(guildId, { ...defaultSettings(), enabled: true, roleId, version: 1 }, userId);
    await t.test('expired users lose access, eligible users receive the role and old roles are removed', async () => {
      await bot.syncGuild(guildId);
      assert.ok(members.get(userId).roles.cache.has(roleId)); assert.equal(members.get(userId).roles.cache.has(oldRole), false);
      assert.equal(members.get(expiredId).roles.cache.has(roleId), false); assert.equal(members.get(unknownId).roles.cache.has(roleId), false);
      const audit = (await db.query("SELECT details FROM audit_events WHERE action='roles.synced'")).rows[0];
      assert.deepEqual(audit.details, { granted: 1, removed: 3 });
    });
    await t.test('unsafe permissions added to an existing verification role cause revocation and never grants', async () => {
      try {
        for (const permission of ['Administrator', 'ManageMessages', 'ManageThreads', 'ManageNicknames', 'MuteMembers', 'PinMessages']) {
          roles.get(roleId).permissions = new PermissionsBitField(PermissionsBitField.Flags[permission]);
          members.get(userId).roles.cache.set(roleId, roles.get(roleId));
          await assert.rejects(() => bot.syncGuild(guildId));
          assert.equal(members.get(userId).roles.cache.has(roleId), false, permission);
          await assert.rejects(() => bot.syncGuild(guildId));
          assert.equal(members.get(userId).roles.cache.has(roleId), false, permission);
        }
      } finally { roles.get(roleId).permissions = new PermissionsBitField(); }
    });
    await t.test('an uneditable old role does not block the same member or later revocations and is audited as partial failure', async () => {
      roles.get(oldRole).editable = false;
      members.get(userId).roles.cache.set(oldRole, roles.get(oldRole));
      for (const id of [expiredId, unknownId]) members.get(id).roles.cache.set(roleId, roles.get(roleId));
      const completed = (await db.query("SELECT count(*)::int AS count FROM audit_events WHERE action='roles.synced'")).rows[0].count;
      try {
        await db.enqueue(guildId); await bot.tick();
        assert.ok(members.get(userId).roles.cache.has(oldRole));
        assert.ok(members.get(userId).roles.cache.has(roleId));
        for (const id of [expiredId, unknownId]) assert.equal(members.get(id).roles.cache.has(roleId), false);
        const job = (await db.query('SELECT * FROM role_jobs WHERE guild_id=$1', [guildId])).rows[0];
        assert.equal(job.attempts, 1); assert.equal(job.lock_token, null); assert.match(job.last_error, /一部未完了/);
        const audit = (await db.query("SELECT details FROM audit_events WHERE action='roles.failed' ORDER BY id DESC LIMIT 1")).rows[0];
        assert.deepEqual(audit.details, { granted: 1, removed: 2, failed: 1, invalidRole: false,
          failures: [{ userId, roleId: oldRole, operation: 'remove' }] });
        assert.equal((await db.query("SELECT count(*)::int AS count FROM audit_events WHERE action='roles.synced'")).rows[0].count, completed);
        assert.equal(bot.syncingGuilds.has(guildId), false); assert.equal(bot.activeSyncs.has(guildId), false);
      } finally { roles.get(oldRole).editable = true; }
      await db.enqueue(guildId); await bot.tick();
      assert.equal(members.get(userId).roles.cache.has(oldRole), false);
      assert.equal((await db.query('SELECT * FROM role_jobs WHERE guild_id=$1', [guildId])).rowCount, 0);
    });
    for (const operation of ['add', 'remove']) await t.test(`a rejected Discord ${operation} does not prevent later role revocations`, async () => {
      const first = members.get(userId), original = first.roles[operation];
      first.roles.cache.delete(roleId);
      first.roles.cache.set(oldRole, roles.get(oldRole));
      for (const id of [expiredId, unknownId]) members.get(id).roles.cache.set(roleId, roles.get(roleId));
      first.roles[operation] = async () => { throw new Error('private upstream error'); };
      try {
        await db.enqueue(guildId); await bot.tick();
        for (const id of [expiredId, unknownId]) assert.equal(members.get(id).roles.cache.has(roleId), false);
        // Failure on an old role must not prevent adding the safe current role on the same member.
        assert.equal(first.roles.cache.has(roleId), operation === 'remove');
        assert.equal(first.roles.cache.has(oldRole), operation === 'remove');
        const audit = (await db.query("SELECT details FROM audit_events WHERE action='roles.failed' ORDER BY id DESC LIMIT 1")).rows[0];
        assert.equal(audit.details.failed, 1);
        assert.deepEqual(audit.details.failures, [{ userId, roleId: operation === 'add' ? roleId : oldRole, operation }]);
        const job = (await db.query('SELECT * FROM role_jobs WHERE guild_id=$1', [guildId])).rows[0];
        assert.equal(job.attempts, 1); assert.ok(!JSON.stringify(audit).includes('private upstream error'));
        assert.ok(!job.last_error.includes('private upstream error'));
      } finally { first.roles[operation] = original; }
      await db.enqueue(guildId); await bot.tick();
      assert.equal((await db.query('SELECT * FROM role_jobs WHERE guild_id=$1', [guildId])).rowCount, 0);
    });
    await t.test('a claimed job cannot be duplicated and changes made during synchronization are retained', async () => {
      await db.enqueue(guildId);
      let release, started;
      const gate = new Promise(r => { release = r; }), began = new Promise(r => { started = r; });
      const first = Object.assign(Object.create(Bot.prototype), bot, { busy: false, syncGuild: async () => { started(); await gate; } });
      let duplicate = false;
      const second = Object.assign(Object.create(Bot.prototype), bot, { busy: false, syncGuild: async () => { duplicate = true; } });
      const work = first.tick(); await began;
      await second.tick(); assert.equal(duplicate, false);
      await db.enqueue(guildId); release(); await work;
      assert.equal((await db.query('SELECT * FROM role_jobs')).rowCount, 1);
      await second.tick(); assert.equal(duplicate, true); assert.equal((await db.query('SELECT * FROM role_jobs')).rowCount, 0);
    });
    await t.test('failed jobs are retried with a visible error and bounded attempts', async () => {
      await db.enqueue(guildId);
      const failing = Object.assign(Object.create(Bot.prototype), bot, { busy: false, syncGuild: async () => { throw new Error('Discord unreachable'); } });
      await failing.tick();
      const job = (await db.query('SELECT * FROM role_jobs')).rows[0]; assert.equal(job.attempts, 1); assert.ok(job.last_error); assert.equal(job.lock_token, null);
      await db.query('UPDATE role_jobs SET attempts=5,available_at=now()'); await failing.tick(); assert.equal((await db.query('SELECT attempts FROM role_jobs')).rows[0].attempts, 5);
      await db.enqueue(guildId); assert.equal((await db.query('SELECT attempts FROM role_jobs')).rows[0].attempts, 0);
    });
  } finally { await db.close(); await bootstrap.query(`DROP SCHEMA ${schema} CASCADE`); await bootstrap.end(); }
});
