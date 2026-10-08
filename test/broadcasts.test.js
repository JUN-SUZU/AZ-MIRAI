'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { ChannelType } = require('discord.js');
const { BroadcastWorker } = require('../src/broadcasts');
const { guildId, userId, roleId } = require('./helpers');
test('shutdown waits for the current delivery and prevents new claims', async () => {
  const worker = new BroadcastWorker({ db: {}, bot: { isReady: () => true } });
  let entered, release, runs = 0, stopped = false;
  const started = new Promise(resolve => { entered = resolve; }), gate = new Promise(resolve => { release = resolve; });
  worker.runOne = async () => { runs++; entered(); await gate; };
  const running = worker.tick(); await started;
  const stopping = worker.stop().then(() => { stopped = true; });
  await worker.tick(); assert.equal(runs, 1); assert.equal(stopped, false);
  release(); await Promise.all([running, stopping]); assert.equal(stopped, true);
});
function fixture() {
  const calls = [], channel = { id: roleId, guildId, type: ChannelType.GuildText, send: async payload => { calls.push(['channel', payload]); return { id: '111111111111111111' }; } };
  const owner = { id: userId, send: async payload => { calls.push(['owner', payload]); return { id: '222222222222222222' }; } };
  const guild = { name: 'Test guild', channels: { fetch: async () => channel }, fetchOwner: async () => owner };
  const bot = { client: { guilds: { cache: new Map([[guildId, guild]]) } } };
  return { worker: new BroadcastWorker({ db: {}, bot }), guild, channel, owner, calls, bot, row: { broadcast_id: '1', guild_id: guildId, channel_id: roleId, content: '@everyone <@123456789012345678> test' } };
}
test('broadcast channel delivery disables mentions and enforces a stable nonce', async () => {
  const f = fixture(); const first = await f.worker.deliver(f.row); await f.worker.deliver(f.row);
  assert.equal(first.route, 'channel'); assert.equal(first.status, 'sent'); assert.equal(f.calls.length, 2);
  assert.deepEqual(f.calls[0][1].allowedMentions, { parse: [], users: [], roles: [], repliedUser: false });
  assert.equal(f.calls[0][1].enforceNonce, true); assert.equal(f.calls[0][1].nonce, f.calls[1][1].nonce); assert.ok(f.calls[0][1].nonce.length <= 25);
});
test('a definite channel rejection or unavailable channel falls back to the owner', async () => {
  for (const mode of ['denied', 'missing', 'wrong-guild', 'lookup-timeout', 'unsupported']) {
    const f = fixture();
    if (mode === 'denied') f.channel.send = async () => { throw Object.assign(new Error('forbidden'), { status: 403, code: 50013 }); };
    if (mode === 'missing') f.guild.channels.fetch = async () => null;
    if (mode === 'wrong-guild') f.channel.guildId = userId;
    if (mode === 'lookup-timeout') f.guild.channels.fetch = async () => { throw new Error('timeout during read'); };
    if (mode === 'unsupported') f.channel.type = ChannelType.GuildVoice;
    const result = await f.worker.deliver(f.row); assert.equal(result.code, 'owner_fallback');
    assert.equal(f.calls.length, 1); assert.equal(f.calls[0][0], 'owner'); assert.ok(f.calls[0][1].content.includes(guildId));
  }
});
test('owner-only settings deliver directly and report closed DMs', async () => {
  const f = fixture(); f.row.channel_id = null;
  assert.equal((await f.worker.deliver(f.row)).code, 'owner_setting'); assert.equal(f.calls[0][0], 'owner');
  f.owner.send = async () => { throw Object.assign(new Error('closed'), { status: 403, code: 50007 }); };
  const result = await f.worker.deliver(f.row); assert.equal(result.status, 'failed'); assert.equal(result.code, 'owner_dm_closed');
});
test('owner context plus the maximum body stays within the Discord message limit', async () => {
  const f = fixture(); f.guild.name = '😀'.repeat(100); f.row.content = '😀'.repeat(900); f.row.channel_id = null;
  await f.worker.deliver(f.row); assert.ok(f.calls[0][1].content.length <= 2000); assert.ok(f.calls[0][1].content.endsWith(f.row.content));
});
test('ambiguous channel sends do not also send DMs, and ambiguous DM sends are recorded', async () => {
  for (const error of [new Error('timeout'), Object.assign(new Error('upstream'), { status: 500 }), Object.assign(new Error('quota'), { status: 429 })]) {
    const f = fixture(); f.channel.send = async () => { throw error; };
    const result = await f.worker.deliver(f.row); assert.equal(result.status, 'uncertain'); assert.equal(result.code, 'channel_uncertain'); assert.equal(f.calls.length, 0);
  }
  const f = fixture(); f.row.channel_id = null; f.owner.send = async () => { throw new Error('timeout'); };
  assert.equal((await f.worker.deliver(f.row)).status, 'uncertain');
});
test('departed/unavailable guilds are skipped and owner lookup failures do not claim success', async () => {
  const f = fixture(); f.guild.available = false; assert.equal((await f.worker.deliver(f.row)).code, 'guild_unavailable');
  f.bot.client.guilds.cache.clear(); assert.equal((await f.worker.deliver(f.row)).code, 'not_member'); assert.equal(f.calls.length, 0);
  const g = fixture(); g.row.channel_id = null; g.guild.fetchOwner = async () => { throw new Error('not found'); };
  assert.equal((await g.worker.deliver(g.row)).code, 'owner_unavailable');
});
