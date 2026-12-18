// @ts-check
/**
 * Локальная проверка Worker-обработчика без Cloudflare.
 *
 * Подменяем только платформенные детали (Cache API и привязку ASSETS),
 * сетевые запросы идут настоящие — так видно, дотягивается ли Worker
 * до liveresult.ru и что он отдаёт.
 */

globalThis.caches = {
  default: {
    async match() {
      return undefined;
    },
    async put() {
      /* заглушка */
    },
  },
};

const { default: worker } = await import('../src/index.js');

const ctx = { waitUntil() {} };
const env = {
  ASSETS: {
    async fetch(request) {
      return new Response('static: ' + new URL(request.url).pathname, {
        headers: { 'content-type': 'text/plain; charset=utf-8' },
      });
    },
  },
};

async function call(path) {
  const started = Date.now();
  const response = await worker.fetch(new Request(`https://example.test${path}`), env, ctx);
  const text = await response.text();
  console.log(`\n=== ${path} → ${response.status} (${Date.now() - started} мс)`);
  console.log(text.slice(0, 400));
  return { response, text };
}

const list = await call('/api/matches');
let matchId = '';
try {
  const payload = JSON.parse(list.text);
  const live = (payload.matches || []).find((item) => item.live);
  const first = (payload.matches || [])[0];
  matchId = (live || first || {}).id || '';
  console.log(`\nматчей: ${(payload.matches || []).length}, выбран id=${matchId}`);
} catch (error) {
  console.log('\nсписок не разобрался:', error.message);
}

if (matchId) {
  await call(`/api/match/${matchId}`);
  await call(`/api/feed/${matchId}`);
} else {
  await call('/api/feed');
}
await call('/api/unknown');
await call('/some/static/file');
