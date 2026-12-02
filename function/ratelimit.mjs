/**
 * Ограничение частоты запросов по IP-адресу клиента.
 *
 * Зачем: бесплатный тариф Yandex Cloud считает каждый вызов функции. Без
 * ограничения один забытый таймер или десяток открытых вкладок съедают
 * миллион вызовов за несколько дней. Здесь действует «ведро токенов»:
 * с одного адреса можно сделать несколько запросов подряд (чтобы обычная
 * загрузка страницы проходила), а дальше — не чаще одного запроса в
 * RATE_LIMIT.refillMs миллисекунд.
 *
 * Состояние живёт в памяти инстанса: при нескольких инстансах лимит
 * соблюдается «примерно», чего для защиты квоты достаточно.
 */

/** Ведро токенов: сколько запросов подряд допускаем с одного адреса. */
export const RATE_LIMIT = {
  capacity: 3,
  /** Дальше — один запрос за эти миллисекунды. */
  refillMs: 5000,
  /** Сколько адресов держим в памяти, чтобы карта не росла бесконечно. */
  maxEntries: 5000,
};

const buckets = new Map();

/** Заголовок запроса без учёта регистра. */
function header(headers, name) {
  if (!headers) return '';
  const wanted = name.toLowerCase();
  for (const key of Object.keys(headers)) {
    if (key.toLowerCase() === wanted) {
      const value = headers[key];
      return value == null ? '' : String(value);
    }
  }
  return '';
}

/**
 * IP клиента. В Yandex Cloud Functions внешний адрес приходит в
 * X-Forwarded-For, иногда в X-Real-IP.
 */
export function clientIp(headers) {
  const forwarded = header(headers, 'x-forwarded-for');
  if (forwarded) {
    const first = forwarded.split(',')[0].trim();
    if (first) return first;
  }
  const real = header(headers, 'x-real-ip').trim();
  if (real) return real;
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
    // Удаляем самые старые адреса: Map хранит их в порядке добавления.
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
