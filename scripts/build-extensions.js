'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { deflateRawSync } = require('node:zlib');
const { createHash } = require('node:crypto');
const root = path.resolve(__dirname, '..'), extensions = path.join(root, 'extensions');
const assets = ['background.js', 'core.js', 'popup.html', 'popup.css', 'popup.js'];
function crc32(buffer) {
  let crc = 0xffffffff;
  for (const byte of buffer) { crc ^= byte; for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0); }
  return (crc ^ 0xffffffff) >>> 0;
}
// Standard ZIP, without dependencies or platform-specific archiving commands.
function zip(entries) {
  const chunks = [], directory = []; let offset = 0, size = 0;
  for (const [file, data] of entries) {
    const name = Buffer.from(file), compressed = deflateRawSync(data), crc = crc32(data);
    const local = Buffer.alloc(30), central = Buffer.alloc(46);
    local.writeUInt32LE(0x04034b50); local.writeUInt16LE(20, 4); local.writeUInt16LE(0x800, 6); local.writeUInt16LE(8, 8); local.writeUInt16LE(23585, 12);
    local.writeUInt32LE(crc, 14); local.writeUInt32LE(compressed.length, 18); local.writeUInt32LE(data.length, 22); local.writeUInt16LE(name.length, 26);
    central.writeUInt32LE(0x02014b50); central.writeUInt16LE(20, 4); central.writeUInt16LE(20, 6); central.writeUInt16LE(0x800, 8); central.writeUInt16LE(8, 10); central.writeUInt16LE(23585, 14);
    central.writeUInt32LE(crc, 16); central.writeUInt32LE(compressed.length, 20); central.writeUInt32LE(data.length, 24); central.writeUInt16LE(name.length, 28); central.writeUInt32LE(offset, 42);
    chunks.push(local, name, compressed); directory.push(central, name); offset += local.length + name.length + compressed.length; size += central.length + name.length;
  }
  const end = Buffer.alloc(22); end.writeUInt32LE(0x06054b50); end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10); end.writeUInt32LE(size, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...chunks, ...directory, end]);
}
function build({ store = false, outputRoot = path.join(extensions, 'dist') } = {}) {
  const destination = store ? path.join(outputRoot, 'store') : outputRoot;
  fs.mkdirSync(destination, { recursive: true });
  const packages = [];
  for (const target of ['chromium', 'firefox', 'safari']) {
    const manifest = JSON.parse(fs.readFileSync(path.join(extensions, 'manifests', `${target}.json`), 'utf8'));
    // Store releases use the browser's signed package updater. Unpacked builds do
    // not claim to update themselves or download executable code at runtime.
    if (store && target === 'chromium') manifest.update_url = 'https://clients2.google.com/service/update2/crx';
    const output = path.join(destination, target); fs.mkdirSync(output, { recursive: true });
    fs.rmSync(path.join(output, 'observer.js'), { force: true });
    const entries = assets.map(file => [file, fs.readFileSync(path.join(extensions, 'src', file))]);
    entries.push(['manifest.json', Buffer.from(JSON.stringify(manifest, null, 2) + '\n')], ['LICENSE', fs.readFileSync(path.join(root, 'LICENSE'))], ['PRIVACY.md', fs.readFileSync(path.join(extensions, 'PRIVACY.md'))]);
    for (const [file, data] of entries) fs.writeFileSync(path.join(output, file), data);
    const archive = `az-mirai-${target}-${manifest.version}${store ? '-store' : ''}.zip`, data = zip(entries);
    fs.writeFileSync(path.join(destination, archive), data);
    packages.push({ target, version: manifest.version, file: archive, bytes: data.length, sha256: createHash('sha256').update(data).digest('hex') });
    console.log(`Built ${path.relative(root, output)}/ and ${archive}`);
  }
  // Only the current package filenames in this catalog are downloadable.
  fs.writeFileSync(path.join(destination, 'release.json'), JSON.stringify({ schema: 1, channel: store ? 'store' : 'unpacked', packages }, null, 2) + '\n');
  return { directory: destination, packages };
}
if (require.main === module) build({ store: process.argv.includes('--store') });
module.exports = { build };
