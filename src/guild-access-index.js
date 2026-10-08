'use strict';
const { PermissionsBitField: P } = require('discord.js');
const { token } = require('./security');
const { setTimeout: delay } = require('node:timers/promises');

// This persistent index is only for navigation; never use it to authorize an operation.
class GuildAccessIndex {
  constructor({ db, bot }) {
    this.db = db; this.bot = bot; this.stopping = false; this.initialized = false;
    this.abort = new AbortController(); this.reconciliations = new Set();
  }
  async initialize() {
    if (this.initialized) return;
    if (this.initializing) return this.initializing;
    this.initializing = this.reconcile().then(() => { this.initialized = true; });
    try { await this.initializing; } finally { this.initializing = null; }
  }
  async sourceTransaction(work) {
    return this.db.transaction(async c => { await c.query('SELECT pg_advisory_xact_lock(81432018)'); return work(c); });
  }
  async reconcile(refreshPending = true) {
    if (this.stopping) return;
    const work = this.sourceTransaction(async c => {
      // Take the Gateway snapshot after serializing with join/departure events.
      const guilds = [...this.bot.client.guilds.cache.values()].map(g => ({ id: g.id, name: g.name || g.id, count: g.memberCount || 0, available: g.available !== false }));
      await c.query('DELETE FROM guild_directory WHERE NOT(guild_id=ANY($1::text[]))', [guilds.map(g => g.id)]);
      await c.query(`INSERT INTO guild_directory(guild_id,name,member_count,available)
        SELECT id,name,count,available FROM jsonb_to_recordset($1::jsonb) AS g(id text,name text,count integer,available boolean)
        ON CONFLICT(guild_id) DO UPDATE SET name=excluded.name,member_count=excluded.member_count,available=excluded.available,
          generation=CASE WHEN $2 OR guild_directory.available<>excluded.available
            OR (guild_directory.generation=guild_directory.indexed_generation AND guild_directory.checked_at<now()-interval '10 minutes')
            THEN guild_directory.generation+1 ELSE guild_directory.generation END,
          available_at=CASE WHEN $2 OR guild_directory.available<>excluded.available THEN now() ELSE guild_directory.available_at END,
          attempts=CASE WHEN $2 THEN 0 ELSE guild_directory.attempts END`, [JSON.stringify(guilds), refreshPending]);
    });
    this.reconciliations.add(work);
    try { await work; } finally { this.reconciliations.delete(work); }
  }
  async changed(guild) {
    if (this.stopping) return;
    await this.sourceTransaction(async c => {
      if (!this.bot.client.guilds.cache.has(guild.id)) return;
      await c.query(`INSERT INTO guild_directory(guild_id,name,member_count,available) VALUES($1,$2,$3,$4)
      ON CONFLICT(guild_id) DO UPDATE SET name=excluded.name,member_count=excluded.member_count,available=excluded.available,
        generation=guild_directory.generation+1,available_at=now(),attempts=0`, [guild.id, guild.name || guild.id, guild.memberCount || 0, guild.available !== false]);
    });
  }
  async metadata(guild) {
    await this.db.query('UPDATE guild_directory SET name=$2,member_count=$3 WHERE guild_id=$1', [guild.id, guild.name || guild.id, guild.memberCount || 0]);
  }
  async removed(guildId) { await this.sourceTransaction(c => c.query('DELETE FROM guild_directory WHERE guild_id=$1', [guildId])); }
  async unavailable(guildId) { await this.sourceTransaction(c => c.query('UPDATE guild_directory SET available=false,generation=generation+1 WHERE guild_id=$1', [guildId])); }
  async memberRemoved(member) {
    const result = await this.db.query(`WITH removed AS (DELETE FROM user_guild_access WHERE guild_id=$1 AND user_id=$2 RETURNING user_id)
      SELECT EXISTS(SELECT 1 FROM users WHERE id=$2) AS registered`, [member.guild.id, member.id]);
    // Also invalidate a first build that has not published any row for this user yet.
    if (result.rows[0].registered) await this.changed(member.guild);
  }
  start() {
    this.timer = setInterval(() => this.run().catch(() => console.error('Guild access index update failed')), 2000);
    this.refreshTimer = setInterval(() => this.reconcile(false).catch(() => console.error('Guild access index reconciliation failed')), 10 * 60000);
    this.run().catch(() => console.error('Guild access index startup failed'));
  }
  async run() {
    if (this.stopping || !this.bot.isReady() || this.work) return;
    const work = this.tick(); this.work = work;
    try { await work; } finally { if (this.work === work) this.work = null; }
  }
  async tick() {
    await this.initialize();
    if (this.stopping || !this.bot.isReady()) return;
    const lease = token();
    const job = (await this.db.query(`UPDATE guild_directory SET locked_until=now()+interval '1 minute',lock_token=$1
      WHERE guild_id=(SELECT guild_id FROM guild_directory WHERE available AND generation<>indexed_generation
        AND available_at<=now() AND (locked_until IS NULL OR locked_until<now())
        ORDER BY available_at,guild_id FOR UPDATE SKIP LOCKED LIMIT 1) RETURNING *`, [lease])).rows[0];
    if (!job) return;
    const heartbeat = setInterval(() => this.db.query("UPDATE guild_directory SET locked_until=now()+interval '1 minute' WHERE guild_id=$1 AND lock_token=$2", [job.guild_id, lease]).catch(() => {}), 20000);
    try {
      const guild = this.bot.client.guilds.cache.get(job.guild_id);
      if (!guild || guild.available === false) { await this.unavailable(job.guild_id); return; }
      const rows = (await this.db.query('SELECT id FROM users ORDER BY id')).rows;
      const resources = await Promise.allSettled([guild.fetch(), guild.roles.fetch()]);
      const failure = resources.find(r => r.status === 'rejected'); if (failure) throw failure.reason;
      const managers = [];
      if (rows.some(u => u.id === guild.ownerId)) managers.push({ id: guild.ownerId, owner: true, admin: true });
      const users = rows.filter(u => u.id !== guild.ownerId).map(u => u.id);
      for (let offset = 0; offset < users.length; offset += 100) {
        if (this.stopping) return;
        // Targeted Gateway requests avoid one REST call for every user/server pair.
        const members = await guild.members.fetch({ user: users.slice(offset, offset + 100), withPresences: false, time: 15000 });
        for (const member of members.values()) if (member.permissions.has(P.Flags.Administrator)) managers.push({ id: member.id, owner: false, admin: true });
        // Leave room under Gateway limits for joins, role workers and other traffic.
        await delay(750, undefined, { signal: this.abort.signal });
      }
      if (this.stopping || !this.bot.isReady() || !this.bot.client.guilds.cache.has(guild.id) || guild.available === false) return;
      await this.publish(job, lease, guild, managers);
    } catch {
      await this.db.query(`UPDATE guild_directory SET attempts=CASE WHEN generation=$3 THEN attempts+1 ELSE 0 END,
        available_at=CASE WHEN generation=$3 THEN now()+least(300,30*power(2,least(attempts,4)))*interval '1 second' ELSE now() END
        WHERE guild_id=$1 AND lock_token=$2`, [job.guild_id, lease, job.generation]);
      if (!this.stopping) console.error('Guild access index refresh deferred');
    } finally {
      clearInterval(heartbeat);
      await this.db.query('UPDATE guild_directory SET locked_until=NULL,lock_token=NULL WHERE guild_id=$1 AND lock_token=$2', [job.guild_id, lease]);
    }
  }
  async publish(job, lease, guild, managers) {
    return this.db.transaction(async c => {
      const current = (await c.query('SELECT generation,lock_token,available FROM guild_directory WHERE guild_id=$1 FOR UPDATE', [job.guild_id])).rows[0];
      if (!current || !current.available || current.lock_token !== lease || current.generation !== job.generation) return false;
      await c.query('DELETE FROM user_guild_access WHERE guild_id=$1', [job.guild_id]);
      await c.query(`INSERT INTO user_guild_access(user_id,guild_id,is_owner,is_administrator)
        SELECT u.id,$1,m.owner,m.admin FROM jsonb_to_recordset($2::jsonb) AS m(id text,owner boolean,admin boolean)
        JOIN users u ON u.id=m.id`, [job.guild_id, JSON.stringify(managers)]);
      await c.query(`UPDATE guild_directory SET indexed_generation=generation,checked_at=now(),attempts=0,name=$2,member_count=$3
        WHERE guild_id=$1`, [job.guild_id, guild.name, guild.memberCount || 0]);
      return true;
    });
  }
  async snapshot(userId) {
    const initialized = this.initialized;
    // One SQL statement gives the rows and their refresh state the same MVCC snapshot.
    // Separate reads can return an empty old list with a newly completed refresh flag.
    const row = (await this.db.query(`WITH visible AS (
      SELECT d.guild_id AS id,d.name,d.member_count AS "memberCount",
        coalesce((s.settings->>'enabled')::boolean,false) AS enabled,(s.version IS NOT NULL) AS configured
      FROM user_guild_access a JOIN guild_directory d ON d.guild_id=a.guild_id
      LEFT JOIN guild_settings s ON s.guild_id=d.guild_id
      WHERE a.user_id=$1 AND d.available AND d.indexed_generation=d.generation
        AND (a.is_owner OR (s.version IS NOT NULL AND a.is_administrator))
    ) SELECT coalesce((SELECT jsonb_agg(to_jsonb(v)) FROM visible v),'[]'::jsonb) AS guilds,
      EXISTS(SELECT 1 FROM guild_directory WHERE available AND generation<>indexed_generation) AS refreshing,
      EXISTS(SELECT 1 FROM guild_directory WHERE available AND generation<>indexed_generation AND attempts>0) AS delayed`, [userId])).rows[0];
    const guilds = row.guilds.filter(g => this.bot.client.guilds.cache.get(g.id)?.available !== false && this.bot.client.guilds.cache.has(g.id)).sort((a, b) => a.name.localeCompare(b.name, 'ja'));
    return { guilds, index: { refreshing: !initialized || row.refreshing, delayed: row.delayed } };
  }
  async list(userId) { return (await this.snapshot(userId)).guilds; }
  async status() {
    const row = (await this.db.query(`SELECT
      EXISTS(SELECT 1 FROM guild_directory WHERE available AND generation<>indexed_generation) AS refreshing,
      EXISTS(SELECT 1 FROM guild_directory WHERE available AND generation<>indexed_generation AND attempts>0) AS delayed`)).rows[0];
    return { refreshing: !this.initialized || row.refreshing, delayed: row.delayed };
  }
  async stop() {
    this.stopping = true; clearInterval(this.timer); clearInterval(this.refreshTimer); this.abort.abort();
    await Promise.allSettled([this.work, this.initializing, ...this.reconciliations]);
  }
}
module.exports = { GuildAccessIndex };
