'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { PermissionsBitField, Collection } = require('discord.js');
const { Bot, safeRole, isSpam } = require('../src/bot');
const { guildId, userId, roleId } = require('./helpers');
const { EventEmitter } = require('node:events');
const { Events } = require('discord.js');
test('departure waits for the library to clean guild caches and removes its listener', async () => {
  const client = new EventEmitter(); let cleaned = false;
  const guild = { leave: async () => { setTimeout(() => { cleaned = true; client.guilds.cache.delete(guildId); client.emit(Events.GuildDelete, { id: guildId }); }, 5); } };
  client.guilds = { cache: new Collection([[guildId, guild]]) };
  const context = { client, isReady: () => true };
  await Bot.prototype.leaveGuild.call(context, guildId);
  assert.equal(cleaned, true); assert.equal(client.listenerCount(Events.GuildDelete), 0);
});
test('authorization uses forced membership and fresh guild ownership, including removed administrators', async () => {
  let force, admin = false;
  const guild = { id: guildId, ownerId: roleId, roles: { fetch: async () => {} }, fetch: async () => {}, members: { fetch: async options => { force = options.force; return { permissions: { has: () => admin } }; } } };
  const context = { isReady: () => true, client: { guilds: { cache: new Collection([[guildId, guild]]) } } };
  await assert.rejects(() => Bot.prototype.authorize.call(context, guildId, userId), { status: 403 }); assert.equal(force, true);
  admin = true; assert.equal(await Bot.prototype.authorize.call(context, guildId, userId), guild);
  await assert.rejects(() => Bot.prototype.authorize.call(context, guildId, userId, true), { status: 403 });
  guild.ownerId = userId; assert.equal(await Bot.prototype.authorize.call(context, guildId, userId, true), guild);
  admin = false; guild.ownerId = roleId;
  await assert.rejects(() => Bot.prototype.authorize.call(context, guildId, userId), { status: 403 });
});
test('verification roles cannot grant administrative or moderation permissions', () => {
  const role = { managed: false, editable: true, permissions: new PermissionsBitField() };
  assert.ok(safeRole(role));
  for (const permission of [
    'Administrator', 'ManageGuild', 'ManageRoles', 'ManageChannels', 'ManageWebhooks',
    'ManageMessages', 'ManageThreads', 'ManageNicknames', 'ManageEvents', 'ManageGuildExpressions',
    'ManageEmojisAndStickers', 'BanMembers', 'KickMembers', 'ModerateMembers', 'MuteMembers',
    'DeafenMembers', 'MoveMembers', 'MentionEveryone', 'PinMessages', 'BypassSlowmode',
    'ViewAuditLog', 'ViewGuildInsights', 'ViewCreatorMonetizationAnalytics'
  ]) assert.equal(safeRole({ ...role, permissions: new PermissionsBitField(PermissionsBitField.Flags[permission]) }), false, permission);
  assert.ok(safeRole({ ...role, permissions: new PermissionsBitField([
    PermissionsBitField.Flags.ViewChannel, PermissionsBitField.Flags.SendMessages,
    PermissionsBitField.Flags.ReadMessageHistory, PermissionsBitField.Flags.Connect, PermissionsBitField.Flags.Speak
  ]) }));
  assert.equal(safeRole({ ...role, editable: false }), false);
  assert.equal(safeRole({ ...role, managed: true }), false);
});
test('unsafe roles are hidden from resources and rejected when saving settings', async () => {
  const unsafeRoleId = '678901234567890123';
  const roles = new Collection([
    [roleId, { id: roleId, name: 'verified', managed: false, editable: true, permissions: new PermissionsBitField() }],
    [unsafeRoleId, { id: unsafeRoleId, name: 'moderator', managed: false, editable: true, permissions: new PermissionsBitField() }]
  ]);
  const guild = { id: guildId, roles: { cache: roles, fetch: async () => {} },
    channels: { cache: new Collection(), fetch: async () => {} },
    members: { fetchMe: async () => {}, me: { permissions: { has: () => true } } } };
  const context = { resources: Bot.prototype.resources };
  for (const permission of ['ManageMessages', 'ManageThreads', 'ManageNicknames', 'MuteMembers', 'PinMessages']) {
    roles.get(unsafeRoleId).permissions = new PermissionsBitField(PermissionsBitField.Flags[permission]);
    const resources = await context.resources(guild);
    assert.deepEqual(resources.roles.map(role => role.id), [roleId]);
    await assert.rejects(() => Bot.prototype.validateSettings.call(context, guild, { roleId: unsafeRoleId, notifyOwner: true }), { status: 400 });
  }
  await Bot.prototype.validateSettings.call(context, guild, { roleId, enabled: true, notifyOwner: true });
});
test('moderation only matches the original combined spam signature', () => {
  assert.ok(isSpam('@everyone NSFW https://discord.gg/abc'));
  for (const value of ['NSFW', '@everyone hello https://discord.gg/abc', 'NSFW https://discord.gg/abc', '@everyone NSFW https://example.com']) assert.equal(isSpam(value), false);
});
test('guild listing reads the per-user index without Discord requests and refuses startup', async () => {
  const indexed = [{ id: guildId, name: 'indexed', enabled: true, configured: true }]; let calls = 0;
  const context = { isReady: () => true, guildIndex: { list: async id => { calls++; assert.equal(id, userId); return indexed; } },
    authorize: () => { throw new Error('Listing must not call live authorization'); } };
  assert.deepEqual(await Bot.prototype.listGuilds.call(context, userId), indexed); assert.equal(calls, 1);
  context.isReady = () => false;
  await assert.rejects(() => Bot.prototype.listGuilds.call(context, userId), { status: 503 }); assert.equal(calls, 1);
});
test('initial setup checks live ownership without extra member or role reads; non-members skip unrelated reads', async () => {
  let ownershipReads = 0, roleReads = 0, memberReads = 0;
  const guild = { id: guildId, ownerId: userId,
    fetch: async () => { ownershipReads++; }, roles: { fetch: async () => { roleReads++; } },
    members: { fetch: async options => { memberReads++; assert.equal(options.force, true); const error = new Error('Unknown Member'); error.code = 10007; throw error; } } };
  const context = { isReady: () => true, client: { guilds: { cache: new Collection([[guildId, guild]]) } } };
  assert.equal(await Bot.prototype.authorize.call(context, guildId, userId, true), guild);
  assert.equal(ownershipReads, 1); assert.equal(roleReads, 0); assert.equal(memberReads, 0);
  guild.fetch = async () => { ownershipReads++; guild.ownerId = roleId; };
  await assert.rejects(() => Bot.prototype.authorize.call(context, guildId, userId, true), { status: 403 });
  await assert.rejects(() => Bot.prototype.authorize.call(context, guildId, userId), { status: 403 });
  assert.equal(ownershipReads, 2); assert.equal(roleReads, 0); assert.equal(memberReads, 1);
});
