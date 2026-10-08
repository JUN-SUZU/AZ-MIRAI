'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { Pool } = require('pg');
const { Collection, PermissionsBitField: P } = require('discord.js');
const request = require('supertest');
const Database = require('../../src/database');
const { migrate } = require('../../scripts/migrate');
const { GuildAccessIndex } = require('../../src/guild-access-index');
const { Bot } = require('../../src/bot');
const { createApp } = require('../../src/app');
const { config, userId, guildId, roleId } = require('../helpers');
const { defaultSettings } = require('../../src/validation');

test('persistent per-user guild access index', { skip: !process.env.TEST_DATABASE_URL }, async t => {
  const schema = 'guild_index_' + crypto.randomBytes(8).toString('hex');
  const pool = new Pool({ connectionString: process.env.TEST_DATABASE_URL });
  await pool.query(`CREATE SCHEMA ${schema}`);
  const c = config({ DATABASE_URL: process.env.TEST_DATABASE_URL }); c.database.options = `-c search_path=${schema}`;
  const db = new Database(c), otherId = '456789012345678901', secondId = '567890123456789012';
  let admins = new Set([otherId]), fail = false, batches = [], invalidated = false;
  const guild = { id: guildId, name: '索引テスト', memberCount: 200, ownerId: userId, available: true,
    fetch: async () => {}, roles: { fetch: async () => {} },
    members: { fetch: async options => {
      if (fail) throw new Error('provider unavailable');
      assert.ok(Array.isArray(options.user)); assert.ok(options.user.length <= 100); assert.equal(options.withPresences, false); batches.push(options.user);
      if (invalidated) { invalidated = false; await index.changed(guild); }
      return new Collection(options.user.filter(id => admins.has(id)).map(id => [id, { id, permissions: { has: flag => flag === P.Flags.Administrator && admins.has(id) } }]));
    } } };
  const bot = { isReady: () => true, client: { guilds: { cache: new Collection([[guildId, guild]]) } }, guildIds: () => [guildId], listGuilds: Bot.prototype.listGuilds, listGuildSnapshot: Bot.prototype.listGuildSnapshot,
    authorize: async () => { const e = new Error('live permission revoked'); e.status = 403; throw e; } };
  const index = new GuildAccessIndex({ db, bot }); bot.guildIndex = index;
  const flush = async () => { await db.query('UPDATE guild_directory SET available_at=now()'); await index.run(); };
  try {
    await migrate(db); await db.upsertUser({ id: userId, username: 'owner' }); await db.upsertUser({ id: otherId, username: 'admin' });
    await t.test('background build stores owner and administrator and initial setup remains owner-only', async () => {
      await index.initialize(); assert.equal((await index.status()).refreshing, true);
      assert.deepEqual(await index.list(userId), []); await index.run();
      assert.equal((await index.list(userId))[0].configured, false); assert.deepEqual(await index.list(otherId), []);
      assert.equal((await db.query('SELECT count(*)::int AS n FROM user_guild_access')).rows[0].n, 2);
      await db.saveSettings(guildId, { ...defaultSettings(), roleId, enabled: true }, userId);
      assert.equal((await index.list(otherId))[0].enabled, true); assert.equal((await index.status()).refreshing, false);
      assert.deepEqual(batches.flat(), [otherId]);
    });
    await t.test('persistent list returns without Discord calls and protected reads still require live authorization', async () => {
      const persisted = new GuildAccessIndex({ db, bot }); const count = batches.length;
      assert.equal((await persisted.list(otherId)).length, 1); assert.equal(batches.length, count);
      const app = createApp({ config: c, db, bot, providers: {} });
      const session = await db.createSession(otherId);
      const list = await request(app).get('/api/guilds').set('Cookie', `az_session=${session}`).expect(200);
      assert.equal(list.body.guilds.length, 1); assert.equal(list.body.index.refreshing, false);
      await request(app).get(`/api/guilds/${guildId}`).set('Cookie', `az_session=${session}`).expect(403);
    });
    await t.test('list and refresh status keep one snapshot when publication completes during the read', async () => {
      await index.changed(guild);
      const query = db.query.bind(db); let snapshotReads = 0;
      db.query = async (sql, values) => {
        const result = await query(sql, values);
        if (sql.startsWith('WITH visible')) { snapshotReads++; await index.run(); }
        return result;
      };
      let snapshot;
      try { snapshot = await index.snapshot(otherId); } finally { db.query = query; }
      assert.equal(snapshotReads, 1);
      assert.deepEqual(snapshot.guilds, []); assert.equal(snapshot.index.refreshing, true);
      const updated = await index.snapshot(otherId);
      assert.equal(updated.guilds.length, 1); assert.equal(updated.index.refreshing, false);
    });
    await t.test('guild list endpoint uses the combined snapshot instead of independent reads', async () => {
      const list = bot.listGuilds, status = index.status;
      bot.listGuilds = async () => { throw new Error('split list read'); };
      index.status = async () => { throw new Error('split status read'); };
      try {
        const app = createApp({ config: c, db, bot, providers: {} });
        const session = await db.createSession(otherId);
        const response = await request(app).get('/api/guilds').set('Cookie', `az_session=${session}`).expect(200);
        assert.equal(response.body.guilds[0].id, guildId);
        assert.deepEqual(response.body.index, { refreshing: false, delayed: false });
      } finally { bot.listGuilds = list; index.status = status; }
    });
    await t.test('member changes invalidate old lists; rebuild removes revoked administrator and reflects ownership transfer', async () => {
      admins.clear(); await index.changed(guild); assert.deepEqual(await index.list(otherId), []);
      await flush(); assert.deepEqual(await index.list(otherId), []);
      guild.ownerId = otherId; await index.changed(guild); await flush();
      assert.equal((await index.list(otherId)).length, 1); assert.deepEqual(await index.list(userId), []);
      guild.ownerId = userId; admins.add(otherId); await index.changed(guild); await flush();
    });
    await t.test('updates during fetch cannot publish obsolete permissions and periodic refresh leaves pending generation intact', async () => {
      await index.changed(guild); invalidated = true; await flush();
      assert.equal((await index.status()).refreshing, true); assert.deepEqual(await index.list(userId), []);
      const generation = (await db.query('SELECT generation FROM guild_directory')).rows[0].generation;
      await index.reconcile(false);
      assert.equal((await db.query('SELECT generation FROM guild_directory')).rows[0].generation, generation);
      await flush(); assert.equal((await index.status()).refreshing, false);
    });
    await t.test('failed fetches retry without publishing a partial index or losing profiles', async () => {
      await index.changed(guild); fail = true; await flush(); fail = false;
      assert.deepEqual(await index.status(), { refreshing: true, delayed: true }); assert.deepEqual(await index.list(userId), []);
      const row = (await db.query('SELECT attempts,locked_until,available_at>now() AS deferred FROM guild_directory')).rows[0];
      assert.equal(row.attempts, 1); assert.equal(row.locked_until, null); assert.equal(row.deferred, true);
      assert.equal((await db.query('SELECT count(*)::int AS n FROM users')).rows[0].n, 2);
      await flush(); assert.equal((await index.status()).delayed, false);
    });
    await t.test('new users trigger preindexing; targeted fetch batches are limited and deleted profiles cascade', async () => {
      const values = Array.from({ length: 102 }, (_, n) => String(600000000000000000n + BigInt(n)));
      await db.query("INSERT INTO users(id,username) SELECT id,'registered' FROM unnest($1::text[]) id", [values]); admins.add(values[101]);
      assert.equal((await index.status()).refreshing, true); batches = []; await flush();
      assert.deepEqual(batches.map(b => b.length), [100, 3]); assert.equal((await index.list(values[101])).length, 1);
      await db.query('DELETE FROM users WHERE id=ANY($1::text[])', [values]);
      assert.deepEqual(await index.list(values[101]), []);
      await index.memberRemoved({ id: otherId, guild }); assert.deepEqual(await index.list(otherId), []); await flush();
    });
    await t.test('unavailable and departed servers disappear; reconciliation cleans orphaned directory entries', async () => {
      await index.unavailable(guildId); assert.deepEqual(await index.list(userId), []);
      await index.changed(guild); await flush(); assert.equal((await index.list(userId)).length, 1);
      bot.client.guilds.cache.delete(guildId); assert.deepEqual(await index.list(userId), []);
      await index.removed(guildId); assert.equal((await db.query('SELECT count(*)::int AS n FROM user_guild_access')).rows[0].n, 0);
      await db.query('INSERT INTO guild_directory(guild_id,name) VALUES($1,$2)', [secondId, 'orphan']); await index.reconcile();
      assert.equal((await db.query('SELECT count(*)::int AS n FROM guild_directory')).rows[0].n, 0);
    });
  } finally { await index.stop(); await db.close(); await pool.query(`DROP SCHEMA ${schema} CASCADE`); await pool.end(); }
});
