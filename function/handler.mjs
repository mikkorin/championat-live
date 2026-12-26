/**
 * Yandex Cloud Function: API «Текстовые трансляции КХЛ».
 *
 * Версия для российских пользователей: площадка в РФ, поэтому сайт открывается
 * без VPN и провайдерского троттлинга (Cloudflare в России режет трафик).
 *
 * Данные о матчах берутся с liveresult.ru: список матчей КХЛ, счёт, статусы
 * и текстовые трансляции. Новости команд для не начатых матчей — из RSS
 * championat.com (страницы championat.com закрыты для серверных запросов).
 *
 * Маршруты задаются параметром `route` в строке запроса:
 *   ?route=matches
 *   ?route=match&id=410355
 *   ?route=feed&id=410355   — список и матч одним запросом
 *
 * Путь вида /api/matches тоже поддерживается — на случай, если прокси его
 * передаст. Ответы отдаются с Access-Control-Allow-Origin: *, поэтому клиент
 * может лежать на любом домене (например, на GitHub Pages).
 */

import { fetchMatch, fetchMatches, moscowToday } from './championat.mjs';
import { clientIp, takeToken } from './ratelimit.mjs';

const MATCHES_TTL_MS = 15000;
const MATCH_TTL_MS = 8000;

const CORS_HEADERS = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'GET, OPTIONS',
  'access-control-allow-headers': 'accept, content-type',
  // Браузер читает Retry-After только если сервер его разрешил.
  'access-control-expose-headers': 'retry-after',
  'cache-control': 'no-store',
};

/** Кэш между вызовами тёплого инстанса. */
const cache = new Map();

function cached(key, ttlMs, produce, force) {
  const hit = cache.get(key);
  const now = Date.now();
  if (!force && hit && now - hit.at < ttlMs) return Promise.resolve(hit.value);
  return produce()
    .then((value) => {
      cache.set(key, { at: now, value });
      if (cache.size > 200) {
        const oldest = cache.keys().next().value;
        if (oldest !== undefined) cache.delete(oldest);
      }
      return value;
    })
    .catch((error) => {
      // При ошибке источника отдаём протухшее значение, если оно есть.
      if (hit) return hit.value;
      throw error;
    });
}

function json(payload, status = 200, extraHeaders = {}) {
  return {
    statusCode: status,
    headers: { ...CORS_HEADERS, 'content-type': 'application/json; charset=utf-8', ...extraHeaders },
    body: JSON.stringify(payload),
    isBase64Encoded: false,
  };
}

/** Определяет маршрут из query-строки или пути запроса. */
function resolveRoute(event) {
  const params = event?.queryStringParameters || {};
  if (params.route) return String(params.route);

  const rawPath = event?.path || event?.rawPath || '';
  const path = String(rawPath).replace(/^\/+/, '');
  const match = /api\/(matches|match)\/?(.*)$/.exec(path);
  if (match) {
    return { matches: 'matches', match: 'match' }[match[1]] || match[1];
  }

  // Запасной вариант: идентификатор матча в параметре id.
  if (params.id) return 'match';
  return '';
}

export const handler = async (event) => {
  const method = (event && event.httpMethod) || 'GET';
  if (method === 'OPTIONS') {
    return { statusCode: 204, headers: CORS_HEADERS, body: '', isBase64Encoded: false };
  }
  if (method !== 'GET') return json({ error: 'method_not_allowed' }, 405);

  const params = event?.queryStringParameters || {};
  const route = resolveRoute(event);
  const force = String(params.refresh || '') === '1';
  const id = params.id ? String(params.id) : '';

  // Ограничение частоты: с одного адреса — несколько запросов подряд,
  // дальше не чаще одного в 5 секунд. Считается до похода к источнику.
  const limit = takeToken(clientIp(event?.headers));
  if (!limit.allowed) {
    return json(
      {
        error: 'rate_limited',
        message: 'Слишком много запросов. Повторите через ' + limit.retryAfterSec + ' с.',
        retryAfter: limit.retryAfterSec,
      },
      429,
      { 'retry-after': String(limit.retryAfterSec) },
    );
  }

  try {
    if (route === 'matches') {
      const matches = await cached('matches', MATCHES_TTL_MS, () => fetchMatches(), force);
      return json({ matches, today: moscowToday(), updatedAt: new Date().toISOString() });
    }

    if (route === 'feed') {
      // Один запрос на всё: список матчей и трансляция разом.
      const matches = await cached('matches', MATCHES_TTL_MS, () => fetchMatches(), force);
      const payload = { matches, today: moscowToday(), updatedAt: new Date().toISOString() };
      if (/^\d+$/.test(id)) {
        payload.match = await cached(`match:${id}`, MATCH_TTL_MS, () => fetchMatch(id), force);
      }
      return json(payload);
    }

    if (route === 'match' && /^\d+$/.test(id)) {
      const match = await cached(`match:${id}`, MATCH_TTL_MS, () => fetchMatch(id), force);
      return json({ match, updatedAt: new Date().toISOString() });
    }

    return json({ error: 'not_found', hint: 'используйте ?route=feed|matches|match' }, 404);
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Неизвестная ошибка';
    return json({ error: 'upstream_failed', message }, 502);
  }
};
