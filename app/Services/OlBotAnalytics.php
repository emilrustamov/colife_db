<?php

namespace App\Services;

use App\Models\OlBotApartment;
use App\Models\OlBotChat;
use Carbon\Carbon;
use Illuminate\Support\Collection;
use Illuminate\Support\Facades\DB;

class OlBotAnalytics
{
    /**
     * Weekly summary rows (Monday start).
     *
     * @return list<array<string, mixed>>
     */
    public function weeklySummary(?int $botId = null, ?Carbon $from = null, ?Carbon $to = null): array
    {
        $from = ($from ?? now()->subWeeks(12)->startOfWeek(Carbon::MONDAY))->startOfDay();
        $to = ($to ?? now()->endOfWeek(Carbon::SUNDAY))->endOfDay();

        /** @var Collection<int, object> $rows */
        $rows = DB::table('ol_bot_chats')
            ->selectRaw('YEARWEEK(started_at, 3) as yw')
            ->selectRaw('DATE(DATE_SUB(DATE(started_at), INTERVAL WEEKDAY(started_at) DAY)) as week_start')
            ->selectRaw('COUNT(*) as chats')
            ->selectRaw('SUM(messages_count) as messages')
            ->selectRaw('AVG(duration_sec) as avg_duration_sec')
            ->selectRaw('AVG(first_response_sec) as avg_first_response_sec')
            ->selectRaw('AVG(avg_response_sec) as avg_response_sec')
            ->selectRaw('AVG(max_response_sec) as avg_max_response_sec')
            ->selectRaw('SUM(escalated) as escalated')
            ->selectRaw('SUM(credits) as credits')
            ->where('is_sandbox', false)
            ->whereNotNull('started_at')
            ->whereBetween('started_at', [$from, $to])
            ->when($botId !== null, fn ($q) => $q->where('bot_id', $botId))
            ->groupBy('yw', 'week_start')
            ->orderByDesc('week_start')
            ->get();

        $buckets = DB::table('ol_bot_chats')
            ->selectRaw('DATE(DATE_SUB(DATE(started_at), INTERVAL WEEKDAY(started_at) DAY)) as week_start')
            ->selectRaw('escalate_bucket')
            ->selectRaw('COUNT(*) as cnt')
            ->where('is_sandbox', false)
            ->where('escalated', 1)
            ->whereNotNull('started_at')
            ->whereBetween('started_at', [$from, $to])
            ->when($botId !== null, fn ($q) => $q->where('bot_id', $botId))
            ->groupBy('week_start', 'escalate_bucket')
            ->get()
            ->groupBy('week_start');

        return $rows->map(function (object $row) use ($buckets) {
            $weekBuckets = $buckets->get($row->week_start, collect());
            $byBucket = [
                'unknown' => 0,
                'user_requested' => 0,
                'rule' => 0,
            ];
            foreach ($weekBuckets as $b) {
                $key = $b->escalate_bucket ?: 'rule';
                if (! array_key_exists($key, $byBucket)) {
                    $key = 'rule';
                }
                $byBucket[$key] += (int) $b->cnt;
            }

            $chats = (int) $row->chats;
            $escalated = (int) $row->escalated;

            return [
                'week_start' => (string) $row->week_start,
                'chats' => $chats,
                'messages' => (int) $row->messages,
                'avg_duration_sec' => $row->avg_duration_sec !== null ? (int) round((float) $row->avg_duration_sec) : null,
                'avg_first_response_sec' => $row->avg_first_response_sec !== null ? (int) round((float) $row->avg_first_response_sec) : null,
                'avg_response_sec' => $row->avg_response_sec !== null ? (int) round((float) $row->avg_response_sec) : null,
                'avg_max_response_sec' => $row->avg_max_response_sec !== null ? (int) round((float) $row->avg_max_response_sec) : null,
                'escalated' => $escalated,
                'escalated_pct' => $chats > 0 ? round($escalated * 100 / $chats, 1) : 0,
                'escalate_unknown' => $byBucket['unknown'],
                'escalate_user_requested' => $byBucket['user_requested'],
                'escalate_rule' => $byBucket['rule'],
                'credits' => round((float) $row->credits, 3),
            ];
        })->all();
    }

    /**
     * Local OL-bot spend for day/week/month window.
     *
     * @return array{chats: int, messages: int, credits: float, from: string, to: string}
     */
    public function localUsage(?int $botId = null, string $period = 'day'): array
    {
        $to = now();
        $from = match ($period) {
            'week' => now()->subDays(6)->startOfDay(),
            'month' => now()->subDays(29)->startOfDay(),
            default => now()->startOfDay(),
        };

        $row = DB::table('ol_bot_chats')
            ->selectRaw('COUNT(*) as chats')
            ->selectRaw('COALESCE(SUM(messages_count), 0) as messages')
            ->selectRaw('COALESCE(SUM(credits), 0) as credits')
            ->where('is_sandbox', false)
            ->whereNotNull('started_at')
            ->whereBetween('started_at', [$from, $to])
            ->when($botId !== null, fn ($q) => $q->where('bot_id', $botId))
            ->first();

        return [
            'chats' => (int) ($row->chats ?? 0),
            'messages' => (int) ($row->messages ?? 0),
            'credits' => round((float) ($row->credits ?? 0), 3),
            'from' => $from->toIso8601String(),
            'to' => $to->toIso8601String(),
        ];
    }

    /**
     * Paginated chat list for analytics table.
     *
     * @return array{data: list<array<string, mixed>>, total: int}
     */
    public function chats(?int $botId = null, int $page = 1, int $perPage = 50, ?string $q = null): array
    {
        $query = OlBotChat::query()
            ->where('is_sandbox', false)
            ->orderByDesc('started_at');
        if ($botId !== null) {
            $query->where('bot_id', $botId);
        }
        if ($q) {
            $query->where(function ($builder) use ($q) {
                $builder->where('chat_id', 'like', '%'.$q.'%')
                    ->orWhere('dialog_id', 'like', '%'.$q.'%')
                    ->orWhere('deal_id', 'like', '%'.$q.'%')
                    ->orWhere('tags', 'like', '%'.$q.'%')
                    ->orWhere('category', 'like', '%'.$q.'%')
                    ->orWhere('escalate_reason', 'like', '%'.$q.'%');
            });
        }
        $total = (clone $query)->count();
        $data = $query->forPage($page, $perPage)->get()->map(function (OlBotChat $chat) {
            return array_merge($chat->toArray(), [
                'deal_url' => $chat->dealUrl(),
                'open_line_url' => $chat->openLineUrl(),
            ]);
        });

        return ['data' => $data->all(), 'total' => $total];
    }

    /**
     * Paginated apartment catalog snapshot for a portal (shared by its bots).
     *
     * @return array{data: list<OlBotApartment>, total: int, synced_at: string|null}
     */
    public function apartments(int $portalId, int $page = 1, int $perPage = 50, ?string $q = null): array
    {
        $query = OlBotApartment::query()
            ->where('portal_id', $portalId)
            ->orderBy('area')
            ->orderBy('title');
        if ($q) {
            $like = '%'.$q.'%';
            $query->where(function ($builder) use ($like) {
                $builder->where('title', 'like', $like)
                    ->orWhere('uid', 'like', $like)
                    ->orWhere('sku', 'like', $like)
                    ->orWhere('unit_number', 'like', $like)
                    ->orWhere('area', 'like', $like)
                    ->orWhere('type', 'like', $like)
                    ->orWhere('category', 'like', $like)
                    ->orWhere('rent_type', 'like', $like);
            });
        }

        $total = (clone $query)->count();
        $data = $query->forPage($page, $perPage)->get([
            'id',
            'portal_id',
            'bot_id',
            'uid',
            'title',
            'sku',
            'unit_number',
            'link',
            'area',
            'type',
            'capacity',
            'available_from',
            'rent_type',
            'category',
            'price_unit',
            'price',
            'price_variants_json',
            'synced_at',
        ]);

        $syncedAt = OlBotApartment::query()->where('portal_id', $portalId)->max('synced_at');

        return [
            'data' => $data->all(),
            'total' => $total,
            'synced_at' => $syncedAt ? (string) $syncedAt : null,
        ];
    }
}
