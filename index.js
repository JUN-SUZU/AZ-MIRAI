'use strict';
const { loadConfig } = require('./src/config');
const Database = require('./src/database');
const { migrate } = require('./scripts/migrate');
const { Bot } = require('./src/bot');
const { createApp } = require('./src/app');
const { createProviders } = require('./src/providers');
async function main() {
  let config;
  try { config = loadConfig(); }
  catch (e) {
    console.error('設定が不正です。.env.example と README.md を確認してください。');
    if (e.issues) console.error(e.issues.map(i => `${i.path.join('.')}: ${i.message}`).join('\n'));
    else console.error(e.message);
    process.exitCode = 1; return;
  }
  const db = new Database(config);
  try { await migrate(db); } catch (e) { await db.close(); throw e; }
  const bot = new Bot({ db, config });
  const app = createApp({ config, db, bot, providers: createProviders(config, db) });
  const server = app.listen(config.PORT, config.HOST, () => console.log(`AZ-MIRAI: ${config.APP_URL}`));
  server.requestTimeout = 15000; server.headersTimeout = 10000;
  let stopping = false;
  const stop = async () => {
    if (stopping) return; stopping = true;
    const timeout = setTimeout(() => process.exit(1), 10000); timeout.unref();
    const closed = new Promise(resolve => server.close(resolve));
    await bot.stop(); await closed; await db.close();
    clearTimeout(timeout);
  };
  process.on('SIGTERM', stop); process.on('SIGINT', stop);
  server.on('error', () => { console.error('HTTP server failed'); stop().then(() => { process.exitCode = 1; }); });
  try { await bot.start(); }
  catch { console.error('Discord 接続に失敗しました。BOT トークンと Intents を確認してください。'); await stop(); process.exitCode = 1; }
}
main().catch(() => { console.error('AZ-MIRAI 起動に失敗しました。PostgreSQL の接続と設定を確認してください。'); process.exitCode = 1; });
