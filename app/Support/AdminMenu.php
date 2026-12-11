<?php

namespace App\Support;

use App\Http\Controllers\DirectoryController;
use Illuminate\Contracts\Auth\Authenticatable;

class AdminMenu
{
    /**
     * Sidebar menu for authenticated users (directories + OL Bot links).
     *
     * @return list<array<string, mixed>>
     */
    public static function forUser(?Authenticatable $user): array
    {
        if ($user === null) {
            return [];
        }

        $items = [];

        foreach (DirectoryController::definitions() as $key => $config) {
            if (! self::mayViewDirectory($user, $key)) {
                continue;
            }

            $items[] = [
                'key' => $config['key'],
                'title' => $config['title'],
                'icon' => $config['icon'] ?? null,
            ];
        }

        $olChildren = [];
        foreach (self::olBotChildItems() as $item) {
            if (! $user->can($item['permission'])) {
                continue;
            }

            $olChildren[] = [
                'key' => $item['key'],
                'title' => $item['title'],
                'icon' => $item['icon'] ?? null,
                'href' => $item['href'],
            ];
        }

        if ($olChildren !== []) {
            $items[] = [
                'key' => 'ol-bot',
                'title' => 'OL Bot',
                'icon' => '🤖',
                'href' => $olChildren[0]['href'],
            ];

            foreach ($olChildren as $child) {
                $items[] = $child;
            }
        }

        return $items;
    }

    /**
     * First reachable admin URL for the user (directories or OL Bot).
     */
    public static function homeUrl(?Authenticatable $user): string
    {
        $menu = self::forUser($user);

        if ($menu === []) {
            return route('login');
        }

        $first = $menu[0];

        if (! empty($first['href']) && is_string($first['href'])) {
            return $first['href'];
        }

        return route('directories.page', ['directory' => $first['key']]);
    }

    /**
     * Nested OL Bot pages (shown under single OL Bot parent in sidebar).
     *
     * @return list<array{key: string, title: string, icon: string, href: string, permission: string}>
     */
    public static function olBotChildItems(): array
    {
        return [
            [
                'key' => 'ol-bot-analytics',
                'title' => 'Analytics',
                'icon' => '📊',
                'href' => '/ol-bot/analytics',
                'permission' => 'ol-bot.analytics',
            ],
            [
                'key' => 'ol-bot-weekly',
                'title' => 'Weekly',
                'icon' => '📅',
                'href' => '/ol-bot/analytics?tab=weekly',
                'permission' => 'ol-bot.analytics',
            ],
            [
                'key' => 'ol-bot-catalog',
                'title' => 'Catalog',
                'icon' => '🏠',
                'href' => '/ol-bot/analytics?tab=catalog',
                'permission' => 'ol-bot.catalog',
            ],
            [
                'key' => 'ol-bot-quota',
                'title' => 'AI quota',
                'icon' => '⚡',
                'href' => '/ol-bot/analytics?tab=quota',
                'permission' => 'ol-bot.analytics',
            ],
            [
                'key' => 'ol-bot-templates',
                'title' => 'Templates',
                'icon' => '🤖',
                'href' => '/ol-bot/templates',
                'permission' => 'ol-bot.templates',
            ],
            [
                'key' => 'ol-bot-bots',
                'title' => 'Bots',
                'icon' => '🧩',
                'href' => '/ol-bot/bots',
                'permission' => 'ol-bot.templates',
            ],
            [
                'key' => 'ol-bot-sandbox',
                'title' => 'Sandbox',
                'icon' => '🧪',
                'href' => '/ol-bot/sandbox',
                'permission' => 'ol-bot.templates',
            ],
        ];
    }

    /**
     * @return list<array{key: string, title: string, icon: string, href: string, permission: string}>
     */
    public static function olBotItems(): array
    {
        return self::olBotChildItems();
    }

    /**
     * @return list<string>
     */
    public static function olBotPermissionNames(): array
    {
        $names = array_map(
            static fn (array $item): string => $item['permission'],
            self::olBotChildItems(),
        );
        $names[] = 'ol-bot.templates.edit';

        return array_values(array_unique($names));
    }

    /**
     * @param  Authenticatable  $user
     */
    private static function mayViewDirectory(Authenticatable $user, string $directoryKey): bool
    {
        return $user->can('directory.'.$directoryKey);
    }
}
