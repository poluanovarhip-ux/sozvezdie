# Pilot 2 — не выкатывать без проверки
Railway Node, один экземпляр, постоянный Volume. Worker не обновлён. Перед деплоем сохраните исходный Volume и ключ отдельно. Не меняйте ключ.

## Обязательные переменные
AI_RESERVE_MICRO_BYN — подтверждённая верхняя стоимость одного запроса в миллионных BYN; AI_MONTH_MICRO_BYN — общий месячный потолок; AI_FREE_MICRO_BYN и AI_PRO_MICRO_BYN — персональные потолки. Без них ИИ закрыт. Резерв списывается полностью даже при ошибке; это оценка, не фактический счёт AIAI. Подтвердить тариф, токенизацию, reasoning и max_tokens у провайдера; установить внешний лимит баланса. STAR_NET_BYN — чистая оценка звезды, HOST_MONTH_BYN — хостинг. ADMIN_ID — Telegram ID владельца. Пакеты 50/150, 100/280, 300/750 (запросы/звёзды) — гипотеза. Пакеты подчиняются общим и денежным квотам; до продажи проверить доступность и цены.

## Проверки и ограничения
12 локальных тестов с моками. Реальные платежи/возвраты не выполнены. Старые payload сохранены для совместимости; новый checkout блокирует конкурирующие счета на 24 часа, возможна задержка повторной попытки. Возврат последнего платежа восстанавливает предыдущий срок, но произвольный порядок возвратов, подарки и расходованные пакеты требуют полноценного журнала прав; внешний возврат и локальная запись не атомарны. Не включать массовые продажи до исправления. Админка показывает оценку прибыли, не фактическую бухгалтерию; аналитика начинается с установки, возвраты относятся к месяцу покупки. Бэкапы на том же диске, 7 копий; отдельно копировать за пределы Railway. Восстановление: остановить сервер, node restore.mjs BACKUP NEW_DIR с прежним ENCRYPTION_KEY, проверить и переключить DATA_DIR. CSV ограничен, Excel временно выключен; локальное хранение и inline HTML остаются рисками, полноценный браузерный аудит не выполнен. Проверить тестовый бот: покупка, повтор, продление, отмена, возврат, восстановление, отказ при исчерпании бюджета. Не передавать секреты в чат.

## Pilot V3
- `/payments` (ADMIN_ID, личный чат): последние 10 платежей, копирование ID, возврат с подтверждением. Callback ID хешируется до 40 символов; polling принимает callback_query.
- `/paysupport`: ID на отдельной строке и кнопка копирования; `/refund` принимает случайную конечную точку.
- В Mini App финансовая кнопка скрыта для обычных пользователей; остаток подписки и пакетов разделён.
- 14 локальных тестов пройдены. Новые кнопки требуют проверки в реальном Telegram. Сложные возвраты и отмена автопродления остаются ограничениями V2. Цена и переменные Railway не изменены.

## Pilot V4 — AI
Server prompts in prompts.js, four explicit modes, bounded context, JSON validation, free plan required when two requests remain or fourth user turn, authoritative quota display, 45-second upstream timeout. Existing quotas and payment settings unchanged. No automatic retry (avoids extra API costs). Invalid or failed responses still consume reserved quota; plan generation is not guaranteed if provider fails. Live AIAI compatibility, response quality and latency require staging tests. Deploy frontend and backend together. No new environment variables.

## Pilot V5 — quota recovery
- Restore user quota or purchased credit on handled provider/network/JSON errors; retain monetary reserve and global attempt counter.
- Timeout 120s; forced plan output budget 2200 tokens. Accept JSON surrounded by prose when parseable.
- Error codes and updated quota returned to UI; logs contain mode and failure category, not prompts or secrets.
- Admin private bot command `/restorequota ID 3` restores up to three used monthly requests; does not change monetary reserves. Verify ID and count before use.
- Existing Railway budget variables remain required. A user who exhausted monetary reserve can still be blocked even with restored quota. No automatic historical restoration.
- 18 local tests passed with mocked APIs. Live AIAI, crash recovery, persistent idempotency and fallback plan generation not implemented/verified. No guarantee of plan within five requests.

## Pilot V6 — mentor compatibility
- Send bounded dialogue as data in one user message after server system instructions; avoid multi-turn provider role constraints.
- Accept plain text for non-forced mentor replies; normalize numeric task durations. Forced plans still require valid structured data; failures restore user quota, not money reserve.
- Added five-turn mocked regression test; 19 tests pass. Live AIAI compatibility and root cause remain unverified. No new environment variables.

## Pilot V7 — recovery
- Restore V3-compatible user/assistant wire format, with server-owned instructions in the first user message (not system). Merge consecutive same-role messages; bounded history retained. This weakens instruction priority, not an injection-proof boundary. No secrets in prompts.
- Log AI start, role sequence, force flag, HTTP status, elapsed time, finish reason and response length, without user content or API keys. Empty responses distinguished; text content arrays supported. /status exposes pilot-v7.
- Preserve quota restoration, monetary reserves, payments and forced-plan validation. No automatic retry or fallback plan. Existing budget variables still required. Real AIAI compatibility unverified.
- Optional `node ai-check.mjs` with API_KEY in environment: two paid synthetic calls directly to AIAI, outside application quota/budget; run only with provider budget available. Never share key. Stop on first failure.

## V8 — AIAI empty response / finish=length
- Ordinary requests: 4096 output tokens; forced plans, daily and explicit plan requests: 8192. These are experimental limits, not verified against live AIAI. No unsupported reasoning parameters and no automatic paid retries.
- Shorter mentor history; preserve alternating roles and existing JSON schema. Log numeric usage only, never prompts or reasoning. Empty/truncated hidden reasoning is not shown.
- On empty response, HTTP failure, invalid JSON or timeout, pause new AI calls for 5 minutes per running server instance. Existing in-flight calls can still complete; restart clears pause. User entitlement restored, monetary reservation and global attempt remain counted.
- Existing AI_RESERVE_MICRO_BYN is treated as baseline for 1200 output tokens; reserve multiplied by 4 or 7 respectively. This is a conservative heuristic, not a verified tariff bound. Do not lower it or raise monthly caps blindly. Verify actual provider tariffs and enforce external balance limit. Existing caps may block requests sooner. No data migration.
- Live test: first send ONE message, inspect Railway AI response finish/chars/usage and AIAI debit; only if successful send next message. Optional `node ai-check.mjs` sends one paid synthetic call outside application budget; `--two` sends up to two. No live call performed during packaging.

## Pilot V8.1 — Admin Tools
- `/user ID`: карточка пользователя, сброс диалога, повтор знакомства, возврат до 5 запросов, подарок PLUS на 30 дней.
- `/resetchat ID`, `/resetintro ID`: подтверждение кнопкой, срок 5 минут, одноразовое действие. Только ADMIN_ID в личном чате.
- Сброс сохраняет задачи, цели, финансы и подписку; повтор знакомства также очищает профиль наставника. Квота отдельно.
- Сброс доступен только для синхронизированных данных. Открытое приложение получит изменение при следующей синхронизации; старый ответ может быть виден до неё. Конфликт ревизий защищает сервер от восстановления старого диалога обычным клиентом.
- AI payload, prompts, budgets unchanged. No new environment variables. Local tests mock Telegram/AIAI; live UI not tested.

## Pilot V8.2 — Web Admin
Open /admin via the bot command /admin or the owner button in the app. Telegram signed initData and ADMIN_ID are required on every API call. Overview, paginated user search, chat reset, onboarding reset, quota restoration, PLUS gifts, payment list and 90-day web action audit. Refunds remain in the bot /payments. No new environment variables. AI code unchanged. Single-server storage assumptions remain. Browser and live Telegram testing still required.

## Pilot V9
Analytics (30 days), paid conversion, AI telemetry (90 days), persistent tariff overrides, bonus-code campaigns (/promo CODE), batched service broadcasts, AIAI CSV expense import. CSV is manual, not live API; use only project-specific exports. Broadcasts run in the open admin page, no automatic retry; ambiguous sends are not retried. Existing recurring invoice prices are unchanged. Railway single-instance storage assumptions remain. No live Telegram or AIAI test performed.

V10.1: neutral public AI errors; internal reasons remain in server logs and existing generation telemetry. No changes to quota or AI payload.
