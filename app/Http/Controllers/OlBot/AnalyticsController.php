<?php

namespace App\Http\Controllers\OlBot;

use App\Http\Controllers\Controller;
use App\Models\OlBotApartment;
use App\Models\OlBotChat;
use App\Models\OlBotMessage;
use App\Services\OlBotAlaioQuota;
use App\Services\OlBotAnalytics;
use App\Support\OlBotContext;
use Illuminate\Http\Request;
use Inertia\Inertia;
use Inertia\Response;

class AnalyticsController extends Controller
{
    /**
     * Chats / weekly / catalog / quota tabs.
     */
    public function index(Request $request, OlBotAnalytics $analytics, OlBotAlaioQuota $alaioQuota): Response
    {
        $bot = OlBotContext::current($request);
        $tab = $request->string('tab')->toString() ?: 'chats';
        if (! in_array($tab, ['chats', 'weekly', 'catalog', 'quota'], true)) {
            $tab = 'chats';
        }

        $page = max(1, (int) $request->input('page', 1));
        $q = $request->string('q')->toString() ?: null;
        $period = $request->string('period')->toString() ?: 'day';
        if (! in_array($period, ['day', 'week', 'month'], true)) {
            $period = 'day';
        }

        $chats = ['data' => [], 'total' => 0];
        $weekly = [];
        $apartments = ['data' => [], 'total' => 0, 'synced_at' => null];
        $quotaReport = null;
        $localUsage = null;

        if ($tab === 'chats') {
            $chats = $analytics->chats((int) $bot->id, $page, 50, $q);
        } elseif ($tab === 'weekly') {
            $weekly = $analytics->weeklySummary((int) $bot->id);
        } elseif ($tab === 'catalog') {
            $apartments = $analytics->apartments((int) $bot->portal_id, $page, 50, $q);
        } else {
            $quotaReport = $alaioQuota->report((int) $bot->id, $period);
            $localUsage = $analytics->localUsage((int) $bot->id, $period);
        }

        return Inertia::render('OlBot/Analytics', [
            'tab' => $tab,
            'q' => $q,
            'page' => $page,
            'period' => $period,
            'chats' => $chats['data'],
            'total' => $chats['total'],
            'weekly' => $weekly,
            'apartments' => $apartments['data'],
            'apartmentsTotal' => $apartments['total'],
            'catalogSyncedAt' => $apartments['synced_at'],
            'catalogCount' => OlBotApartment::query()->where('portal_id', $bot->portal_id)->count(),
            'quotaReport' => $quotaReport,
            'localUsage' => $localUsage,
            'currentBot' => $bot->toSwitcherArray(),
            'bots' => OlBotContext::switcherList(),
        ]);
    }

    /**
     * Single chat transcript.
     */
    public function show(Request $request, string $chatId): Response
    {
        $bot = OlBotContext::current($request);
        $chat = OlBotChat::query()
            ->where('chat_id', $chatId)
            ->where('bot_id', $bot->id)
            ->where('is_sandbox', false)
            ->firstOrFail();
        $messages = OlBotMessage::query()
            ->where('chat_id', $chatId)
            ->orderBy('id')
            ->get();

        return Inertia::render('OlBot/ChatShow', [
            'chat' => array_merge($chat->toArray(), [
                'deal_url' => $chat->dealUrl(),
                'open_line_url' => $chat->openLineUrl(),
            ]),
            'messages' => $messages,
            'currentBot' => $bot->toSwitcherArray(),
            'bots' => OlBotContext::switcherList(),
        ]);
    }
}
