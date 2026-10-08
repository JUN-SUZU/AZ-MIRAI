'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { inflateRawSync } = require('node:zlib');
const request = require('supertest');
const { createApp } = require('../src/app');
const { config } = require('./helpers');
const { build } = require('../scripts/build-extensions');
const { readRelease } = require('../src/extension-downloads');
function unzip(bytes) {
  const files = new Map(); let offset = 0;
  while (bytes.readUInt32LE(offset) === 0x04034b50) {
    const length = bytes.readUInt32LE(offset + 18), nameLength = bytes.readUInt16LE(offset + 26), extraLength = bytes.readUInt16LE(offset + 28);
    const name = bytes.subarray(offset + 30, offset + 30 + nameLength).toString(), start = offset + 30 + nameLength + extraLength;
    files.set(name, inflateRawSync(bytes.subarray(start, start + length))); offset = start + length;
  }
  return files;
}
const stores = { EXTENSION_CHROMIUM_STORE_URL: 'https://chromewebstore.google.com/detail/az-mirai/' + 'a'.repeat(32), EXTENSION_FIREFOX_STORE_URL: 'https://addons.mozilla.org/ja/firefox/addon/az-mirai/', EXTENSION_SAFARI_STORE_URL: 'https://apps.apple.com/jp/app/az-mirai/id1234567890' };
function site(directory, settings = {}) {
  const unexpected = () => { throw new Error('Downloads must not use credentials or the database'); };
  return createApp({ config: config(settings), extensionDirectory: directory, db: { getSession: unexpected, query: unexpected, consumeRateLimit: unexpected }, bot: {}, providers: {} });
}
const binary = response => response.buffer(true).parse((res, callback) => { const parts = []; res.on('data', chunk => parts.push(chunk)); res.on('end', () => callback(null, Buffer.concat(parts))); });

test('public extension packages, store switch and download boundary', async t => {
  const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'az-mirai-download-test-'));
  try {
    const release = build({ outputRoot: temporary }), app = site(temporary);
    await t.test('anonymous page exposes current versions and clear manual update instructions without scripts', async () => {
      const page = await request(app).get('/extensions/').expect(200);
      for (const item of release.packages) assert.ok(page.text.includes(`バージョン ${item.version}`));
      assert.equal((page.text.match(/href="\/extensions\/downloads\//g) || []).length, 3);
      assert.match(page.text, /手動更新/); assert.match(page.text, /ストア版は現在準備中/); assert.doesNotMatch(page.text, /<script|test-only|postgresql:/);
    });
    await t.test('downloads match the catalog hash, filename, size, MIME and ZIP assets; no runtime/private files are included', async () => {
      const catalog = (await request(app).get('/extensions/releases.json').expect(200)).body;
      assert.equal(catalog.channel, 'unpacked'); assert.equal(catalog.packages.length, 3);
      for (const item of catalog.packages) {
        const response = await binary(request(app).get(item.downloadUrl)).expect(200).expect('Content-Type', /application\/zip/);
        assert.equal(response.body.length, item.bytes); assert.equal(createHash('sha256').update(response.body).digest('hex'), item.sha256);
        assert.equal(response.headers['x-content-sha256'], item.sha256); assert.match(response.headers['content-disposition'], new RegExp(item.file.replaceAll('.', '\\.')));
        assert.equal(response.headers['x-content-type-options'], 'nosniff'); assert.equal(item.storeUrl, null);
        const files = unzip(response.body); assert.deepEqual([...files.keys()].sort(), ['LICENSE', 'PRIVACY.md', 'background.js', 'core.js', 'manifest.json', 'popup.css', 'popup.html', 'popup.js'].sort());
        const manifest = JSON.parse(files.get('manifest.json')); assert.equal(manifest.version, item.version); assert.equal(manifest.update_url, undefined);
        await request(app).get(item.downloadUrl).set('If-None-Match', response.headers.etag).expect(304);
      }
    });
    await t.test('only official configured store pages become install links; ZIPs remain explicitly manual', async () => {
      const configured = site(temporary, stores), page = await request(configured).get('/extensions/').expect(200);
      for (const value of Object.values(stores)) assert.ok(page.text.includes(`href="${value}"`));
      assert.match(page.text, /ZIP展開版/);
      const catalog = (await request(configured).get('/extensions/releases.json').expect(200)).body;
      for (const item of catalog.packages) { assert.equal(item.storeUrl, stores[`EXTENSION_${item.target.toUpperCase()}_STORE_URL`]); assert.equal(item.automaticUpdates, 'store-install-only'); }
    });
    await t.test('path traversal, arbitrary files, generated directories and store upload archives cannot be downloaded', async () => {
      fs.writeFileSync(path.join(temporary, 'secret.pem'), 'private-download-canary');
      for (const route of ['/extensions/downloads/secret.pem', '/extensions/downloads/..%2fsecret.pem.zip', '/extensions/downloads/unknown.zip', '/extensions/dist/release.json', '/extensions/store/manifest.json', '/extensions/downloads/az-mirai-chromium-1.0.0.zip']) {
        const response = await request(app).get(route).expect(404); assert.doesNotMatch(response.text, /private-download-canary/);
      }
    });
    await t.test('corrupt or symlinked artifacts fail closed and a catalog cannot introduce arbitrary filenames', async () => {
      const item = release.packages[0], file = path.join(temporary, item.file), original = fs.readFileSync(file);
      fs.writeFileSync(file, Buffer.from('corrupt')); await request(app).get('/extensions/downloads/chromium.zip').expect(503);
      fs.unlinkSync(file); fs.symlinkSync(path.join(temporary, 'secret.pem'), file); await request(app).get('/extensions/downloads/chromium.zip').expect(503);
      fs.unlinkSync(file); fs.writeFileSync(file, original);
      const catalogFile = path.join(temporary, 'release.json'), content = fs.readFileSync(catalogFile), catalog = JSON.parse(content);
      catalog.packages[0].file = '../secret.pem'; fs.writeFileSync(catalogFile, JSON.stringify(catalog)); assert.throws(() => readRelease(temporary)); fs.writeFileSync(catalogFile, content);
    });
    await t.test('store upload builds use the standard updater and do not overwrite public ZIPs', async () => {
      const before = fs.readFileSync(path.join(temporary, 'release.json')); const store = build({ outputRoot: temporary, store: true });
      assert.deepEqual(fs.readFileSync(path.join(temporary, 'release.json')), before);
      for (const item of store.packages) {
        const manifest = JSON.parse(unzip(fs.readFileSync(path.join(store.directory, item.file))).get('manifest.json'));
        if (item.target === 'chromium') assert.equal(manifest.update_url, 'https://clients2.google.com/service/update2/crx');
        else assert.equal(manifest.update_url, undefined);
        assert.deepEqual(manifest.permissions, ['alarms', 'storage']);
      }
    });
  } finally { fs.rmSync(temporary, { recursive: true, force: true }); }
});

test('store URLs reject non-store hosts, unsafe URLs and invalid listing paths', () => {
  for (const [name, value] of Object.entries(stores)) {
    assert.equal(config({ [name]: value })[name], value);
    for (const invalid of ['http://example.com', 'https://attacker.test/', value.replace('https://', 'https://user:password@'), value.replace('.com/', '.com.attacker.test/').replace('.org/', '.org.attacker.test/'), value + '#fragment']) assert.throws(() => config({ [name]: invalid }));
  }
});
