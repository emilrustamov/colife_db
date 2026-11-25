# Alma Bridge (дополнительный модуль)

> **Не основная цель репозитория.** Перенос bridge Bitrix24 → Alma External API из `/var/www/alma` в Laravel.  
> Узкий модуль кэша клиентов — отдельно: [ALMA.md](ALMA.md).  
> DB-sync SPA (`/api/webhooks/bitrix`) — другой контур, не смешивать.

## Статус

| Этап | Статус |
|------|--------|
| A. Архитектура + аудит | сделано |
| B. Код в Laravel | сделано |
| C. Cutover | **включено 2026-11-18** — `ALMA_BRIDGE_ENABLED=true`; nginx `alma.colifeb24apps.com` / `.ru` → Laravel webhook; `/var/www/alma` **пока не удаляем** (`/Api/*` ещё с legacy) |

Handler Bitrix может оставаться `https://alma.colifeb24apps.com/index.php` (и `.ru`) — nginx проксирует в `POST /api/webhooks/bitrix/alma`. Альтернатива напрямую: `https://db.colifeb24apps.com/api/webhooks/bitrix/alma`.

## Flow

```
Bitrix webhook → POST /api/webhooks/bitrix/alma
  → ProjectResolver → WebhookDispatcher
  → ApartmentService / UnitService / TenantContractService /
    LandlordContractService / ContactService

REST (`X-Api-Key: <COLIFE_API_KEY>` / Postman `{{colifeApiKey}}`), resource controllers:
  POST   /api/alma-bridge/contracts              — create
  PATCH  /api/alma-bridge/contracts/{bitrixId}   — update
  POST   /api/alma-bridge/contracts/upsert
  POST   /api/alma-bridge/apartments/upsert
  POST   /api/alma-bridge/units/upsert
  POST   /api/alma-bridge/landlord-contracts
  PATCH  /api/alma-bridge/landlord-contracts/{bitrixId}
  POST   /api/alma-bridge/landlord-contracts/upsert
  POST   /api/alma-bridge/blocking/apply
  POST   /api/alma-bridge/termination/apply

Не путать с `ALMA_API_KEY` (ключ Alma External API) и `CLIENT_BALANCE_API_KEY` (другие `/api/*`).  
Postman: header `X-Api-Key` = `{{colifeApiKey}}` (= `COLIFE_API_KEY` в `.env`).

artisan alma-bridge:upsert {type} {id} [--project=] [--create] [--update]
```

Локальных Eloquent-моделей нет: сущность = Bitrix id + Alma External API.

При `ALMA_BRIDGE_ENABLED=false`: webhook отвечает `skipped`, REST → `503`, artisan no-op/skip.

## Env

- `ALMA_BRIDGE_ENABLED` (по умолчанию `false`)
- `ALMA_API_URL` / `ALMA_API_KEY` / `ALMA_API_TIMEOUT` (уже были)
- `ALMA_WEB_URL` — ссылки в timeline-комментариях Bitrix
- `PROJECT_DEFAULT_NAME`
- `PROJECT_DUBAI_*` / `PROJECT_HONGKONG_*` — domain, webhook URLs, **отдельный** `PROJECT_*_WEBHOOK_TOKEN` на каждый проект (токены не общие)

Маппинги полей: `config/alma_bridge_mappings.php` (из legacy `ProjectMapping`).  
Проекты/флаг: `config/alma_bridge.php`.

## Файлы

| Путь | Роль |
|------|------|
| `app/Services/AlmaBridge/*Service` | Domain: `create` / `update` / `upsert` / `apply` |
| `app/Services/AlmaBridge/WebhookDispatcher.php` | Роутинг webhook → service |
| `app/Services/AlmaApi.php` | HTTP Alma (clients + realty create/update/archive) |
| `app/Http/Controllers/Api/AlmaBridge/WebhookController.php` | Webhook |
| `app/Http/Controllers/Api/AlmaBridge/*Controller.php` | REST по ресурсам |
| `app/Console/Commands/AlmaBridgeUpsertCmd.php` | artisan |
| `storage/logs/alma_bridge-*.log` | канал `alma_bridge` |

## Parity checklist (до cutover)

Сверка с `/var/www/alma` от 2026-11-16. Отмечать при ручном смоуке.

### Перенесено в код

- [x] HK mappings: `apartment_number`, `unit.number`, passport/id_scan, `email=null`, property/contract types, `archive_stage_ids=['1025']`
- [x] Apartment full payload (parking/baths/bedrooms/pool/keybox/lock/subway/`additional_external_id`)
- [x] Unarchive unit on update (`is_archived → false`)
- [x] Unarchive building / `archiveBuildingIfEmpty` при archive apt
- [x] Webhook `skip_if_integration_update` для apt + tenant + LL
- [x] Timeline: apt created + sync error comments (пересечение дат / invalid period)
- [x] Room name-conflict recovery (`already exists` → patch)
- [x] Dubai unit webhook ignore; HK unit webhook + rent_type=`rooms` check
- [x] `TerminationService::applyForApartment` после sync apt (`date_of_refused`)

### Перед включением флага

- [ ] `ALMA_WEB_URL` / `PROJECT_*_WEBHOOK_*` / `PROJECT_*_WEBHOOK_TOKEN` в `.env` Laravel
- [ ] `config:clear` после правок env
- [ ] Смоук Dubai: apartment upsert (create + update archived) / rooms cascade / tenant contract / LL / blocking
- [ ] Смоук HongKong: apartment / unit webhook / tenant contract types `1277`/`1279`
- [ ] Проверить, что error-comment в timeline не зацикливает webhook (echo-skip)
- [ ] Ownership `external_id`: Bridge не патчит clients из contacts-модуля одновременно

### Cutover (этап C)

1. `ALMA_BRIDGE_ENABLED=true`, `config:clear`
2. Переключить Bitrix handlers на `https://db.colifeb24apps.com/api/webhooks/bitrix/alma` (или nginx `alma.*` → Laravel)
3. Смоук: apartment / contract / LL / blocking
4. Остановить cron `/var/www/alma`, архивировать каталог
5. После стабилизации — не править логику параллельно в `/var/www/alma`

## Ownership Alma client `external_id`

| Модуль | Право записи |
|--------|----------------|
| [ALMA.md](ALMA.md) / `AlmaContactService` | PATCH `external_id` по email (`POST /api/alma/contacts/external-id`) |
| Alma Bridge (`TenantContractService` / `LandlordContractService`) | только `createClient` во время контрактов, с lock `alma-bridge:create-client:{id}` |

`CACHE_STORE` в production — только `redis` (не `file`): иначе `Cache::lock` под php-fpm даёт `fopen` / `Permission denied`. Откат на file ловит `telegram:health` → `CacheStoreHealth`.

Bridge **не** патчит `external_id` клиентов из contacts-кэша. Cutover checklist: убедиться, что handlers не вызывают оба write-path на один и тот же контакт одновременно.

## Auth webhook

`POST /api/webhooks/bitrix/alma`: сначала `auth.domain` → проект (`Dubai` / `HongKong`), затем **обязательный** токен только этого проекта (`PROJECT_DUBAI_WEBHOOK_TOKEN` / `PROJECT_HONGKONG_WEBHOOK_TOKEN`) — из body/`auth.application_token` или заголовка `X-Alma-Bridge-Token`. Пустой project token → reject (fail closed). Общего токена на оба портала нет. Deal-события без handler → `422`. REST `project` — только `Dubai` \| `HongKong`.

## Ops: частые ERROR в логе (не глотать в коде)

Канал `alma_bridge` → `storage/logs/alma_bridge-*.log`. Срез 20–23.11: `storage/logs/ops-alma-bridge-2026-11-20_23.txt`.

| Ошибка Alma | Что делать |
|---|---|
| `Contract is already archived` | Не слать update из B24 / разархивировать в Alma |
| `Apartment not found in Alma` | Создать/связать realty с нужным `external_id` |
| `sales_contract_date` / `email` / `last_name` required | Дозаполнить поля в Bitrix до вебхука |
| `Client with received email already exists` | Дубль клиента в Alma — сверить email / `external_id` |
| unit intersections / archive edit forbidden | Бизнес-состояние в Alma, править данные |

Кодом не маскировать 400: чинить источник в B24/Alma.

## Безопасность (legacy)

Публичный `config.env` / `.git` / логи на `alma.colifeb24apps.com` закрыты в nginx. Ключи, которые светились, нужно **ротировать**. Новые REST — только с `X-Api-Key`.
