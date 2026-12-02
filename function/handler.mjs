/**
 * Yandex Cloud Function: API «Хоккей на Чемпионате».
 *
 * Версия для российских пользователей: площадка в РФ, поэтому сайт открывается
 * без VPN и провайдерского троттлинга (Cloudflare в России режет трафик).
 *
 * Маршруты задаются параметром `route` в строке запроса:
 *   ?route=matches
 *   ?route=match&id=1316820
 *   ?route=comments&id=1316820
 *
 * Путь вида /api/matches тоже поддерживается — на случай, если прокси его
 * передаст. Ответы отдаются с Access-Control-Allow-Origin: *, поэтому клиент
 * может лежать на любом домене (например, на GitHub Pages).
 */

import {
  enrichLiveMatches,
  fetchComments,
  fetchMatch,
  fetchMatches,
  moscowToday,
} from './championat.mjs';
import { clientIp, takeToken } from './ratelimit.mjs';

const MATCHES_TTL_MS = 15000;
const MATCH_TTL_MS = 8000;
const COMMENTS_TTL_MS = 8000;
const ENRICH_LIMIT = 5;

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
  const match = /api\/(matches|comments|match)\/?(.*)$/.exec(path);
  if (match) {
    return { matches: 'matches', match: 'match', comments: 'comments' }[match[1]] || match[1];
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
  // дальше не чаще одного в 5 секунд. Считается до похода к championat.com.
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
      const matches = await cached(
        'matches',
        MATCHES_TTL_MS,
        async () => {
          const list = await fetchMatches();
          // Таблица матчей championat.com заморожена — уточняем идущие и стартующие.
          await enrichLiveMatches(list, ENRICH_LIMIT);
          return list;
        },
        force,
      );
      return json({ matches, today: moscowToday(), updatedAt: new Date().toISOString() });
    }

    if (route === 'feed') {
      // Один запрос на всё: список матчей, трансляция и комментарии разом.
      const matches = await cached(
        'matches',
        MATCHES_TTL_MS,
        async () => {
          const list = await fetchMatches();
          // Таблица матчей championat.com заморожена — уточняем идущие и стартующие.
          await enrichLiveMatches(list, ENRICH_LIMIT);
          return list;
        },
        force,
      );
      const payload = { matches, today: moscowToday(), updatedAt: new Date().toISOString() };
      if (/^\d+$/.test(id)) {
        const [match, comments] = await Promise.all([
          cached(`match:${id}`, MATCH_TTL_MS, () => fetchMatch(id), force),
          cached(`comments:${id}`, COMMENTS_TTL_MS, () => fetchComments(id), force),
        ]);
        payload.match = match;
        payload.comments = comments;
      }
      return json(payload);
    }

    if (route === 'match' && /^\d+$/.test(id)) {
      const match = await cached(`match:${id}`, MATCH_TTL_MS, () => fetchMatch(id), force);
      return json({ match, updatedAt: new Date().toISOString() });
    }

    if (route === 'comments' && /^\d+$/.test(id)) {
      const comments = await cached(`comments:${id}`, COMMENTS_TTL_MS, () => fetchComments(id), force);
      return json({
        ...comments,
        sourceUrl: `https://www.championat.com/hockey/_superleague/tournament/7092/match/${id}/#comments`,
        updatedAt: new Date().toISOString(),
      });
    }

    return json({ error: 'not_found', hint: 'используйте ?route=feed|matches|match|comments' }, 404);
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Неизвестная ошибка';
    return json({ error: 'upstream_failed', message }, 502);
  }
};
