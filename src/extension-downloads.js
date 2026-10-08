'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const express = require('express');
const { z } = require('zod');
const targets = ['chromium', 'firefox', 'safari'];
const defaultDirectory = path.join(__dirname, '../extensions/dist');
const packageSchema = z.object({ target: z.enum(targets), version: z.string().regex(/^\d+(?:\.\d+){1,3}$/), file: z.string(), bytes: z.number().int().positive().max(20 * 1024 * 1024), sha256: z.string().regex(/^[a-f0-9]{64}$/) }).strict();
const releaseSchema = z.object({ schema: z.literal(1), channel: z.literal('unpacked'), packages: z.array(packageSchema).length(3) }).strict();
function readRelease(directory = defaultDirectory) {
  const file = path.join(directory, 'release.json');
  if (!fs.existsSync(file)) return null;
  const release = releaseSchema.parse(JSON.parse(fs.readFileSync(file, 'utf8')));
  if (new Set(release.packages.map(item => item.target)).size !== 3 || release.packages.some(item => item.file !== `az-mirai-${item.target}-${item.version}.zip`)) throw new Error('Invalid extension release catalog');
  return release;
}
function publicRelease(config, directory) {
  const release = readRelease(directory);
  if (!release) return null;
  return { ...release, packages: release.packages.map(item => ({ ...item, downloadUrl: `/extensions/downloads/${item.target}.zip`, storeUrl: config[`EXTENSION_${item.target.toUpperCase()}_STORE_URL`] || null, automaticUpdates: 'store-install-only' })) };
}
function createExtensionDownloadsRouter({ config, directory = defaultDirectory }) {
  const router = express.Router();
  router.get('/releases.json', (req, res) => {
    res.set('Cache-Control', 'no-cache');
    const release = publicRelease(config, directory);
    if (!release) return res.status(503).json({ error: 'ダウンロードの準備中です。' });
    res.json(release);
  });
  router.get('/downloads/:target.zip', (req, res) => {
    res.set('Cache-Control', 'no-cache');
    if (!targets.includes(req.params.target)) return res.sendStatus(404);
    const item = readRelease(directory)?.packages.find(value => value.target === req.params.target);
    if (!item) return res.status(503).type('text').send('ダウンロードの準備中です。時間をおいて再試行してください。');
    const file = path.join(directory, item.file);
    // Never serve a directory, symlink, arbitrary filename, old release or key.
    if (!fs.existsSync(file) || !fs.lstatSync(file).isFile()) return res.sendStatus(503);
    const bytes = fs.readFileSync(file), digest = createHash('sha256').update(bytes).digest('hex');
    if (bytes.length !== item.bytes || digest !== item.sha256) return res.sendStatus(503);
    res.set('ETag', `"${digest}"`).set('X-Content-SHA256', digest).attachment(item.file).type('application/zip').send(bytes);
  });
  return router;
}
module.exports = { readRelease, publicRelease, createExtensionDownloadsRouter };
