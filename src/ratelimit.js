/**
 * Ограничение частоты запросов по IP-адресу клиента.
 *
 * Та же логика, что в function/ratelimit.mjs: ведро токенов, с одного адреса
 * несколько запросов подряд, дальше — не чаще одного в 5 секунд. Нужна, чтобы
 * забытый таймер в браузере не съедал бесплатную квоту вызовов.
 */

export const RATE_LIMIT = {
  capacity: 3,
  refillMs: 5000,
  maxEntries: 5000,
};

const buckets = new Map();

/** IP клиента: в Cloudflare это CF-Connecting-IP, иногда X-Forwarded-For. */
export function clientIp(request) {
  const direct = request.headers.get('CF-Connecting-IP');
  if (direct) return direct.trim();
  const forwarded = request.headers.get('X-Forwarded-For');
  if (forwarded) {
    const first = forwarded.split(',')[0].trim();
    if (first) return first;
  }
  return 'unknown';
}

/**
 * Пытается взять токен для адреса.
 * @returns {{allowed: boolean, retryAfterSec: number}}
 */
export function takeToken(ip, now = Date.now()) {
  let bucket = buckets.get(ip);
  if (!bucket) {
    bucket = { tokens: RATE_LIMIT.capacity, at: now };
    buckets.set(ip, bucket);
  }

  const elapsed = now - bucket.at;
  const refilled = Math.floor(elapsed / RATE_LIMIT.refillMs);
  if (refilled > 0) {
    bucket.tokens = Math.min(RATE_LIMIT.capacity, bucket.tokens + refilled);
    bucket.at += refilled * RATE_LIMIT.refillMs;
  }

  if (buckets.size > RATE_LIMIT.maxEntries) {
    const oldest = buckets.keys().next().value;
    if (oldest !== undefined && oldest !== ip) buckets.delete(oldest);
  }

  if (bucket.tokens <= 0) {
    const waitMs = RATE_LIMIT.refillMs - ((now - bucket.at) % RATE_LIMIT.refillMs);
    return { allowed: false, retryAfterSec: Math.max(1, Math.ceil(waitMs / 1000)) };
  }

  bucket.tokens -= 1;
  return { allowed: true, retryAfterSec: 0 };
}
