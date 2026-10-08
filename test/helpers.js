'use strict';
const crypto = require('node:crypto');
const { loadConfig } = require('../src/config');
const userId = '123456789012345678', guildId = '234567890123456789', roleId = '345678901234567890';
function config(overrides = {}) {
  return loadConfig({ NODE_ENV: 'test', APP_URL: 'http://localhost:3000', DATABASE_URL: 'postgresql://localhost/az_mirai_test', DATA_ENCRYPTION_KEY: crypto.randomBytes(32).toString('base64'), DISCORD_CLIENT_ID: userId, DISCORD_CLIENT_SECRET: 'test-only', DISCORD_BOT_TOKEN: 'test-only', TURNSTILE_SITE_KEY: 'test-only', TURNSTILE_SECRET_KEY: 'test-only', ...overrides });
}
module.exports = { config, userId, guildId, roleId };
