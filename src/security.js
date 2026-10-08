'use strict';
const crypto = require('node:crypto');
const speakeasy = require('speakeasy');
const token = () => crypto.randomBytes(32).toString('base64url');
const hash = value => crypto.createHash('sha256').update(value).digest('hex');
function equal(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const x = Buffer.from(a), y = Buffer.from(b);
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}
function encrypt(value, key) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', Buffer.from(key, 'base64'), iv);
  const data = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
  return [iv, cipher.getAuthTag(), data].map(b => b.toString('base64url')).join('.');
}
function decrypt(value, key) {
  const [iv, tag, data] = value.split('.').map(v => Buffer.from(v, 'base64url'));
  const decipher = crypto.createDecipheriv('aes-256-gcm', Buffer.from(key, 'base64'), iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8');
}
function totpCounter(secret, code, now = Date.now()) {
  if (!/^\d{6}$/.test(code)) return null;
  const result = speakeasy.totp.verifyDelta({ secret, encoding: 'base32', token: code, window: 1, time: Math.floor(now / 1000) });
  return result ? Math.floor(now / 30000) + result.delta : null;
}
function cookies(req) {
  return Object.fromEntries((req.headers.cookie || '').split(';').map(s => s.trim().split(/=(.*)/s).slice(0, 2)).filter(v => v.length === 2));
}
class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
module.exports = { token, hash, equal, encrypt, decrypt, totpCounter, cookies, HttpError };
