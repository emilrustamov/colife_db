<?php

namespace App\Http\Controllers\OlBot;

use App\Http\Controllers\Controller;
use App\Services\OlBotSandboxHistory;
use App\Support\OlBotContext;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Http;
use Inertia\Inertia;
use Inertia\Response;
use Throwable;

class SandboxController extends Controller
{
    public function __construct(
        private readonly OlBotSandboxHistory $history,
    ) {}

    /**
     * Interactive safe sandbox chat UI.
     */
    public function index(Request $request): Response
    {
        $bot = OlBotContext::current($request);

        return Inertia::render('OlBot/Sandbox', [
            'currentBot' => $bot->toSwitcherArray(),
            'bots' => OlBotContext::switcherList(),
            'sessions' => $this->history->listSessions($bot),
        ]);
    }

    /**
     * List saved sandbox sessions for the current bot.
     */
    public function sessions(Request $request): JsonResponse
    {
        $bot = OlBotContext::current($request);

        return response()->json([
            'ok' => true,
            'sessions' => $this->history->listSessions($bot),
        ]);
    }

    /**
     * Load one sandbox session transcript.
     */
    public function showSession(Request $request, string $sessionId): JsonResponse
    {
        $bot = OlBotContext::current($request);

        if (! preg_match('/^[A-Za-z0-9._:-]{1,120}$/', $sessionId)) {
            return response()->json(['ok' => false, 'error' => 'invalid_session'], 422);
        }

        return response()->json([
            'ok' => true,
            ...$this->history->loadSession($bot, $sessionId),
        ]);
    }

    /**
     * Proxy one sandbox turn to the Node OL bot runtime.
     */
    public function turn(Request $request): JsonResponse
    {
        $bot = OlBotContext::current($request);
        $data = $request->validate([
            'sessionId' => ['required', 'string', 'max:128'],
            'text' => ['required', 'string', 'max:5000'],
            'debounce' => ['sometimes', 'boolean'],
        ]);

        return $this->proxy($bot->slug, '/sandbox/turn', [
            'bot' => $bot->slug,
            'sessionId' => $data['sessionId'],
            'text' => $data['text'],
            'debounce' => array_key_exists('debounce', $data) ? (bool) $data['debounce'] : true,
        ]);
    }

    /**
     * Pull completed sandbox turns after debounce flush.
     */
    public function pull(Request $request): JsonResponse
    {
        $bot = OlBotContext::current($request);
        $data = $request->validate([
            'sessionId' => ['required', 'string', 'max:128'],
        ]);

        return $this->proxy($bot->slug, '/sandbox/pull', [
            'bot' => $bot->slug,
            'sessionId' => $data['sessionId'],
        ], 30);
    }

    /**
     * Force flush sandbox debounce now (skip remaining countdown).
     */
    public function flush(Request $request): JsonResponse
    {
        $bot = OlBotContext::current($request);
        $data = $request->validate([
            'sessionId' => ['required', 'string', 'max:128'],
        ]);

        return $this->proxy($bot->slug, '/sandbox/flush', [
            'bot' => $bot->slug,
            'sessionId' => $data['sessionId'],
        ], max(60, (int) config('ol_bot.sandbox_timeout', 600)));
    }

    /**
     * Reset sandbox dialog state for the current bot/session.
     */
    public function reset(Request $request): JsonResponse
    {
        $bot = OlBotContext::current($request);
        $data = $request->validate([
            'sessionId' => ['required', 'string', 'max:128'],
        ]);

        return $this->proxy($bot->slug, '/sandbox/reset', [
            'bot' => $bot->slug,
            'sessionId' => $data['sessionId'],
        ]);
    }

    /**
     * @param  array<string, mixed>  $payload
     */
    private function proxy(string $botSlug, string $path, array $payload, ?int $timeoutSec = null): JsonResponse
    {
        $base = rtrim((string) config('ol_bot.sandbox_url'), '/');
        $token = (string) config('ol_bot.sandbox_token');
        if ($base === '' || $token === '') {
            return response()->json([
                'ok' => false,
                'error' => 'sandbox_not_configured',
                'bot' => $botSlug,
            ], 503);
        }

        try {
            $timeout = $timeoutSec ?? max(60, (int) config('ol_bot.sandbox_timeout', 600));
            $response = Http::withHeaders([
                'X-Sandbox-Token' => $token,
                'Accept' => 'application/json',
            ])->timeout($timeout)->connectTimeout(15)->post($base.$path, $payload);

            $body = $response->json();
            if (! is_array($body)) {
                $body = ['ok' => false, 'error' => 'invalid_response', 'raw' => $response->body()];
            }

            return response()->json($body, $response->status() >= 400 ? $response->status() : 200);
        } catch (Throwable $e) {
            return response()->json([
                'ok' => false,
                'error' => 'sandbox_unreachable',
                'message' => $e->getMessage(),
                'bot' => $botSlug,
            ], 502);
        }
    }
}
