# OL Bot (Vibecode / Wikibot stuffing)

Свой open-lines бот на VPS (`vibecode-openlines-bot`) с начинкой Wikibot (main + scenarios + tools). Не путать с Open Lines Source и Wikibot billing.

## Multi-bot

- Реестр: `ol_bot_bots` (`portal_id`, `slug`, `bitrix_bot_id`, `openline_id`, `enabled`, `crm_enabled`)
- Tenant: `portal_id` на bots / apartments / chats / settings / templates / scope_tools; порталы `ae`/`hk`/`tr` в `portals` (+ `site_url`: colife.ae / colife.hk)
- Templates / scope_tools / settings / chats scoped по `bot_id` (+ `portal_id`)
- Sales AE (`colife-rentals`, portal `ae`, 43591 / линия 35)
- Sales HK (`colife-hong-kong`, portal `hk`, 47785 / линия **1** `Sales Whatsapp Wazzup - 85256449621`): свой Main/scenarios/tools/skills в админке, HKD, handbook+`field_mapping`+`crm_webhook` в `ol_bot_settings`; сценарии включают `short_term` (минимум 30 дней → Main / отказ → non_target); welcome-bot на линии, после leave → очередь живых операторов (`welcomeBotLeft=queue`)
- Settings per bot: `catalog_source` (`colife_ae` / `colife_hk`), `crm_webhook`, `field_mapping` (в т.ч. `currency`), `handbook_crm`, `handbook_areas`, `scenario_keys` / `skill_keys` / `tool_keys`
- Postponed threshold: формула `сегодня + 4 месяца + 1 день` (не setting в админке)
- Новый бот через UI стартует с пустыми шаблонами в БД и явным `portal_code`
- Admin: `/ol-bot/bots` — регистрация Bitrix BOT_ID + бейдж портала/site_url; switcher на Templates / Analytics / Sandbox
- Node: один процесс, worker Map по slug; poll только `enabled=1`

## Sandbox

- `/ol-bot/sandbox` — тестовый чат выбранного бота; Analysis drawer (thinking/tools); история только sandbox-сессий
- Node `POST /sandbox/turn|reset` + `SANDBOX_TOKEN`; Laravel proxy (`OL_BOT_SANDBOX_URL`, `OL_BOT_SANDBOX_TOKEN`)
- Без Bitrix sendMessage / CRM write; transcript пишется в `ol_bot_chats|messages` с `is_sandbox=1` (в Analytics не попадает)
- `GET /ol-bot/sandbox/sessions` / `.../sessions/{sessionId}` — список и открытие тестовых чатов

## Runtime

- Supervisor: `colife-ol-bot` → `node --env-file=…/vibecode-openlines-bot/.env server.js`
- Портал: `colifepacific` · source of truth ботов = `ol_bot_bots`
- Модель: runtime из `ol_bot_settings.ai_model` per bot (UI Main → picker Alaio `/ai/models`); last resort `AI_MODEL`
- Каталог: `ol_bot_apartments` по `portal_id` (общий для ботов портала; `bot_id` — кто последний sync); Tilda refresh по `catalog_source` бота:
  - `colife_ae` → colife.ae storeparts (catalog/featured/longterm)
  - `colife_hk` → colife.hk storeparts `902357546562` + promo `998038101362` (uid-dedupe)
  - пишет только в свой `bot_id`; in-memory cache per bot; поиск локальный
- CRM writes: per-bot `crm_webhook` + `field_mapping.crm_uf` + `handbook_crm` (enum labels); `crm_enabled` на боте; sandbox не пишет
  - `qualify_lead` / chat status / move-in / leave snapshot → UF из `field_mapping`
  - если `dealId` пуст — создаёт сделку автоматически
- e2e (`scripts/e2e-replay.mjs`): кроме ответов проверяет classify + UF на сделке (`crmExpect`)

## Admin (Laravel auth)

- `/ol-bot/templates` → redirect на Main
  - `/ol-bot/templates/main` — Main instruction + AI model picker + checkbox Functions
  - `/ol-bot/templates/memory` — company knowledge base (`template_key=memory`)
  - `/ol-bot/templates/gates` — единый admin-источник **описания** гейтов (`skill:runtime_gates`); не уходит в LLM; исполнение гейтов остаётся в Node runtime
  - `/ol-bot/templates/scenarios` / `{name}` — список и страница сценария; `POST /ol-bot/templates/create` (`type=scenario`) создаёт новый ключ
  - `/ol-bot/templates/skills` / `{name}` — навыки; create `type=skill`
  - `/ol-bot/templates/tools` / `{name}` — каталог схем функций; create `type=tool` (схема в БД; handler всё ещё в `tools.js`)
  - каталог ключей per bot: `ol_bot_settings.scenario_keys` / `skill_keys` / `tool_keys` (+ merge активных `ol_bot_template_versions`); без setting — дефолты AE
  - привязки tools: `ol_bot_scope_tools` (`POST /ol-bot/templates/scope-tools`)
  - **SoT инструкций (любой бот) = админка / `ol_bot_template_versions`**. Сидеры и миграции не перезаписывают Main/сценарии/skills/notices; правки прозы — только через UI или UPDATE активной версии в БД.
- `/ol-bot/analytics` — чаты + weekly + каталог (`ol_bot_apartments`, tab=`catalog`) + квота Alaio (`tab=quota&period=day|week|month`); в карточке чата ссылки на OL (`dialog_id`) и сделку (`deal_id`)
- Credits в UI: `tokens/1000 · free|paid · $факт · ≈$оценка` (оценка по тарифу `bitrixgpt-5.5-agent`, 1Ꝟ=$1; thinking сейчас free → `$0`)
- Dialog state в памяти; после рестарта поднимается из `ol_bot_messages` / `ol_bot_chats` (`restoreDialogFromDb`)
- Квота: `OlBotAlaioQuota` → `/v1/ai/usage` + `/v1/ai/quota` + `/v1/ai/models`; tab Quota показывает active model, spend/credits и `%` лимита по каждой модели
- Активные шаблоны: только `ol_bot_template_versions` (`is_active=1`)

## Runtime tools scope

- Main → tools из `scope_key=main`
- Active scenario → `scope_key=scenario:{name}`
- Robot template turn → `scope_key=skill:robot_message`
- Всегда дополнительно: `activate_scenario`, `make_answer`, `redirect_to_operator`
- Привязки только из `ol_bot_scope_tools`

## KB / data sources

- Instructions / scenarios / skills / tool schemas / memory → `ol_bot_template_versions`
- Scope tool bindings → `ol_bot_scope_tools`
- Handbook CRM/areas → `ol_bot_settings.handbook_crm` / `handbook_areas`
- `config/ol-bot.js` — search/classify knobs
- Routing: `hydrateStateFromText` + `ROUTES` / `categories.js`; allowed scenarios from `scenario_keys`
- Apartments via search tools / `ol_bot_apartments` (без JSON dump на диск)
- `field_mapping.currency` → `extras.currency` в ответах search/get_apartment

## Admin vs code (два слоя) — любой бот

**Правится в админке (без деплоя кода):**
- `main` / `scenario:*` / `memory` / `shared_preamble` — шаги и тон для LLM
- **`skill:client_notices`** — все клиентские canned-фразы: `greeting`, `handoff`, `tenant`, `short_term`, `postponed`, `goodbye`, `fallback`, `attachment`, `ask_*`, `unit_*`, `ask_residents`, `btn_operator`
- **`skill:runtime_gates`** — описание code-gates для сотрудников (раздел «Гейты»); не подмешивается в LLM
- Settings: `catalog_url`, `catalog_source`, `ai_model`, `scenario_keys`, handbook, CRM mapping
- Postponed: код `computePostponedFromDate()` = сегодня+4мес+1день; в notices `{postponedFromDate}`
- Scope tools галочки (какие tools видит модель); schema description

**Только код (исполнение гейтов / предикаты):**
- Когда слать какую секцию notices (`hydrate`, early paths, empty-reply)
- `answerGuard` / leave gates / date normalize / catalog facts
- Tool handlers в `tools.js`
- При смене логики гейта обновить и `skill:runtime_gates` (один текст в админке)

Ранние пути без LLM (текст из notices): opening greeting (`needsOpeningGreeting`), tenant, short_term, postponed, wantsOperator handoff, attachment ask.

**Debounce входящих:** `MESSAGE_DEBOUNCE_MS` (дефолт 30000). Каждое новое сообщение сбрасывает таймер; после тишины тексты склеиваются в один пакет. Live Bitrix — всегда. Sandbox UI шлёт `debounce:true` + `/sandbox/pull` (можно слать 2+ сообщений подряд). Smoke/e2e — без debounce.

**Языки HK:** sticky `en|ru|yue` (кантонский, письменный Traditional Chinese). CJK → `yue`; notices `### yue` (fallback `en`). AE по-прежнему `en|ru`.

**Sandbox UI:** BBCode `[url=…]…[/url]` и голые `https://` рендерятся кликабельными ссылками (`formatSandboxBodyHtml`); в Bitrix по-прежнему BBCode.
Новый skill кроме `robot_message` / `operator_summary` / `client_notices` сам не подключится (`runtime_gates` — только описание в админке).
`OlBotBotSettingsSeeder`: `skill_keys` для всех ботов + HK `scenario_keys` / `catalog_url` / пустые scope-tools; тела шаблонов не трогает.

## Reliability gates (код, не LLM)

- Unit в тексте **или** `/tproduct/…` uid → `extractUnitNumber` + `ensureUnitCatalogLookup` **до** `hydrate`/postponed; hit нормализует `unitNumber` из каталога; miss → `not_found` (юнит всё равно in focus). Факты цены/даты в system (`unitQuote` / `priceForPeriod`)
- Single/Ensuite / room (types 10/11) → сценарий `sharing`, catalog search только по комнатам; целые apartment/studio/1–3br → `private_apartment` / main pool `[0–3]`
- AE Sales (`bot_id=1`, весь SoT + имя бота) — **DEPRECATED**, не выравнивать под HK; актуальная модель — HK Sales (`bot_id=2`)
- Booking/viewing confirm (`can I book`, `забронировать`, `берём`) → ранний terminal A + `notices#handoff` (как просьба оператора); answerGuard режет «I'll book for you» / wait-only отбивки
- Qualify stall: 3 хода подряд без move-in/period/budget и без полезного catalog/tproduct → terminal A
- Empty search flex: бюджет `priceFlex=1.1` (+10%); move-in +1 месяц; дробный срок (3.5) → nearest 3 и 4
- Sharing + residents ≠ alone: оффер без фильтра по жильцам → «условия подтвердит специалист» → terminal A
- Вложения/фото: `notices#attachment` — бот не анализирует изображения
- Непонятный контекст / CoT клиенту запрещены (`runtime_gates` + HARD RULE)
- Stay window `mid Feb–mid June` / `Feb to June` / `15 Feb–15 Jun` → hydrate `period` (месяцы) + move-in со старта range; явный `N months` побеждает
- Household `2 adults+ 1 child` / `adults and a child` → `guests` + `residents=family`
- Unit in focus (номер, tproduct uid или found) → блок sharing/private/postponed; leave только при confirmed found **или** operator/booking intent; not_found + обычная дата → search альтернатив; not_found + дата после postponed threshold → early notice (юнит недоступен + окно брони), без сценария postponed
- Forced search: budget+period и (type или unit in focus); иначе один `ask_type`
- Fit: `available <= moveIn <= maxMoveIn` (today+14 / available+14); period только покрытый `priceVariants` band
- Фильтры ready = budget+period (район не обязателен); forced `search_apartments` после tool-loop (не только plain final)
- `lib/answerGuard.js`: re-ask известных полей; links после search; N=1 без «several»; oob ladder 3→2→1→studio до leave; `wait_without_action`; `bot_self_book`
- Клиенту запрещён мыслительный процесс / chain-of-thought (HARD RULE + sanitize исходящего; описано в `skill:runtime_gates`)
- CRM move-in только через `normalizeMoveInDate` (leave/set_move_in)
- Шумная речь: Main + runtime HARD RULE → tool normalize; hydrate aliases (HKD/`завтр`/сингл); meta `slots_after_hydrate` / `tools_called` / `reask_key`
- Вакансии/сотрудничество → early `non_target` в hydrate; язык sticky; RU type labels в tool summarize
- `handoffSearchGate` + empty_reply safety ask (не handoff в пустоту; не спрашивать area; unit fit/quote safety)
- Каталог AE/HK: `Period` vs `Contract period`; mark только date-like (в т.ч. месяц); promo `NEW` → characteristics
- Контракт: `test/catalogContract.test.js` + fixtures `test/fixtures/tilda-hk-72-1|42-2|ae-studio.json`
- Smoke: `npm run smoke` / `smoke:hk` / `smoke:ae` → `scripts/sandbox-smoke.mjs` (после рестарта `colife-ol-bot`)
