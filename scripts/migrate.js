'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');
async function migrate(db) {
  await db.transaction(async c => {
    await c.query('SELECT pg_advisory_xact_lock(81432017)');
    await c.query('CREATE TABLE IF NOT EXISTS schema_migrations(name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())');
    const applied = new Set((await c.query('SELECT name FROM schema_migrations')).rows.map(r => r.name));
    for (const name of (await fs.readdir(path.join(__dirname, '../migrations'))).filter(n => n.endsWith('.sql')).sort()) {
      if (applied.has(name)) continue;
      await c.query(await fs.readFile(path.join(__dirname, '../migrations', name), 'utf8'));
      await c.query('INSERT INTO schema_migrations(name) VALUES($1)', [name]);
    }
  });
}
if (require.main === module) {
  const { loadConfig } = require('../src/config');
  const Database = require('../src/database');
  const db = new Database(loadConfig());
  migrate(db).then(() => console.log('PostgreSQL migrations applied')).catch(() => { console.error('Migration failed. Check database connectivity and permissions.'); process.exitCode = 1; }).finally(() => db.close());
}
module.exports = { migrate };
