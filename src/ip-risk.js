'use strict';
const { createHmac, createHash } = require('node:crypto');
const { isIP } = require('node:net');
const { setTimeout: delay } = require('node:timers/promises');
const { HttpError } = require('./security');

function unavailable(seconds = 5) {
  const error = new HttpError(503, 'ネットワーク情報を確認できません。時間をおいて再試行してください。');
  error.retryAfter = Math.max(1, Math.ceil(seconds));
  return error;
}
async function fetchRisk(config, ip) {
  try {
    const response = await fetch(config.IP_RISK_URL.replace('{ip}', encodeURIComponent(ip)), { signal: AbortSignal.timeout(10000), redirect: 'error' });
    const remaining = response.headers?.get('x-rl');
    const ttl = Number(response.headers?.get('x-ttl'));
    const retry = Number(response.headers?.get('retry-after'));
    const cooldown = response.status === 429 || remaining === '0' ? Math.max(60, Number.isFinite(ttl) ? ttl : 0, Number.isFinite(retry) ? retry : 0) : 0;
    if (!response.ok) return { error: unavailable(cooldown || 5), cooldown };
    const data = await response.json();
    if (data.status !== 'success' || !/^[A-Z]{2}$/.test(data.countryCode || '') || typeof data.proxy !== 'boolean') return { error: unavailable(), cooldown };
    return { value: { country: data.countryCode, vpn: data.proxy }, cooldown };
  } catch { return { error: unavailable(), cooldown: 0 }; }
}
function createIpRisk(config, db) {
  if (!config.IP_RISK_URL) return async () => ({ country: null, vpn: null });
  if (!db) throw new Error('IP 判定には PostgreSQL 接続が必要です');
  const provider = config.IP_RISK_MODE === 'free' ? 'ip-api-free' : createHash('sha256').update(config.IP_RISK_URL).digest('hex');
  const lock = BigInt(`0x${createHash('sha256').update(provider).digest('hex').slice(0, 15)}`).toString();
  const cached = async (client, key) => (await client.query('SELECT country,vpn FROM ip_risk_cache WHERE cache_key=$1 AND expires_at>clock_timestamp()', [key])).rows[0];
  return async ip => {
    if (!isIP(ip)) throw unavailable();
    const key = createHmac('sha256', Buffer.from(config.DATA_ENCRYPTION_KEY, 'base64')).update(`${config.IP_RISK_URL}\0${ip}`).digest('hex');
    const hit = await cached(db, key);
    if (hit) return hit;
    const deadline = Date.now() + 12000;
    do {
      // Serialize cache misses across processes, coalescing identical requests.
      // Failures are returned, not thrown inside the transaction, so their quota stays consumed.
      const outcome = await db.transaction(async c => {
        if (!(await c.query('SELECT pg_try_advisory_xact_lock($1::bigint) AS acquired', [lock])).rows[0].acquired) return { busy: true };
        const existing = await cached(c, key);
        if (existing) return { value: existing };
        await c.query('INSERT INTO ip_risk_limits(provider_key) VALUES($1) ON CONFLICT DO NOTHING', [provider]);
        const limits = (await c.query(`UPDATE ip_risk_limits SET requests=ARRAY(SELECT stamp FROM unnest(requests) AS stamp WHERE stamp>clock_timestamp()-interval '60 seconds') WHERE provider_key=$1 RETURNING requests,blocked_until,clock_timestamp() AS current_time`, [provider])).rows[0];
        const now = limits.current_time.getTime();
        if (limits.blocked_until && limits.blocked_until.getTime() > now) return { error: unavailable((limits.blocked_until.getTime() - now) / 1000) };
        if (limits.requests.length >= config.IP_RISK_REQUESTS_PER_MINUTE) return { error: unavailable((limits.requests[0].getTime() + 60000 - now) / 1000) };
        await c.query('UPDATE ip_risk_limits SET requests=array_append(requests,clock_timestamp()) WHERE provider_key=$1', [provider]);
        const result = await fetchRisk(config, ip);
        if (result.cooldown) await c.query("UPDATE ip_risk_limits SET blocked_until=clock_timestamp()+$2*interval '1 second' WHERE provider_key=$1", [provider, result.cooldown]);
        if (result.value) await c.query(`INSERT INTO ip_risk_cache(cache_key,country,vpn,expires_at) VALUES($1,$2,$3,clock_timestamp()+$4*interval '1 hour') ON CONFLICT(cache_key) DO UPDATE SET country=$2,vpn=$3,expires_at=EXCLUDED.expires_at,updated_at=clock_timestamp()`, [key, result.value.country, result.value.vpn, config.IP_RISK_CACHE_HOURS]);
        return result;
      });
      if (outcome.error) throw outcome.error;
      if (outcome.value) return outcome.value;
      await delay(150);
    } while (Date.now() < deadline);
    throw unavailable(2);
  };
}
module.exports = { createIpRisk, fetchRisk };
