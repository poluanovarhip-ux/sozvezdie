# Созвездие: Telegram Mini App

## Railway (GitHub)

1. Залей папку в репозиторий на GitHub. Секреты в файлы не клади, .gitignore уже есть.
2. На railway.com: New Project → Deploy from GitHub repo → выбери репозиторий. Запуск определится сам (npm start).
3. Сервис → Settings → Networking → Generate Domain.
4. Сервис → Variables, добавь: BOT_TOKEN, AI_URL, AI_KEY, AI_MODEL, DATA_DIR=/data
   (AI_URL для Anthropic: https://api.anthropic.com/v1/chat/completions, AI_MODEL: claude-sonnet-5-5).
5. Сервис → Settings → Volumes → Add Volume, mount path: /data. Без тома лимиты и напоминания стираются при каждом деплое.
6. После деплоя кнопка меню в боте ставится сама. Открой бота, нажми /start и кнопку «Созвездие».

Файлы worker.js, wrangler.toml и setup.mjs нужны только для Cloudflare, на Railway их можно не трогать.

## Быстрый старт (Cloudflare)

Нужны Node.js, аккаунт Cloudflare, бот от @BotFather (/newbot) и ключ ИИ-сервиса.
В папке проекта выполни: node setup.mjs
Скрипт сам войдёт в Cloudflare, создаст хранилище, выложит проект, сохранит секреты и поставит кнопку в боте.
Ниже то же самое вручную.

Нужны: компьютер с Node.js, аккаунт Cloudflare и ключ ИИ-сервиса с OpenAI-совместимым API
(адрес вида .../chat/completions). Выбирай сервис, который официально работает в твоей стране.

1. В Telegram открой @BotFather, отправь /newbot, сохрани токен бота.
2. Распакуй архив, открой терминал в папке и выполни: npx wrangler login
3. npx wrangler kv namespace create LIMITS
   Полученный id вставь в wrangler.toml вместо ВСТАВЬ_ID_ИЗ_ШАГА_3.
4. npx wrangler deploy
   В конце появится адрес вида https://sozvezdie.твоё-имя.workers.dev
5. Добавь секреты (каждая команда спросит значение):
   npx wrangler secret put BOT_TOKEN
   npx wrangler secret put AI_URL
   npx wrangler secret put AI_KEY
   npx wrangler secret put AI_MODEL
6. В @BotFather: /mybots → бот → Bot Settings → Menu Button → вставь адрес из шага 4.

Открой бота и нажми кнопку меню.

Важно: токен бота и ключ ИИ никому не присылай и не клади в файлы проекта.

## Напоминания

Открой бота, нажми /start. В приложении: Профиль → Напоминания от бота → Включить.
Кнопка «Прислать пробное сейчас» проверяет, что всё работает.
Сервер хранит для этого твоё время напоминаний, часовой пояс и названия задач.

## Если уже выкладывал прошлую версию

Замени файлы новыми, но в wrangler.toml оставь свой id из шага 3, и выполни npx wrangler deploy.
Секреты заново добавлять не нужно.

## Траты

Вкладка «Траты»: загрузи выписку в CSV (Тинькофф, Revolut, ING и т.п.), нажми «Разобрать с ИИ».
Файл читается на устройстве, ИИ получает только суммы по получателям и по месяцам. Новых секретов не нужно,
достаточно заменить файлы и выполнить npx wrangler deploy.
