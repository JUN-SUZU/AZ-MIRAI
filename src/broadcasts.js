'use strict';
const { hash } = require('./security');
const { ChannelType } = require('discord.js');
const definiteRejection = error => [400, 401, 403, 404, 405].includes(error?.status);
class BroadcastWorker {
  constructor({ db, bot }) { this.db = db; this.bot = bot; this.busy = false; this.stopping = false; }
  async start() {
    await this.recover(true);
    this.timer = setInterval(() => this.tick().catch(() => console.error('Broadcast worker failed')), 1000);
  }
  async stop() { this.stopping = true; clearInterval(this.timer); await this.task; }
  async finishBroadcasts(client) {
    await client.query(`UPDATE admin_broadcasts b SET status='complete',finished_at=now() WHERE status='queued'
      AND NOT EXISTS(SELECT 1 FROM admin_broadcast_recipients r WHERE r.broadcast_id=b.id AND r.status IN ('pending','sending'))`);
  }
  async recover(startup = false) {
    await this.db.transaction(async client => {
      const rows = (await client.query(`UPDATE admin_broadcast_recipients SET status='uncertain',result_code='interrupted',finished_at=now()
        WHERE status='sending' AND ($1::boolean OR started_at<now()-interval '5 minutes') RETURNING broadcast_id,guild_id`, [startup])).rows;
      for (const row of rows) await this.db.audit(row.guild_id, null, 'admin.broadcast.uncertain', { broadcastId: String(row.broadcast_id), result: 'interrupted' }, client);
      await this.finishBroadcasts(client);
    });
  }
  async tick() {
    if (this.busy || this.stopping || !this.bot.isReady()) return;
    this.busy = true;
    this.task = this.runOne().finally(() => { this.busy = false; });
    return this.task;
  }
  async runOne() {
    await this.recover();
    const excluded = [...(this.bot.guildMaintenance || [])];
    const row = (await this.db.query(`UPDATE admin_broadcast_recipients r SET status='sending',started_at=now()
      WHERE (r.broadcast_id,r.guild_id)=(SELECT q.broadcast_id,q.guild_id FROM admin_broadcast_recipients q
        JOIN admin_broadcasts b ON b.id=q.broadcast_id WHERE q.status='pending' AND b.status='queued' AND NOT(q.guild_id=ANY($1::text[]))
        ORDER BY q.broadcast_id,q.guild_id FOR UPDATE OF q SKIP LOCKED LIMIT 1)
      RETURNING r.*,(SELECT content FROM admin_broadcasts b WHERE b.id=r.broadcast_id) AS content,
        (SELECT actor_id FROM admin_broadcasts b WHERE b.id=r.broadcast_id) AS actor_id`, [excluded])).rows[0];
    if (!row) return;
    // Maintenance may have started while the claim was awaiting PostgreSQL.
    if (this.bot.guildMaintenance?.has(row.guild_id)) {
      await this.db.query("UPDATE admin_broadcast_recipients SET status='pending',started_at=NULL WHERE broadcast_id=$1 AND guild_id=$2", [row.broadcast_id, row.guild_id]);
      return;
    }
    this.bot.activeBroadcasts.add(row.guild_id);
    try {
      const result = await this.deliver(row);
      await this.db.transaction(async client => {
        await client.query(`UPDATE admin_broadcast_recipients SET status=$3,route=$4,destination_id=$5,message_id=$6,result_code=$7,finished_at=now()
          WHERE broadcast_id=$1 AND guild_id=$2 AND status='sending'`, [row.broadcast_id, row.guild_id, result.status, result.route || null, result.destinationId || null, result.messageId || null, result.code]);
        await this.db.audit(row.guild_id, row.actor_id, `admin.broadcast.${result.status}`, { broadcastId: String(row.broadcast_id), route: result.route || null, result: result.code, messageId: result.messageId || null }, client);
        await this.finishBroadcasts(client);
      });
    } finally { this.bot.activeBroadcasts.delete(row.guild_id); }
  }
  async deliver(row) {
    const guild = this.bot.client.guilds.cache.get(row.guild_id);
    if (!guild) return { status: 'skipped', code: 'not_member' };
    if (guild.available === false) return { status: 'skipped', code: 'guild_unavailable' };
    const fullName = guild.name || row.guild_name || row.guild_id;
    const shortName = Array.from(fullName).slice(0, 60).join('');
    const name = shortName + (shortName.length < fullName.length ? '…' : '');
    const options = route => ({ content: route === 'owner' ? `【AZ-MIRAI 全体連絡】\n対象サーバー: ${name}（${row.guild_id}）\n\n${row.content}` : `【AZ-MIRAI 全体連絡】\n\n${row.content}`, allowedMentions: { parse: [], users: [], roles: [], repliedUser: false }, nonce: hash(`broadcast:${row.broadcast_id}:${row.guild_id}:${route}`).slice(0, 24), enforceNonce: true });
    if (row.channel_id) {
      let channel;
      try { channel = await guild.channels.fetch(row.channel_id, { force: true }); } catch { /* No message has been posted; owner fallback is safe. */ }
      if (channel && channel.guildId === row.guild_id && [ChannelType.GuildText, ChannelType.GuildAnnouncement].includes(channel.type) && typeof channel.send === 'function') {
        try {
          const message = await channel.send(options('channel'));
          return { status: 'sent', route: 'channel', destinationId: channel.id, messageId: message.id, code: 'channel_sent' };
        } catch (error) {
          if (!definiteRejection(error)) return { status: 'uncertain', route: 'channel', destinationId: channel.id, code: 'channel_uncertain' };
        }
      }
    }
    let owner;
    try { owner = await guild.fetchOwner({ force: true }); }
    catch { return { status: 'failed', route: 'owner', code: 'owner_unavailable' }; }
    try {
      const message = await owner.send(options('owner'));
      return { status: 'sent', route: 'owner', destinationId: owner.id, messageId: message.id, code: row.channel_id ? 'owner_fallback' : 'owner_setting' };
    } catch (error) {
      return { status: definiteRejection(error) ? 'failed' : 'uncertain', route: 'owner', destinationId: owner.id, code: error.code === 50007 ? 'owner_dm_closed' : definiteRejection(error) ? 'owner_rejected' : 'owner_uncertain' };
    }
  }
}
module.exports = { BroadcastWorker };
