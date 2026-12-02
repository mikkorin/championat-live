# Yandex Cloud Functions: API для России

Cloudflare плохо работает из России: провайдеры режут трафик к сайтам за
Cloudflare на ~16 КБ за соединение (файл `app.js` приходит обрезанным, JSON
ломается), а сам домен `workers.dev` периодически попадает под блокировку.
Интерфейс на GitHub Pages из России работает целиком — там нет Cloudflare.

Поэтому серверная часть вынесена в Yandex Cloud Functions: площадка в России,
бесплатный тариф, и championat.com с такого IP открывается без проблем.

## Текущее состояние (заведено 2 декабря 2026)

| Что                     | Значение                                              |
| ----------------------- | ----------------------------------------------------- |
| Облако (cloud)          | `smirnov-rtu`, id `b1gk4bpjarmcl536p81c`            |
| Каталог (folder)        | `default`, id `b1gb0031udv1s9aa4sq0`                  |
| Сервисный аккаунт       | `github-deployer`, id `ajeqm4b3pi30jhv4qsfl`         |
| Роль в каталоге         | `functions.editor`                                    |
| Функция                 | `championat-api`, id `d4e9skg0r0msqgql1vl9`          |
| Адрес API               | `https://functions.yandexcloud.net/d4e9skg0r0msqgql1vl9` |
| Секрет GitHub           | `YC_SA_JSON_CREDENTIALS` (приватный ключ сервисного аккаунта) |
| Переменная GitHub       | `YC_FOLDER_ID` = `b1gb0031udv1s9aa4sq0`               |

Клиент на `mikkorin.github.io` уже обращается к этой функции первым адресом;
Cloudflare Worker остался запасным.

## Что уже готово

| Файл                          | Назначение                                              |
| ----------------------------- | ------------------------------------------------------- |
| `function/index.js`           | точка входа (CommonJS) — подключает реализацию         |
| `function/handler.mjs`        | реализация: маршруты, кэш, CORS                       |
| `function/championat.mjs`     | парсер championat.com (общий с Worker и Mini App)      |
| `scripts/deploy-yandex.sh`    | деплой одной командой + вписывание адреса в клиент     |
| `.github/workflows/deploy-function.yml` | деплой из GitHub Actions                     |

### Маршруты

| Запрос                  | Ответ                                                        |
| ----------------------- | ------------------------------------------------------------ |
| `?route=feed&id=<id>`   | всё сразу: список матчей + трансляция + комментарии         |
| `?route=matches`        | список матчей                                                |
| `?route=match&id=<id>`  | статус, счёт и текстовая трансляция                        |
| `?route=comments&id=<id>` | комментарии                                                  |

Путь вида `/api/matches` тоже понимается — на случай, если запрос пройдёт
через прокси. Параметр `refresh=1` заставляет не брать ответ из кэша.

Один запрос `feed` вместо трёх — важно для бесплатного тарифа: миллион
вызовов в месяц при интервале 10 секунд — это примерно 4 активных
пользователя (или 20–25 при интервале в минуту).

## Шаг 1. Аккаунт, облако и биллинг

1. Откройте <https://console.yandex.cloud> и войдите под Яндекс ID.
2. **Создайте облако** — нажмите «Создать облако», назовите `championat`.
   Запомните **идентификатор облака** (`b1g…`) — он понадобится для деплоя.
3. **Активируйте биллинг.** Для физического лица нужен платёжный аккаунт:
   «Billing → Создать аккаунт → Банковская карта». Принимаются Мир, Visa и
   MasterCard российских банков; для проверки блокируется 11 ₽. Списываний не
   будет, пока вызовы укладываются в бесплатный лимит (1 000 000 вызовов и
   10 ГБ·час в месяц не тарифицируются). Стоит выставить порог оплаты в
   настройках биллинга, чтобы не спугнуть сюрприз.

Для ИП и юрлиц с оплатой банковским переводом доступен пробный период с
стартовым грантом — карта при этом не нужна.

## Шаг 2. Сервисный аккаунт и ключ

1. **IAM → Сервисные аккаунты → Создать**, имя `github-deployer`.
2. Выдайте ему роль **functions.editor** на созданное облако
   («Добавить роли → functions.editor»).
3. Откройте сервисный аккаунт → **Ключи → Создать авторизованный ключ** и
   сохраните JSON-файл (например `key.json`).

## Шаг 3. Деплой одной командой

```bash
cd mikkorin/championat-live
./scripts/deploy-yandex.sh b1g... /путь/к/key.json
```

Скрипт сам сохранит ключ и идентификатор облака в GitHub, запустит workflow,
достанет адрес функции, впишет его в `site/index.html` репозитория
`mikkorin.github.io`, опубликует и проверит, что функция отвечает.

Требуется установленный GitHub CLI (`gh`) с правами на оба репозитория.

## Шаг 4. Публичный доступ (обязательно)

Сайт обращается к функции без токена, поэтому анонимный вызов должен быть
разрешён. Иначе функция отвечает `403 Forbidden: Not authorized`, а сайт
показывает устаревший снимок.

В консоли: **Cloud Functions → championat-api → Обзор** → переключатель
**«Публичная функция»** → включить. После этого
`https://functions.yandexcloud.net/<id>?route=matches` отдаёт `200` без
каких-либо заголовков авторизации.

Деплой из workflow проверяет это отдельным шагом и падает с понятной подсказкой,
если доступ выключен. Сам workflow доступа не меняет — переключатель живёт в
консоли.

### Как проверить, что всё живо

```bash
curl -s -o /dev/null -w "%{http_code}\n" \
  "https://functions.yandexcloud.net/d4e9skg0r0msqgql1vl9?route=matches"
# ожидается 200
```

### Если хотите сделать шаги вручную

```bash
# ключ сервисного аккаунта (JSON)
gh secret set YC_SA_JSON_CREDENTIALS --repo mikkorin/championat-live < key.json

# идентификатор облака — это не секрет, поэтому переменная
gh variable set YC_FOLDER_ID --repo mikkorin/championat-live --body b1g...

# запуск деплоя
gh workflow run deploy-function.yml --repo mikkorin/championat-live
```

В выводе шага «Адрес функции» будет строка:

```
Функция опубликована: https://functions.yandexcloud.net/d7lbxxxxxxxxxx
```

Этот адрес нужно вписать в `mikkorin.github.io` → `site/index.html`:

```html
window.API_BASES = [
  { base: 'https://functions.yandexcloud.net/<ИДЕНТИФИКАТОР>', style: 'query' },
  { base: 'https://championat-live.mikkorin.workers.dev', style: 'path' },
];
```

Клиент пробует адреса по очереди: сначала Yandex Cloud, затем Cloudflare
Workers, затем локальный снимок. Если ни один живой адрес не ответил за
6 секунд, показывается снимок с пометкой «снимок».

## Локальная проверка обработчика

```bash
cd function
node -e "
  const { handler } = require('./index.js');
  handler({ httpMethod: 'GET', queryStringParameters: { route: 'matches' } })
    .then((r) => console.log(r.statusCode, JSON.parse(r.body).matches.length, 'матчей'));
"
```
