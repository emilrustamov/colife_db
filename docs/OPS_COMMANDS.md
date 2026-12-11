# Ручные OPS-команды

После `git pull` / смены PHP-кода: `bash deploy/release.sh` (migrate + `horizon:terminate`) либо вручную `php artisan horizon:terminate`. Иначе Horizon продолжает старый код в памяти.

Horizon UI: `/horizon` (superadmin или роль `admin`). Очереди Redis: `default` (OL/install/leads), `bp-pauses` (delay пауз), `disk` (SyncDiskJob до 1ч).

Redis UI: `/redis-ui/` (Redis Commander, basic auth; процесс `redis-commander` в supervisor, только `127.0.0.1:8082`).

Бэкап БД (spatie/laravel-backup): по расписанию `01:15` Europe/Moscow (`backup:run --only-db`), очистка в `01:00`. Вручную: `php artisan backup:run --only-db`. Файлы: `storage/app/backups/`.

Команды ниже **не** в `routes/console.php`. Запускаются вручную при обслуживании.

| Команда | Назначение |
|---------|------------|
| `timeline:backfill-*` | Дозаполнение timeline/activity из Bitrix |
| `timeline:cleanup-*` | Очистка старых timeline-записей |
| `bitrix:cleanup-old-rent-folders` | Удаление устаревших rent-папок на диске |
| `bitrix:ensure-repair-folders` | Создание repair-папок апартаментов |
| `bitrix:sync-repair-disk` | Точечная синхронизация repair disk |
| `bitrix:sync-disk` | Полный pull диска (обычно event-driven через `/api/disk/*`); `--dry-run` — сверка Bitrix ↔ local без записи |
| `telegram:setup` | Разовая настройка webhook бота |
| `alma-bridge:upsert` | Ручной upsert сущности Bridge |
| `bitrix:sync-spa {entity}` | Общий SPA-sync (`apartments`, `units`, `apartment-ownerships`, `unit-stays`); старые `bitrix:sync-*` — aliases |
| `prices:calculate` | Пересчёт `price_monthly_reports` (обычно в schedule после `bitrix:sync-unit-stays`; вручную после сверки / cutover) |

## Prices

Cutover выполнен: nginx/`prices:calculate` на colife_db, `/var/www/prices` удалён, домен `prices.colifeb24apps.com`. См. [PRICES.md](PRICES.md).

## Identifiers

- Core tables (`apartments`, `units`, `contacts`, …): local UUID `id` + `bitrix_id`.
- Snapshots / balances: raw Bitrix ids (`bitrix_units_snapshot.apart_id`, `client_balances.apartment_bitrix_id`). Не джойнить к `apartments.id`.
- Reference directories `buildings`, `metro_stations`, `apartment_types` (+ contacts/pipelines/stages/utilities/disk/landlord sheets): tenant-колонка `portal_id` (бэкфилл AE); **static/manual** для buildings/metro/types (нет scheduled sync writer); правятся через Directory / seed.

## SPA_PROFILE_ITEM_FAILED

WARNING при sync unit / ownership / stay: пустая связь в Bitrix или родитель ещё не в локальной БД. Срез id: `storage/logs/ops-spa-profile-failed-2026-11-20_23.txt`.

1. Сначала `bitrix:sync-spa apartments`, потом `units` / `apartment-ownerships` / `unit-stays`.
2. В карточке Bitrix заполнить UF-ссылку на apartment/unit (`link is empty`).
3. `not found locally` — сначала дотянуть родителя, потом дочерний sync.
4. Не глушить WARNING в коде: это дыры в данных.
