# Yandex Cloud Functions: API для России

Cloudflare плохо работает из России: провайдеры режут трафик к сайтам за
Cloudflare на ~16 КБ за соединение (файл `app.js` приходит обрезанным, JSON
ломается), а сам домен `workers.dev` периодически попадает под блокировку.
Интерфейс на GitHub Pages из России работает целиком — там нет Cloudflare.

Поэтому серверная часть вынесена в Yandex Cloud Functions: площадка в России,
бесплатный тариф, и championat.com с такого IP открывается без проблем.

## Что уже готово

- `function/index.js` — обработчик с маршрутами.
- `function/championat.js` — парсер championat.com (копия парсера Mini App).
- `.github/workflows/deploy-function.yml` — деплой из GitHub Actions.

### Маршруты

| Запрос                              | Ответ                                                              |
| ----------------------------------- | ------------------------------------------------------------------ |
| `?route=feed&id=<id>`               | всё сразу: список матчей + трансляция + комментарии               |
| `?route=matches`                    | список матчей                                                      |
| `?route=match&id=<id>`              | статус, счёт и текстовая трансляция                              |
| `?route=comments&id=<id>`           | комментарии                                                        |

Путь вида `/api/matches` тоже понимается — на случай, если запрос пройдёт
через прокси. Параметр `refresh=1` заставляет не брать ответ из кэша.

Один запрос `feed` вместо трёх — важно для бесплатного тарифа: миллион
вызовов в месяц при интервале 10 секунд — это около 100 активных
пользователей.

## Что нужно сделать (один раз)

### 1. Аккаунт и облако

1. Откройте <https://console.yandex.cloud> и войдите под Яндекс ID.
2. Создайте **облако** (например, `championat`) — запомните его **идентификатор
   облака** (`b1g…`), он понадобится для деплоя.
3. Активируйте биллинг. Для бесплатного тарифа хватает пробного периода
   (`TRIAL_ACTIVE`) — карта не списывается, пока не выйдете за лимиты.

Бесплатный лимит Cloud Functions: 1 000 000 вызовов в месяц и 10 ГБ·час
исполнения.

### 2. Сервисный аккаунт для деплоя

1. В консоли: **IAM → Сервисные аккаунты → Создать**, имя `github-deployer`.
2. Выдайте ему роль `functions.editor` на созданное облако.
3. Откройте сервисный аккаунт → **Ключи → Создать авторизованный ключ** и
   скачайте JSON.

### 3. Секреты в GitHub

Из папки репозитория `mikkorin/championat-live`:

```bash
# ключ сервисного аккаунта (JSON)
gh secret set YC_SA_JSON_CREDENTIALS --repo mikkorin/championat-live < key.json

# идентификатор облака — это не секрет, поэтому переменная
gh variable set YC_FOLDER_ID --repo mikkorin/championat-live --body b1g...
```

### 4. Деплой

Workflow срабатывает сам при пуше в `main` в папку `function/`. Можно и
вручную: **Actions → Build and deploy Yandex Cloud Function → Run workflow**.

В выводе шага «Адрес функции» будет строка вида

```
Функция опубликована: https://functions.yandexcloud.net/d7lbxxxxxxxxxx
```

### 5. Прописать адрес в клиенте

В репозитории `mikkorin.github.io` файл `site/index.html`, блок
`<script data-api-config>`:

```html
window.API_BASES = [
  { base: 'https://functions.yandexcloud.net/<ИДЕНТИФИКАТОР>', style: 'query' },
  { base: 'https://championat-live.mikkorin.workers.dev', style: 'path' },
];
```

После пуша клиент сначала пойдёт в Yandex Cloud Functions, а если тот не
ответит — в Cloudflare Workers, а если и он недоступен — в локальный снимок.

## Локальная проверка обработчика

```bash
node --input-type=module -e "
  const { handler } = await import('./function/index.js');
  const r = await handler({ httpMethod: 'GET', queryStringParameters: { route: 'matches' } });
  console.log(r.statusCode, JSON.parse(r.body).matches.length, 'матчей');
"
```
