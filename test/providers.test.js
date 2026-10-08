'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createProviders } = require('../src/providers');
const { fetchRisk } = require('../src/ip-risk');
const { config } = require('./helpers');
test('captcha checks hostname, action and provider success on the server', async t => {
  let result = { success: true, hostname: 'localhost', action: 'verify' }, requested;
  t.mock.method(globalThis, 'fetch', async (url, options) => { requested = { url, options }; return { ok: true, json: async () => result }; });
  const providers = createProviders(config());
  assert.ok(await providers.captcha('candidate', '127.0.0.1'));
  assert.equal(requested.url, 'https://challenges.cloudflare.com/turnstile/v0/siteverify');
  assert.equal(requested.options.body.get('response'), 'candidate');
  result = { success: true, hostname: 'localhost', action: 'contact_email' };
  assert.ok(await providers.captcha('email-candidate', '127.0.0.1', 'contact_email'));
  assert.equal(await providers.captcha('email-candidate', '127.0.0.1'), false);
  result = { success: true, hostname: 'localhost', action: 'verify' };
  assert.equal(await providers.captcha('verification-candidate', '127.0.0.1', 'contact_email'), false);
  for (const invalid of [{ ...result, success: false }, { ...result, hostname: 'attacker.test' }, { ...result, action: 'other' }]) { result = invalid; assert.equal(await providers.captcha('candidate', '127.0.0.1'), false); }
});
test('network information fails closed and unknown data cannot masquerade as non-VPN', async t => {
  let result = { status: 'success', countryCode: 'JP', proxy: false };
  t.mock.method(globalThis, 'fetch', async () => ({ ok: true, json: async () => result }));
  const c = config({ IP_RISK_URL: 'https://risk.example/{ip}' });
  assert.deepEqual((await fetchRisk(c, '127.0.0.1')).value, { country: 'JP', vpn: false });
  for (const invalid of [{ status: 'fail' }, { status: 'success', countryCode: 'JP' }, { status: 'success', countryCode: 'JP', proxy: 'false' }]) { result = invalid; assert.equal((await fetchRisk(c, '127.0.0.1')).error.status, 503); }
  assert.deepEqual(await createProviders(config()).ipRisk('127.0.0.1'), { country: null, vpn: null });
});
