'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const speakeasy = require('speakeasy');
const { token, hash, equal, encrypt, decrypt, totpCounter } = require('../src/security');
const { loadConfig } = require('../src/config');
const { config } = require('./helpers');
test('session tokens have 256 bits of randomness and constant-time comparison handles invalid inputs', () => {
  const values = new Set(Array.from({ length: 1000 }, token));
  assert.equal(values.size, 1000);
  for (const v of values) { assert.match(v, /^[\w-]{43}$/); assert.equal(hash(v).length, 64); }
  assert.ok(equal('same', 'same')); assert.equal(equal('same', 'different'), false); assert.equal(equal(undefined, undefined), false);
});
test('TOTP secret encryption authenticates ciphertext and the key', () => {
  const key = config().DATA_ENCRYPTION_KEY, value = encrypt('JBSWY3DPEHPK3PXP', key);
  assert.ok(!value.includes('JBSWY3DPEHPK3PXP'));
  assert.equal(decrypt(value, key), 'JBSWY3DPEHPK3PXP');
  assert.throws(() => decrypt(value, config().DATA_ENCRYPTION_KEY));
  const parts = value.split('.'); parts[1] = Buffer.alloc(16).toString('base64url');
  assert.throws(() => decrypt(parts.join('.'), key));
});
test('TOTP only accepts valid six-digit codes within the time window', () => {
  const secret = speakeasy.generateSecret().base32, now = 1800000000000;
  const code = speakeasy.totp({ secret, encoding: 'base32', time: now / 1000 });
  assert.equal(totpCounter(secret, code, now), Math.floor(now / 30000));
  assert.equal(totpCounter(secret, code, now + 90000), null);
  assert.equal(totpCounter(secret, 'not-a-code', now), null);
});
test('production config requires HTTPS, a proper encryption key and bounded proxy trust', () => {
  assert.throws(() => config({ NODE_ENV: 'production' }));
  assert.throws(() => config({ DATA_ENCRYPTION_KEY: 'weak' }));
  assert.throws(() => config({ TRUST_PROXY: 'true' }));
  assert.throws(() => config({ IP_RISK_URL: 'http://provider.test/{ip}' }));
  assert.throws(() => config({ APP_URL: 'https://example.com/path' }));
  assert.throws(() => config({ NODE_ENV: 'production', APP_URL: 'https://example.com', TURNSTILE_SITE_KEY: '1x00000000000000000000AA' }));
  const c = config({ NODE_ENV: 'production', APP_URL: 'https://example.com', DATABASE_URL: 'postgresql://db.test/az?sslmode=require' });
  assert.equal(c.database.ssl.rejectUnauthorized, true);
  assert.ok(!c.database.connectionString.includes('sslmode'));
  assert.equal(c.secureCookies, true);
  assert.throws(() => loadConfig({}));
});
test('IP provider modes isolate free HTTP, require a pro key and preserve HTTPS integrations', () => {
  const free = config({ IP_RISK_MODE: 'free', IP_RISK_URL: 'http://untrusted.example/{ip}' });
  assert.equal(new URL(free.IP_RISK_URL).hostname, 'ip-api.com');
  assert.equal(new URL(free.IP_RISK_URL).protocol, 'http:');
  assert.match(free.IP_RISK_URL, /proxy/);
  assert.throws(() => config({ IP_RISK_MODE: 'free', IP_RISK_REQUESTS_PER_MINUTE: '45' }));
  assert.throws(() => config({ IP_RISK_MODE: 'pro' }));
  const pro = config({ IP_RISK_MODE: 'pro', IP_API_KEY: 'test+/&key', IP_RISK_REQUESTS_PER_MINUTE: '1000' });
  assert.equal(new URL(pro.IP_RISK_URL).protocol, 'https:');
  assert.equal(new URL(pro.IP_RISK_URL).searchParams.get('key'), 'test+/&key');
  assert.equal(config({ IP_RISK_URL: 'https://example.test/{ip}' }).IP_RISK_MODE, 'custom');
  assert.equal(config({ IP_RISK_MODE: 'disabled', IP_RISK_URL: 'https://example.test/{ip}' }).IP_RISK_URL, '');
  assert.throws(() => config({ IP_RISK_MODE: 'custom', IP_RISK_URL: 'https://user:password@example.test/{ip}' }));
});
