<?php

return [
    'enabled' => filter_var(env('ALMA_BRIDGE_ENABLED', false), FILTER_VALIDATE_BOOL),
    // Ingress key for /api/alma-bridge/* (X-Api-Key / Postman {{colifeApiKey}}).
    // Not Alma External ALMA_API_KEY and not CLIENT_BALANCE_API_KEY.
    'api_key' => env('COLIFE_API_KEY'),
    'default_project' => env('PROJECT_DEFAULT_NAME', 'Dubai'),
    'locale' => env('ALMA_BRIDGE_LOCALE', 'ru'),
    'events' => [
        'deal_add' => env('BITRIX_EVENT_DEAL_ADD', 'ONCRMDEALADD'),
        'deal_update' => env('BITRIX_EVENT_DEAL_UPDATE', 'ONCRMDEALUPDATE'),
        'contact_update' => env('BITRIX_EVENT_CONTACT_UPDATE', 'ONCRMCONTACTUPDATE'),
    ],
    'projects' => [
        'Dubai' => [
            'id' => (int) env('PROJECT_DUBAI_ID', 1),
            'name' => env('PROJECT_DUBAI_NAME', 'Dubai'),
            'domain' => env('PROJECT_DUBAI_DOMAIN'),
            'locale' => env('PROJECT_DUBAI_LOCALE', 'ru'),
            'webhook_url' => env('PROJECT_DUBAI_WEBHOOK_URL'),
            'webhook_outgoing_url' => env('PROJECT_DUBAI_WEBHOOK_OUTGOING_URL'),
            'webhook_token' => env('PROJECT_DUBAI_WEBHOOK_TOKEN'),
            'pages' => [
                'apartment' => env('PROJECT_DUBAI_PAGE_APARTMENT', 'apartments/apartments'),
                'unit' => env('PROJECT_DUBAI_PAGE_UNIT', 'units/ddlqfr'),
            ],
        ],
        'HongKong' => [
            'id' => (int) env('PROJECT_HONGKONG_ID', 2),
            'name' => env('PROJECT_HONGKONG_NAME', 'HongKong'),
            'domain' => env('PROJECT_HONGKONG_DOMAIN'),
            'locale' => env('PROJECT_HONGKONG_LOCALE', 'en'),
            'webhook_url' => env('PROJECT_HONGKONG_WEBHOOK_URL'),
            'webhook_outgoing_url' => env('PROJECT_HONGKONG_WEBHOOK_OUTGOING_URL'),
            'webhook_token' => env('PROJECT_HONGKONG_WEBHOOK_TOKEN'),
            'pages' => [
                'apartment' => env('PROJECT_HONGKONG_PAGE_APARTMENT'),
                'unit' => env('PROJECT_HONGKONG_PAGE_UNIT'),
            ],
        ],
    ],
    'mappings' => require __DIR__.'/alma_bridge_mappings.php',
];
