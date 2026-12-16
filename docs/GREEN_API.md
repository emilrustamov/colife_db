# GREEN-API × Bitrix24 (дополнительное решение)

> **Не основная цель репозитория.** Адаптер WhatsApp → Контакт-центр / Открытые линии. Не смешивать с DB-sync SPA 144/167/183, Wazzup/ChatApp monitoring, Open Lines Source, OL Bot.

Официальный NestJS-адаптер [green-api/greenapi-integration-bitrix24](https://github.com/green-api/greenapi-integration-bitrix24) лежит в `greenapi-bitrix24/` (без вложенного `.git`, контролируется этим репо).

## URL

| Что | Значение |
|-----|----------|
| Публичный адаптер | `https://green.colifeb24apps.com` |
| URL приложения (локальное B24) | `https://green.colifeb24apps.com` |
| URL установки | `https://green.colifeb24apps.com/oauth/install` |
| Handler CRM SMS/WhatsApp | `https://green.colifeb24apps.com/webhooks/messageservice` |

## Flow

```
WhatsApp ↔ GREEN-API instance
  ↔ greenapi-bitrix24 (Nest, :3000) ↔ nginx green.colifeb24apps.com
  ↔ Bitrix24 Контакт-центр / Открытые линии (входящие + ответы)
  ↔ Bitrix24 CRM: кнопка/вкладка (CRM_*_DETAIL_ACTIVITY + CRM_*_DETAIL_TAB) + messageservice
```

## Runtime

- Код: `/var/www/colife_db/greenapi-bitrix24`
- БД: MariaDB `greenapi_bitrix24` (user `greenapi`, только localhost)
- Supervisor: `colife-greenapi` → `node dist/main`
- Лог: `storage/logs/colife-greenapi.log`
- Nginx: `deploy/nginx-green.colifeb24apps.com.conf.example` → sites-enabled после DNS + certbot

## Env (`greenapi-bitrix24/.env`)

- `DATABASE_URL` — MySQL connection string
- `APP_URL` — `https://green.colifeb24apps.com`
- `BITRIX24_CLIENT_ID` / `BITRIX24_CLIENT_SECRET` — из **локального** приложения на портале (не партнёрка)

Instance ID / API Token Green вводятся в UI Контакт-центра после установки приложения, не в Laravel `.env`.

## Локальное приложение Bitrix24

На тестовом портале (Dubai или ГК): **Разработчикам → Локальное приложение** (серверное):

- Права: Открытые линии, Контакт-центр, Чат и уведомления, CRM, **Служба сообщений (`messageservice`)**, **Встраивание приложений (`placement`)**
- URL приложения / установки — см. таблицу выше
- После сохранения: скопировать client_id/secret в `.env` адаптера → `supervisorctl restart colife-greenapi`
- Открыть приложение / переустановить → Контакт-центр → **GREEN-API WhatsApp** → Instance ID + Token
- После добавления `messageservice` / `placement` снова открыть приложение (bootstrap)

## Писать первым из CRM

1. В карточке сделки/контакта:
   - кнопка **GREEN-API WhatsApp** над таймлайном (рядом с WAZZUP/ChatApp / в **Еще**);
   - вкладка **GREEN-API WhatsApp** в ряду вкладок (как WAZZUP/ChatApp).
2. Выбрать телефон контакта (или ввести вручную) → текст → Отправить.
3. Сообщение уходит в WhatsApp **через открытую линию** (коннектор `greenapi_whatsapp`, линия 242), открывает чат OL и **привязывает его к сделке/контакту в таймлайне** (на линии должен быть CRM=Y).
4. Также доступен провайдер `greenapi_wa` в таймлайне через **Сообщение / SMS/WhatsApp** (без OL).
5. Ответ клиента → та же открытая линия 242.

Handler виджета: `/crm/whatsapp` (`CRM_*_DETAIL_ACTIVITY` + `CRM_*_DETAIL_TAB`). Handler SMS: `/webhooks/messageservice`.

## Команды

```bash
cd /var/www/colife_db/greenapi-bitrix24
npm ci
npx prisma migrate deploy
npm run build
sudo supervisorctl restart colife-greenapi
sudo tail -f /var/www/colife_db/storage/logs/colife-greenapi.log
```

DNS `green.colifeb24apps.com` → этот VPS, затем:

```bash
sudo cp /var/www/colife_db/deploy/nginx-green.colifeb24apps.com.conf.example /etc/nginx/sites-available/green.colifeb24apps.com
# временно listen 80 only для certbot, либо:
sudo certbot --nginx -d green.colifeb24apps.com
sudo ln -sf /etc/nginx/sites-available/green.colifeb24apps.com /etc/nginx/sites-enabled/
sudo nginx -t && sudo systemctl reload nginx
```
