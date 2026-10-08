'use strict';
const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname, '..');
function walk(dir) { return fs.readdirSync(dir, { withFileTypes: true }).flatMap(item => item.isDirectory() ? walk(path.join(dir, item.name)) : [path.join(dir, item.name)]); }
const docs = [path.join(root, 'README.md'), path.join(root, 'extensions/README.md'), path.join(root, 'extensions/PRIVACY.md'), ...walk(path.join(root, 'docs')).filter(file => file.endsWith('.md'))];
const failures = [];
for (const file of docs) {
  const source = fs.readFileSync(file, 'utf8');
  for (const match of source.matchAll(/\[[^\]]*\]\((<[^>]+>|[^\s)]+)(?:\s+"[^"]*")?\)/g)) {
    const target = match[1].replace(/^<|>$/g, '');
    if (/^[a-z][a-z0-9+.-]*:/i.test(target) || target.startsWith('#')) continue;
    const location = path.resolve(path.dirname(file), decodeURIComponent(target.split('#')[0]));
    if (!fs.existsSync(location)) failures.push(`${path.relative(root, file)}: missing relative link ${target}`);
  }
}
const privatePatterns = [
  ['private network address', /\b(?:192\.168\.\d{1,3}\.\d{1,3}|10\.\d{1,3}\.\d{1,3}\.\d{1,3}|172\.(?:1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3})\b/],
  ['personal filesystem path', /(?:\/home\/[^/\s`]+\/|~\/MIRAI)/],
  ['individual Discord ID', /\b\d{17,20}\b/]
];
for (const file of [...docs, path.join(root, '.env.example')]) {
  const source = fs.readFileSync(file, 'utf8');
  for (const [label, pattern] of privatePatterns) if (pattern.test(source)) failures.push(`${path.relative(root, file)}: ${label}`);
}
if (failures.length) { console.error(failures.join('\n')); process.exitCode = 1; }
else console.log(`Documentation checks passed: ${docs.length} Markdown files, relative links and environment-specific identifiers.`);
