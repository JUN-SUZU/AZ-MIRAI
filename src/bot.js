'use strict';
const { Client, Events, GatewayIntentBits, PermissionsBitField: P, ChannelType } = require('discord.js');
const { HttpError, token } = require('./security');
const { eligibility } = require('./validation');
const { BroadcastWorker } = require('./broadcasts');
const { GuildAccessIndex } = require('./guild-access-index');

const unsafe = [
  P.Flags.Administrator, P.Flags.ManageGuild, P.Flags.ManageRoles, P.Flags.ManageChannels,
  P.Flags.ManageWebhooks, P.Flags.ManageMessages, P.Flags.ManageThreads, P.Flags.ManageNicknames,
  P.Flags.ManageEvents, P.Flags.ManageGuildExpressions, P.Flags.BanMembers, P.Flags.KickMembers,
  P.Flags.ModerateMembers, P.Flags.MuteMembers, P.Flags.DeafenMembers, P.Flags.MoveMembers,
  P.Flags.MentionEveryone, P.Flags.PinMessages, P.Flags.BypassSlowmode,
  P.Flags.ViewAuditLog, P.Flags.ViewGuildInsights, P.Flags.ViewCreatorMonetizationAnalytics
];
function safeRole(role) { return role && !role.managed && role.editable && !unsafe.some(p => role.permissions.has(p)); }
function isSpam(content) { return /onlyfan|leaks|nsfw|nudes/i.test(content) && content.includes('@everyone') && /https:\/\/discord\.gg\//i.test(content); }
class RoleSyncError extends Error {
  constructor(details) { super('Role synchronization incomplete'); this.details = details; }
}
class Bot {
  constructor({ db, config }) {
    this.db = db; this.config = config; this.stopping = false; this.busy = false; this.eventTasks = new Set();
    const intents = [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMembers];
    if (config.ENABLE_MESSAGE_CONTENT === 'true') intents.push(GatewayIntentBits.GuildMessages, GatewayIntentBits.MessageContent);
    this.client = new Client({ intents, allowedMentions: { parse: [] } });
    const handler = fn => (...args) => {
      if (this.stopping) return;
      const task = fn(...args).catch(() => console.error('Discord event failed'));
      this.eventTasks.add(task); task.finally(() => this.eventTasks.delete(task));
    };
    this.client.once(Events.ClientReady, handler(async () => {
      console.log('AZ-MIRAI Discord bot ready');
      await this.guildIndex.initialize();
      await this.queueConfigured();
    }));
    this.client.on(Events.GuildMemberAdd, handler(async member => {
      if (member.user.bot) return;
      if (member.permissions.has(P.Flags.Administrator) || member.guild.ownerId === member.id) await this.guildIndex.changed(member.guild);
      await this.db.enqueue(member.guild.id);
      // A join notification is part of the requested verification bot.
      const settings = await this.db.getSettings(member.guild.id);
      if (settings.enabled) await member.send(`AZ-MIRAI の認証を完了してください: ${config.APP_URL}/dashboard/`).catch(() => {});
    }));
    this.client.on(Events.GuildMemberUpdate, handler(async (oldMember, member) => {
      if (oldMember.permissions.has(P.Flags.Administrator) !== member.permissions.has(P.Flags.Administrator)) await this.guildIndex.changed(member.guild);
      if (oldMember.roles.cache.size !== member.roles.cache.size || oldMember.roles.cache.some(r => !member.roles.cache.has(r.id))) {
        // Role changes are also reconciled hourly. Avoid recursive bot role-update jobs.
        if (!this.syncingGuilds?.has(member.guild.id)) await this.db.enqueue(member.guild.id);
      }
    }));
    this.client.on(Events.GuildRoleUpdate, handler(async (oldRole, role) => {
      if (oldRole.permissions.has(P.Flags.Administrator) !== role.permissions.has(P.Flags.Administrator)) await this.guildIndex.changed(role.guild);
      await this.db.enqueue(role.guild.id);
    }));
    this.client.on(Events.GuildRoleDelete, handler(async role => { if (role.permissions.has(P.Flags.Administrator)) await this.guildIndex.changed(role.guild); }));
    this.client.on(Events.GuildRoleCreate, handler(async role => { if (role.permissions.has(P.Flags.Administrator)) await this.guildIndex.changed(role.guild); }));
    this.client.on(Events.GuildMemberRemove, handler(member => this.guildIndex.memberRemoved(member)));
    this.client.on(Events.GuildCreate, handler(guild => this.guildIndex.changed(guild)));
    this.client.on(Events.GuildDelete, handler(guild => this.guildIndex.removed(guild.id)));
    this.client.on(Events.GuildUnavailable, handler(guild => this.guildIndex.unavailable(guild.id)));
    this.client.on(Events.GuildAvailable, handler(guild => this.guildIndex.changed(guild)));
    this.client.on(Events.GuildUpdate, handler(async (oldGuild, guild) => {
      if (oldGuild.ownerId !== guild.ownerId) await this.guildIndex.changed(guild);
      else await this.guildIndex.metadata(guild);
    }));
    this.client.on(Events.ShardResume, handler(() => this.guildIndex.reconcile()));
    this.client.on(Events.MessageCreate, handler(message => this.moderate(message)));
    this.client.on(Events.Error, () => console.error('Discord client error'));
    this.syncingGuilds = new Set();
    this.activeSyncs = new Set();
    this.guildMaintenance = new Set();
    this.activeBroadcasts = new Set();
    this.guildIndex = new GuildAccessIndex({ db, bot: this });
    this.broadcasts = new BroadcastWorker({ db, bot: this });
  }
  isReady() { return this.client.isReady(); }
  guildIds() { return [...this.client.guilds.cache.keys()]; }
  async start() {
    await this.client.login(this.config.DISCORD_BOT_TOKEN);
    this.guildIndex.start();
    await this.broadcasts.start();
    this.worker = setInterval(() => this.tick().catch(() => console.error('Role worker failed')), 3000);
    this.maintenance = setInterval(() => { this.maintenancePromise = this.queueConfigured().then(() => this.db.cleanup()).catch(() => console.error('Maintenance failed')); }, 3600000);
  }
  async queueConfigured() {
    const configured = (await this.db.query('SELECT guild_id FROM guild_settings')).rows;
    for (const row of configured) if (this.client.guilds.cache.has(row.guild_id)) await this.db.enqueue(row.guild_id);
  }
  async authorize(id, userId, initial = false) {
    if (!this.isReady()) throw new HttpError(503, 'BOT が接続中です。少し待ってから再試行してください。');
    const guild = this.client.guilds.cache.get(id);
    if (!guild) throw new HttpError(404, 'サーバーが見つかりません。');
    // Initial setup only needs live ownership; the owner is necessarily a member.
    if (initial) {
      await guild.fetch();
      if (guild.ownerId !== userId) throw new HttpError(403, '初期設定はサーバー所有者のみ行えます。');
      return guild;
    }
    // Reject non-members before fetching roles/ownership for an unrelated guild.
    let member;
    try { member = await guild.members.fetch({ user: userId, force: true }); }
    catch (e) { if (e.code === 10007) throw new HttpError(403, 'このサーバーを管理する権限がありません。'); throw new HttpError(503, 'Discord の権限を確認できません。'); }
    const reads = await Promise.allSettled([guild.roles.fetch(), guild.fetch()]);
    const failed = reads.find(r => r.status === 'rejected');
    if (failed) throw failed.reason;
    if (guild.ownerId !== userId && !member.permissions.has(P.Flags.Administrator)) throw new HttpError(403, 'このサーバーを管理する権限がありません。');
    return guild;
  }
  async listGuilds(userId) {
    if (!this.isReady()) throw new HttpError(503, 'BOT が接続中です。少し待ってから再試行してください。');
    return this.guildIndex.list(userId);
  }
  async listGuildSnapshot(userId) {
    if (!this.isReady()) throw new HttpError(503, 'BOT が接続中です。少し待ってから再試行してください。');
    return this.guildIndex.snapshot(userId);
  }
  async resources(guild) {
    await Promise.all([guild.roles.fetch(), guild.channels.fetch(), guild.members.fetchMe({ force: true })]);
    const me = guild.members.me;
    return {
      roles: guild.roles.cache.filter(r => r.id !== guild.id && safeRole(r)).map(r => ({ id: r.id, name: r.name })),
      channels: guild.channels.cache.filter(c => c.type === ChannelType.GuildText && c.permissionsFor(me)?.has([P.Flags.ViewChannel, P.Flags.SendMessages])).map(c => ({ id: c.id, name: c.name })),
      checks: [
        { label: 'ロールの管理', ok: me.permissions.has(P.Flags.ManageRoles) },
        { label: 'メッセージの管理', ok: me.permissions.has(P.Flags.ManageMessages) },
        { label: 'メンバーのタイムアウト', ok: me.permissions.has(P.Flags.ModerateMembers) }
      ]
    };
  }
  async validateSettings(guild, settings) {
    await this.resources(guild);
    if (settings.roleId && (settings.roleId === guild.id || !safeRole(guild.roles.cache.get(settings.roleId)))) throw new HttpError(400, 'BOT が管理できる、管理権限を持たない認証ロールを選択してください。');
    const me = guild.members.me;
    if (settings.enabled && !me.permissions.has(P.Flags.ManageRoles)) throw new HttpError(400, 'BOT に「ロールの管理」権限が必要です。');
    if (settings.antiSpam && !me.permissions.has([P.Flags.ManageMessages, P.Flags.ModerateMembers])) throw new HttpError(400, 'スパム対策には「メッセージの管理」と「メンバーのタイムアウト」権限が必要です。');
    if (!settings.notifyOwner) {
      const channel = guild.channels.cache.get(settings.notificationChannelId);
      if (!channel || channel.type !== ChannelType.GuildText || !channel.permissionsFor(me)?.has([P.Flags.ViewChannel, P.Flags.SendMessages])) throw new HttpError(400, 'BOT が送信できる通知チャンネルを選択してください。');
    }
  }
  async tick() {
    if (this.busy || this.stopping || !this.isReady()) return;
    this.busy = true;
    try {
      const lease = token();
      const job = (await this.db.query(`UPDATE role_jobs SET locked_until=now()+interval '5 minutes',lock_token=$1
        WHERE guild_id=(SELECT guild_id FROM role_jobs WHERE available_at<=now() AND attempts<5 AND (locked_until IS NULL OR locked_until<now()) ORDER BY available_at FOR UPDATE SKIP LOCKED LIMIT 1)
        RETURNING *`, [lease])).rows[0];
      if (!job) return;
      const heartbeat = setInterval(() => this.db.query("UPDATE role_jobs SET locked_until=now()+interval '5 minutes' WHERE guild_id=$1 AND lock_token=$2", [job.guild_id, lease]).catch(() => {}), 60000);
      try {
        await this.syncGuild(job.guild_id);
        await this.db.query('DELETE FROM role_jobs WHERE guild_id=$1 AND generation=$2 AND lock_token=$3', [job.guild_id, job.generation, lease]);
        await this.db.query('UPDATE role_jobs SET locked_until=NULL,lock_token=NULL WHERE guild_id=$1 AND generation<>$2 AND lock_token=$3', [job.guild_id, job.generation, lease]);
      } catch (error) {
        const details = error instanceof RoleSyncError ? error.details : {};
        const message = error instanceof RoleSyncError
          ? `ロール同期は一部未完了です（付与 ${details.granted} / 解除 ${details.removed} / 失敗 ${details.failed}）。${details.invalidRole ? '認証ロールの設定と権限を確認してください。' : '権限を確認して再同期してください。'}`
          : 'Discord のロール更新に失敗しました。権限を確認して再同期してください。';
        await this.db.query(`UPDATE role_jobs SET locked_until=NULL,lock_token=NULL,attempts=CASE WHEN generation=$2 THEN attempts+1 ELSE 0 END,
          available_at=now()+interval '1 minute',last_error=$4 WHERE guild_id=$1 AND lock_token=$3`, [job.guild_id, job.generation, lease, message]);
        await this.db.audit(job.guild_id, null, 'roles.failed', details);
      } finally { clearInterval(heartbeat); }
    } finally { this.busy = false; }
  }
  async syncGuild(id) {
    if (this.guildMaintenance.has(id) || this.activeSyncs.has(id)) throw new Error('Guild maintenance in progress');
    this.activeSyncs.add(id);
    try { return await this.syncGuildRoles(id); }
    finally { this.activeSyncs.delete(id); }
  }
  async withGuildMaintenance(id, work) {
    if (this.activeSyncs.has(id) || this.guildMaintenance.has(id) || this.activeBroadcasts?.has(id)) throw new HttpError(409, 'このサーバーのロール同期・全体連絡・管理操作が進行中です。完了後に再試行してください。');
    this.guildMaintenance.add(id);
    try { return await work(); }
    finally { this.guildMaintenance.delete(id); }
  }
  async leaveGuild(id) {
    if (!this.isReady()) throw new HttpError(503, 'BOT の接続を確認してください。');
    const guild = this.client.guilds.cache.get(id);
    if (!guild) throw new HttpError(409, 'BOT はこのサーバーに参加していません。');
    await guild.leave();
    // Let discord.js process GuildDelete and clean its channel/voice caches as well.
    if (!this.client.guilds.cache.has(id)) return;
    await new Promise((resolve, reject) => {
      const finish = error => {
        clearTimeout(timeout); this.client.off(Events.GuildDelete, removed);
        if (error) reject(error); else resolve();
      };
      const removed = current => { if (current.id === id) finish(); };
      const timeout = setTimeout(() => finish(new HttpError(503, 'Discord の脱退通知をまだ確認できません。参加状態を確認してください。')), 5000);
      this.client.on(Events.GuildDelete, removed);
      if (!this.client.guilds.cache.has(id)) finish();
    });
  }
  async syncGuildRoles(id) {
    const guild = this.client.guilds.cache.get(id);
    if (!guild) return;
    const row = (await this.db.query('SELECT * FROM guild_settings WHERE guild_id=$1', [id])).rows[0];
    if (!row) return;
    const settings = row.settings;
    // Imported settings do not adopt existing Discord roles until protection is enabled.
    if (!settings.enabled && row.managed_role_ids.length === 0) return;
    await guild.roles.fetch();
    await guild.members.fetchMe({ force: true });
    await guild.members.fetch();
    if (!guild.members.me.permissions.has(P.Flags.ManageRoles)) throw new Error('ManageRoles required');
    const invalidRole = settings.enabled && !safeRole(guild.roles.cache.get(settings.roleId));
    const users = new Map((await this.db.query('SELECT * FROM users WHERE id=ANY($1::text[])', [[...guild.members.cache.keys()]])).rows.map(u => [u.id, u]));
    const blocked = new Set((await this.db.query('SELECT user_id FROM blacklist WHERE user_id=ANY($1::text[])', [[...guild.members.cache.keys()]])).rows.map(u => u.user_id));
    const summary = { granted: 0, removed: 0 };
    let failed = 0;
    const failures = [];
    this.syncingGuilds.add(id);
    try {
      for (const member of guild.members.cache.values()) {
        if (member.user.bot) continue;
        const user = users.get(member.id) || { id: member.id };
        const allowed = settings.enabled && eligibility(user, settings, blocked.has(member.id), new Date(), this.config.VERIFICATION_DAYS).allowed;
        for (const roleId of row.managed_role_ids) {
          const role = guild.roles.cache.get(roleId);
          if (!role) continue;
          const shouldHave = allowed && roleId === settings.roleId && safeRole(role);
          const operation = shouldHave ? 'add' : 'remove';
          try {
            if (shouldHave && !member.roles.cache.has(roleId)) { await member.roles.add(roleId, 'AZ-MIRAI verification'); summary.granted++; }
            else if (!shouldHave && member.roles.cache.has(roleId)) {
              if (!role.editable) throw new Error('Managed role is no longer editable');
              await member.roles.remove(roleId, 'AZ-MIRAI verification'); summary.removed++;
            }
          } catch {
            // Keep revoking other roles even if this member/role cannot be updated.
            failed++;
            if (failures.length < 20) failures.push({ userId: member.id, roleId, operation });
          }
        }
      }
      if (failed || invalidRole) throw new RoleSyncError({ ...summary, failed, invalidRole: !!invalidRole, failures });
      await this.db.audit(id, null, 'roles.synced', summary);
    } finally { this.syncingGuilds.delete(id); }
  }
  async moderate(message) {
    if (!message.guild || message.author.bot || !isSpam(message.content)) return;
    const settings = await this.db.getSettings(message.guild.id);
    if (!settings.enabled || !settings.antiSpam) return;
    await this.db.transaction(async c => {
      await c.query(`INSERT INTO blacklist(user_id,reason,source_guild_id) VALUES($1,'mass-mention spam',$2)
        ON CONFLICT(user_id) DO UPDATE SET count=blacklist.count+1,updated_at=now()`, [message.author.id, message.guild.id]);
      await this.db.audit(message.guild.id, message.author.id, 'moderation.spam', { channelId: message.channel.id, messageId: message.id }, c);
      for (const g of this.guildIds()) await this.db.enqueue(g, c);
    });
    await message.delete();
    if (message.member?.moderatable) await message.member.timeout(300000, 'AZ-MIRAI mass-mention spam');
    const text = `AZ-MIRAI: スパムを検出しました。ユーザー ID: ${message.author.id} / チャンネル ID: ${message.channel.id}`;
    if (settings.notifyOwner) await (await message.guild.fetchOwner()).send(text).catch(() => {});
    else {
      const channel = await message.guild.channels.fetch(settings.notificationChannelId);
      if (channel?.isTextBased()) await channel.send({ content: text, allowedMentions: { parse: [] } });
    }
  }
  async stop() {
    this.stopping = true; clearInterval(this.worker); clearInterval(this.maintenance);
    const broadcastsStopped = this.broadcasts.stop().catch(() => console.error('Broadcast shutdown failed'));
    while (this.busy) await new Promise(resolve => setTimeout(resolve, 50));
    await Promise.allSettled([...this.eventTasks, this.maintenancePromise, broadcastsStopped, this.guildIndex.stop()]);
    await this.client.destroy();
    // The lease expires after shutdown if a running job cannot finish.
  }
}
module.exports = { Bot, safeRole, isSpam };
