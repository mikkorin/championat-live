#!/usr/bin/env bash
#
# Деплой API в Yandex Cloud Functions и подключение его к сайту.
#
#   ./scripts/deploy-yandex.sh <идентификатор-облака> <путь-к-JSON-ключу>
#
# Что делает:
#   1. сохраняет ключ сервисного аккаунта как секрет GitHub;
#   2. сохраняет идентификатор облака как переменную GitHub;
#   3. запускает workflow деплоя функции;
#   4. достаёт адрес опубликованной функции из вывода workflow;
#   5. вписывает адрес в клиент сайта и публикует изменения на GitHub Pages;
#   6. проверяет, что функция отвечает.
set -euo pipefail

FOLDER_ID="${1:?Укажите идентификатор облака (b1g...)}"
KEY_FILE="${2:?Укажите путь к JSON-файлу авторизованного ключа}"

REPO_FN="mikkorin/championat-live"
REPO_PAGES="mikkorin.github.io"
WORKFLOW="deploy-function.yml"

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
PAGES_DIR="$(cd "$ROOT/../championat-pages" 2>/dev/null && pwd || echo "")"

if ! command -v gh >/dev/null 2>&1; then
  echo "Не найден gh (GitHub CLI). Установите его: https://cli.github.com" >&2
  exit 1
fi
if [ ! -f "$KEY_FILE" ]; then
  echo "Файл ключа не найден: $KEY_FILE" >&2
  exit 1
fi

echo "==> Ключ сервисного аккаунта сохраняем в секреты GitHub"
gh secret set YC_SA_JSON_CREDENTIALS --repo "$REPO_FN" < "$KEY_FILE"

echo "==> Идентификатор облака сохраняем в переменные GitHub"
gh variable set YC_FOLDER_ID --repo "$REPO_FN" --body "$FOLDER_ID"

echo "==> Запускаем workflow деплоя"
gh workflow run "$WORKFLOW" --repo "$REPO_FN"

echo "==> Ждём завершения сборки"
RUN_ID=""
for _ in $(seq 1 40); do
  sleep 6
  RUN_ID=$(gh run list --repo "$REPO_FN" --workflow "$WORKFLOW" --limit 1 --json databaseId -q '.[0].databaseId' 2>/dev/null || true)
  [ -n "$RUN_ID" ] && break
done
if [ -z "$RUN_ID" ]; then
  echo "Не удалось определить запуск workflow" >&2
  exit 1
fi
echo "    запуск $RUN_ID"

STATUS=""
for _ in $(seq 1 60); do
  STATUS=$(gh run view "$RUN_ID" --repo "$REPO_FN" --json status,conclusion -q '.status + " " + (.conclusion // "-")' 2>/dev/null || echo "")
  case "$STATUS" in
    completed*) break ;;
  esac
  sleep 6
done
echo "    статус: $STATUS"
case "$STATUS" in
  completed*success*) ;;
  *)
    echo "Сборка не удалась, логи:" >&2
    gh run view "$RUN_ID" --repo "$REPO_FN" --log-failed 2>/dev/null | tail -40 >&2
    exit 1
    ;;
esac

FUNCTION_URL=$(gh run view "$RUN_ID" --repo "$REPO_FN" --log 2>/dev/null \
  | grep -oE 'https://functions\.yandexcloud\.net/[a-z0-9]+' | head -1 || true)
if [ -z "$FUNCTION_URL" ]; then
  echo "Не удалось достать адрес функции из лога" >&2
  gh run view "$RUN_ID" --repo "$REPO_FN" --log 2>/dev/null | tail -40 >&2
  exit 1
fi
echo "==> Функция опубликована: $FUNCTION_URL"

if [ -n "$PAGES_DIR" ] && [ -d "$PAGES_DIR/site" ]; then
  echo "==> Вписываем адрес в клиент сайта"
  python3 - "$PAGES_DIR/site/index.html" "$FUNCTION_URL" <<'PY'
import io, sys
path, url = sys.argv[1], sys.argv[2]
text = io.open(path, encoding='utf-8').read()
old = "https://functions.yandexcloud.net/REPLACE_WITH_FUNCTION_ID"
if old in text:
    text = text.replace(old, url)
elif url not in text:
    sys.exit('в index.html не найден ни адрес функции, ни заглушка')
io.open(path, 'w', encoding='utf-8').write(text)
print('    адрес подставлен')
PY
  cd "$PAGES_DIR"
  git add -A
  git commit -q -m "API: адрес функции Yandex Cloud" || echo "    (изменений нет)"
  git push origin main 2>&1 | tail -1
else
  echo "==> Каталог championat-pages не найден — впишите адрес вручную:" "$FUNCTION_URL"
fi

echo "==> Проверяем функцию"
sleep 3
HTTP_CODE=$(curl -s -o /tmp/yc-function-check.json -w "%{http_code}" --max-time 30 "$FUNCTION_URL?route=matches" || echo "000")
if [ "$HTTP_CODE" = "403" ]; then
  echo "HTTP 403 — анонимный вызов запрещён."
  echo "Включите «Публичная функция»: Cloud Functions → championat-api → Обзор."
  exit 1
fi
if [ "$HTTP_CODE" != "200" ]; then
  echo "HTTP $HTTP_CODE — функция не отвечает. Проверьте логи функции в консоли."
  head -c 300 /tmp/yc-function-check.json
  echo
  exit 1
fi
head -c 200 /tmp/yc-function-check.json
echo
echo
echo "Готово. Страница: https://mikkorin.github.io/ (адрес API прописан автоматически)."
