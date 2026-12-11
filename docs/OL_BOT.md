# OL Bot (Vibecode / Wikibot stuffing)

Свой open-lines бот на VPS (`vibecode-openlines-bot`) с начинкой Wikibot (main + scenarios + tools). Не путать с Open Lines Source и Wikibot billing.

## Multi-bot

- Реестр: `ol_bot_bots` (`portal_id`, `slug`, `bitrix_bot_id`, `openline_id`, `enabled`, `crm_enabled`)
- Tenant: `portal_id` на bots / apartments / chats / settings / templates / scope_tools; порталы `ae`/`hk`/`tr` в `portals` (+ `site_url`: colife.ae / colife.hk)
- Templates / scope_tools / settings / chats scoped по `bot_id` (+ `portal_id`)
- Sales AE (`colife-rentals`, portal `ae`, 43591 / линия 35)
- Sales HK (`colife-hong-kong`, portal `hk`, 47785 / линия 37): свой Main/scenarios/tools/skills, HKD, `postponed_from_date=2027-04-01`, `kb_dir=kb-hong-kong`, handbook+`field_mapping`+`crm_webhook` в `ol_bot_settings`
- Settings per bot: `catalog_source` (`colife_ae` / `colife_hk`), `crm_webhook`, `field_mapping` (в т.ч. `currency`), `handbook_crm`, `handbook_areas`, `scenario_keys` / `skill_keys` / `tool_keys`, `postponed_from_date`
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
  - `/ol-bot/templates/scenarios` / `{name}` — список и страница сценария; `POST /ol-bot/templates/create` (`type=scenario`) создаёт новый ключ
  - `/ol-bot/templates/skills` / `{name}` — навыки; create `type=skill`
  - `/ol-bot/templates/tools` / `{name}` — каталог схем функций; create `type=tool` (схема в БД; handler всё ещё в `tools.js`)
  - каталог ключей per bot: `ol_bot_settings.scenario_keys` / `skill_keys` / `tool_keys` (+ merge активных `ol_bot_template_versions`); без setting — дефолты AE
  - привязки tools: `ol_bot_scope_tools` (`POST /ol-bot/templates/scope-tools`)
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
- `config/ol-bot.js` — search/classify knobs + default `postponedFromDate` (per-bot override: `postponed_from_date`)
- Routing: `hydrateStateFromText` + `ROUTES` / `categories.js`; allowed scenarios from `scenario_keys`
- Apartments via search tools / `ol_bot_apartments` (без JSON dump на диск)
- `field_mapping.currency` → `extras.currency` в ответах search/get_apartment
