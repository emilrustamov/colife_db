<?php

namespace App\Http\Controllers\OlBot;

use App\Http\Controllers\Controller;
use App\Models\OlBotBot;
use App\Models\OlBotSetting;
use App\Models\Portal;
use App\Support\OlBotCatalogDefaults;
use App\Support\OlBotContext;
use Illuminate\Http\RedirectResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Str;
use Illuminate\Validation\Rule;
use Inertia\Inertia;
use Inertia\Response;

class BotController extends Controller
{
    /**
     * List registered OL bots.
     */
    public function index(Request $request): Response
    {
        $current = OlBotContext::current($request);

        return Inertia::render('OlBot/Bots/Index', [
            'bots' => OlBotContext::switcherList(),
            'currentBot' => $current->toSwitcherArray(),
        ]);
    }

    /**
     * Switch active bot in session.
     */
    public function select(Request $request): RedirectResponse
    {
        $data = $request->validate([
            'slug' => ['required', 'string', 'max:64'],
        ]);
        $bot = OlBotBot::findBySlug($data['slug']);
        if (! $bot) {
            return redirect()->back()->with('status', 'Bot not found');
        }
        OlBotContext::select($request, $bot);

        $redirect = (string) $request->input('redirect', route('ol-bot.bots'));

        return redirect()->to($redirect)->with('status', 'Bot: '.$bot->name);
    }

    /**
     * Register a new Bitrix bot (empty templates until saved in admin).
     */
    public function store(Request $request): RedirectResponse
    {
        $data = $request->validate([
            'name' => ['required', 'string', 'max:128'],
            'slug' => ['nullable', 'string', 'max:64', 'alpha_dash', Rule::unique('ol_bot_bots', 'slug')],
            'bitrix_bot_id' => ['required', 'string', 'max:32', Rule::unique('ol_bot_bots', 'bitrix_bot_id')],
            'openline_id' => ['nullable', 'string', 'max:32'],
            'portal_code' => ['required', 'string', Rule::in(['ae', 'hk', 'tr'])],
            'enabled' => ['sometimes', 'boolean'],
            'crm_enabled' => ['sometimes', 'boolean'],
        ]);

        $slug = trim((string) ($data['slug'] ?? ''));
        if ($slug === '') {
            $slug = Str::slug($data['name']);
        }
        if ($slug === '') {
            $slug = 'bot-'.Str::lower(Str::random(6));
        }
        if (OlBotBot::findBySlug($slug)) {
            $slug = $slug.'-'.Str::lower(Str::random(4));
        }

        $bot = OlBotBot::query()->create([
            'portal_id' => Portal::idByCode($data['portal_code']),
            'slug' => $slug,
            'name' => $data['name'],
            'bitrix_bot_id' => $data['bitrix_bot_id'],
            'openline_id' => $data['openline_id'] ?? null,
            'enabled' => (bool) ($data['enabled'] ?? true),
            'crm_enabled' => (bool) ($data['crm_enabled'] ?? false),
        ]);

        $botId = (int) $bot->id;
        OlBotSetting::setValue(
            $botId,
            'ai_model',
            (string) config('ol_bot.ai_model', 'bitrix/bitrixgpt-5.5-thinking'),
        );
        OlBotSetting::setValue($botId, 'scenario_keys', json_encode(OlBotCatalogDefaults::SCENARIOS));
        OlBotSetting::setValue($botId, 'skill_keys', json_encode(OlBotCatalogDefaults::SKILLS));
        OlBotSetting::setValue($botId, 'tool_keys', json_encode(OlBotCatalogDefaults::TOOLS));
        OlBotSetting::setValue(
            $botId,
            'postponed_from_date',
            (string) config('ol_bot.postponed_from_date', '2026-12-10'),
        );
        OlBotContext::select($request, $bot);

        return redirect()
            ->route('ol-bot.bots')
            ->with('status', 'Bot created: '.$bot->name);
    }

    /**
     * Update bot registration fields.
     */
    public function update(Request $request, OlBotBot $bot): RedirectResponse
    {
        $data = $request->validate([
            'name' => ['required', 'string', 'max:128'],
            'bitrix_bot_id' => ['required', 'string', 'max:32', Rule::unique('ol_bot_bots', 'bitrix_bot_id')->ignore($bot->id)],
            'openline_id' => ['nullable', 'string', 'max:32'],
            'enabled' => ['sometimes', 'boolean'],
            'crm_enabled' => ['sometimes', 'boolean'],
        ]);

        $bot->update([
            'name' => $data['name'],
            'bitrix_bot_id' => $data['bitrix_bot_id'],
            'openline_id' => $data['openline_id'] ?? null,
            'enabled' => (bool) ($data['enabled'] ?? $bot->enabled),
            'crm_enabled' => (bool) ($data['crm_enabled'] ?? $bot->crm_enabled),
        ]);

        return redirect()
            ->route('ol-bot.bots')
            ->with('status', 'Bot updated: '.$bot->name);
    }
}
