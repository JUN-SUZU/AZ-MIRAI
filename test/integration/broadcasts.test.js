'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { Pool } = require('pg');
const request = require('supertest');
const speakeasy = require('speakeasy');
const Database = require('../../src/database');
const { Bot } = require('../../src/bot');
const { BroadcastWorker } = require('../../src/broadcasts');
const { createApp } = require('../../src/app');
const { migrate } = require('../../scripts/migrate');
const { defaultSettings } = require('../../src/validation');
const { encrypt } = require('../../src/security');
const { config, userId, guildId, roleId } = require('../helpers');
test('Owner broadcasts persist confirmations, queues and per-server results', { skip: !process.env.TEST_DATABASE_URL }, async t => {
  const schema = `broadcast_az_${crypto.randomBytes(8).toString('hex')}`;
  const bootstrap = new Pool({ connectionString: process.env.TEST_DATABASE_URL }); await bootstrap.query(`CREATE SCHEMA ${schema}`);
  const c = config({ DATABASE_URL: process.env.TEST_DATABASE_URL, SUPER_ADMIN_USER_ID: userId }); c.database.options = `-c search_path=${schema}`;
  const db = new Database(c), second = '456789012345678901', offline = '567890123456789012';
  const calls = [], guild = id => ({ id, name: `Server ${id}`, channels: { fetch: async channelId => ({ id: channelId, guildId: id, type: 0, send: async payload => { calls.push({ guildId: id, route: 'channel', payload }); return { id: '111111111111111111' }; } }) }, fetchOwner: async () => ({ id: userId, send: async payload => { calls.push({ guildId: id, route: 'owner', payload }); return { id: '222222222222222222' }; } }) });
  const bot = Object.assign(Object.create(Bot.prototype), { config: c, db, isReady: () => true, activeSyncs: new Set(), activeBroadcasts: new Set(), guildMaintenance: new Set(), client: { guilds: { cache: new Map([[guildId, guild(guildId)], [second, guild(second)]]) } } });
  const worker = new BroadcastWorker({ db, bot });
  const app = createApp({ config: c, db, bot, providers: {} });
  let raw, csrf;
  const post = (path, body, cookie = raw, csrfToken = csrf) => request(app).post(`/api/admin/broadcasts/${path}`).set('Cookie', `az_session=${cookie}`).set('Origin', c.APP_URL).set('X-CSRF-Token', csrfToken).send(body);
  const get = path => request(app).get(`/api/admin/broadcasts${path}`).set('Cookie', `az_session=${raw}`);
  const prepare = async (extra = {}) => (await post('prepare', { scope: 'selected', guildIds: [guildId], content: '<img src=x onerror=alert(1)> @everyone notice', ...extra }).expect(200)).body;
  const send = (draft, extra = {}) => post('send', { token: draft.token, confirmationCount: draft.targets.length, ...extra });
  const resetRates = () => db.query('DELETE FROM rate_limits');
  try {
    await migrate(db); await db.upsertUser({ id: userId, username: 'test-owner' }); await db.upsertUser({ id: offline, username: 'outsider' });
    raw = await db.createSession(userId); csrf = (await db.getSession(raw)).csrf_token;
    await db.saveSettings(guildId, { ...defaultSettings(), notificationChannelId: roleId, notifyOwner: false }, userId);
    await db.saveSettings(offline, defaultSettings(), userId);
    await t.test('only the owner with completed MFA and valid CSRF may prepare or send', async () => {
      await request(app).post('/api/admin/broadcasts/prepare').send({}).expect(401);
      await request(app).post('/api/admin/broadcasts/prepare').set('Cookie', `az_session=${raw}`).send({}).expect(403);
      for (const session of [await db.createSession(offline), await db.createSession(userId, true)]) {
        await post('prepare', {}, session, (await db.getSession(session)).csrf_token).expect(403);
        await post('send', {}, session, (await db.getSession(session)).csrf_token).expect(403);
      }
      const targets = (await get('/targets').expect(200)).body.targets;
      assert.equal(targets.length, 2); assert.equal(targets.find(row => row.guildId === guildId).channelId, roleId);
      assert.equal(targets.find(row => row.guildId === second).channelId, null);
    });
    await t.test('invalid targets/content are rejected and preparation alone cannot send', async () => {
      await post('prepare', { scope: 'selected', guildIds: [], content: 'hi' }).expect(400);
      await post('prepare', { scope: 'all', guildIds: [guildId], content: 'hi' }).expect(400);
      await post('prepare', { scope: 'selected', guildIds: [guildId, guildId], content: 'hi' }).expect(400);
      await post('prepare', { scope: 'selected', guildIds: [offline], content: 'hi' }).expect(409);
      await post('prepare', { scope: 'all', content: ' ' }).expect(400);
      await post('prepare', { scope: 'all', content: 'a'.repeat(1801) }).expect(400);
      await prepare(); await worker.tick(); assert.equal(calls.length, 0);
    });
    await t.test('confirmation binds session, expiry, count and routing; queued data and audit are atomic', async () => {
      await resetRates(); const draft = await prepare();
      const another = await db.createSession(userId), anotherCsrf = (await db.getSession(another)).csrf_token;
      await post('send', { token: draft.token, confirmationCount: 1 }, another, anotherCsrf).expect(409);
      await send(draft, { confirmationCount: 2 }).expect(400);
      await db.query("UPDATE admin_broadcasts SET expires_at=now()-interval '1 second'"); await send(draft).expect(409);
      await resetRates(); const stale = await prepare();
      await db.saveSettings(guildId, { ...await db.getSettings(guildId), notifyOwner: true }, userId);
      await send(stale).expect(409);
      await db.saveSettings(guildId, { ...await db.getSettings(guildId), notifyOwner: false }, userId);
      const op = await prepare(), audit = db.audit;
      db.audit = async (...args) => { if (args[2] === 'admin.broadcast.queued') throw new Error('simulated audit failure'); return audit.apply(db, args); };
      try { await send(op).expect(500); } finally { db.audit = audit; }
      assert.equal((await db.query('SELECT count(*)::int AS n FROM admin_broadcast_recipients')).rows[0].n, 0); assert.equal(calls.length, 0);
    });
    let selectedId;
    await t.test('selected delivery is one-use, survives a new worker, and never expands its target set', async () => {
      await resetRates(); const draft = await prepare(); selectedId = (await send(draft).expect(202)).body.id;
      await send(draft).expect(409); assert.equal(calls.length, 0);
      const resumed = new BroadcastWorker({ db, bot }); await resumed.tick(); await resumed.tick();
      assert.equal(calls.length, 1); assert.equal(calls[0].guildId, guildId); assert.equal(calls[0].route, 'channel');
      const detail = (await get(`/${selectedId}`).expect(200)).body; assert.equal(detail.broadcast.status, 'complete'); assert.equal(detail.recipients.length, 1); assert.equal(detail.recipients[0].status, 'sent');
      assert.ok(!JSON.stringify(detail).includes('token_hash'));
    });
    await t.test('all-server confirmation refuses membership changes and includes unconfigured active servers', async () => {
      await resetRates(); const stale = await prepare({ scope: 'all', guildIds: [] });
      bot.client.guilds.cache.set(offline, guild(offline)); await send(stale).expect(409); bot.client.guilds.cache.delete(offline);
      const draft = await prepare({ scope: 'all', guildIds: [] }); assert.equal(draft.targets.length, 2);
      const id = (await send(draft).expect(202)).body.id;
      await worker.tick(); await worker.tick(); await worker.tick();
      assert.equal(calls.length, 3); assert.equal(calls[2].guildId, second); assert.equal(calls[2].route, 'owner');
      const detail = (await get(`/${id}`).expect(200)).body; assert.equal(detail.broadcast.status, 'complete'); assert.equal(detail.recipients.length, 2);
      const history = (await get('').expect(200)).body.rows; assert.equal(history[0].sent, 2); assert.equal(history[0].remaining, 0);
    });
    await t.test('MFA requires a fresh one-use code at send time', async () => {
      await resetRates(); const secret = speakeasy.generateSecret().base32;
      await db.query('UPDATE users SET totp_secret=$2,totp_last_counter=-1 WHERE id=$1', [userId, encrypt(secret, c.DATA_ENCRYPTION_KEY)]);
      const draft = await prepare(); assert.equal(draft.requiresMfa, true); await send(draft).expect(403);
      const code = speakeasy.totp({ secret, encoding: 'base32' }); await send(draft, { code }).expect(202);
      const secondDraft = await prepare(); await send(secondDraft, { code }).expect(403);
      await db.query('UPDATE users SET totp_secret=NULL WHERE id=$1', [userId]); await worker.tick();
    });
    await t.test('maintenance pauses delivery and active broadcasts prevent concurrent departure', async () => {
      await resetRates(); const draft = await prepare(); await send(draft).expect(202);
      const before = calls.length; bot.guildMaintenance.add(guildId); await worker.tick(); assert.equal(calls.length, before); bot.guildMaintenance.delete(guildId);
      bot.activeBroadcasts.add(guildId); await assert.rejects(() => bot.withGuildMaintenance(guildId, async () => {}), { status: 409 }); bot.activeBroadcasts.delete(guildId);
      await worker.tick(); assert.equal(calls.length, before + 1);
    });
    await t.test('a failure is recorded per server and does not stop the next server', async () => {
      await resetRates(); const draft = await prepare({ scope: 'all', guildIds: [] }), id = (await send(draft).expect(202)).body.id;
      const original = worker.deliver; worker.deliver = async row => row.guild_id === guildId ? { status: 'failed', route: 'owner', code: 'owner_dm_closed' } : original.call(worker, row);
      await worker.tick(); await worker.tick(); worker.deliver = original;
      const rows = (await get(`/${id}`).expect(200)).body.recipients; assert.equal(rows[0].status, 'failed'); assert.equal(rows[1].status, 'sent');
    });
    await t.test('concurrent claims cannot deliver the same recipient twice', async () => {
      await resetRates(); const draft = await prepare(); await send(draft).expect(202);
      const before = calls.length, competitor = new BroadcastWorker({ db, bot });
      await Promise.all([worker.tick(), competitor.tick()]); assert.equal(calls.length, before + 1);
    });
    await t.test('a result audit failure after posting cannot trigger an automatic repeat', async () => {
      await resetRates(); const draft = await prepare(), id = (await send(draft).expect(202)).body.id;
      const before = calls.length, audit = db.audit;
      db.audit = async (...args) => { if (args[2] === 'admin.broadcast.sent') throw new Error('simulated result persistence failure'); return audit.apply(db, args); };
      try { await assert.rejects(() => worker.tick()); } finally { db.audit = audit; }
      assert.equal(calls.length, before + 1); await worker.tick(); assert.equal(calls.length, before + 1);
      await worker.recover(true);
      const detail = (await get(`/${id}`).expect(200)).body; assert.equal(detail.recipients[0].status, 'uncertain');
    });
    await t.test('interrupted sends become uncertain and are never automatically repeated', async () => {
      await resetRates(); const draft = await prepare(), id = (await send(draft).expect(202)).body.id;
      await db.query("UPDATE admin_broadcast_recipients SET status='sending',started_at=now() WHERE broadcast_id=$1", [id]);
      const before = calls.length; await worker.recover(true); await worker.tick(); assert.equal(calls.length, before);
      const detail = (await get(`/${id}`).expect(200)).body; assert.equal(detail.broadcast.status, 'complete'); assert.equal(detail.recipients[0].status, 'uncertain');
    });
    await t.test('expired drafts and completed history follow retention without deleting queued recipients', async () => {
      await resetRates(); await prepare();
      await db.query("UPDATE admin_broadcasts SET expires_at=now()-interval '1 second' WHERE status='draft'");
      await db.query("UPDATE admin_broadcasts SET finished_at=now()-interval '100 days' WHERE status='complete'");
      const draft = await prepare(), id = (await send(draft).expect(202)).body.id;
      await db.cleanup();
      const remaining = (await get('').expect(200)).body.rows; assert.equal(remaining.length, 1); assert.equal(remaining[0].id, id); assert.equal(remaining[0].remaining, 1);
      await get(`/${selectedId}`).expect(404); await get('/9999999999999999999').expect(400);
    });
  } finally { await worker.stop(); await db.close(); await bootstrap.query(`DROP SCHEMA ${schema} CASCADE`); await bootstrap.end(); }
});
