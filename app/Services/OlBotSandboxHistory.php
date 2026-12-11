<?php

namespace App\Services;

use App\Models\OlBotBot;
use App\Models\OlBotChat;
use App\Models\OlBotMessage;
use Illuminate\Support\Collection;

class OlBotSandboxHistory
{
    /**
     * Build Bitrix-independent sandbox chat_id for a session.
     */
    public function chatId(string $sessionId): string
    {
        return 'sandbox-'.$sessionId;
    }

    /**
     * Recent sandbox sessions for the bot (newest first).
     *
     * @return list<array{session_id: string, chat_id: string, started_at: string|null, messages_count: int, preview: string}>
     */
    public function listSessions(OlBotBot $bot, int $limit = 40): array
    {
        /** @var Collection<int, OlBotChat> $chats */
        $chats = OlBotChat::query()
            ->where('bot_id', $bot->id)
            ->where('is_sandbox', true)
            ->orderByDesc('started_at')
            ->orderByDesc('id')
            ->limit($limit)
            ->get(['chat_id', 'dialog_id', 'started_at', 'messages_count']);

        if ($chats->isEmpty()) {
            return [];
        }

        $chatIds = $chats->pluck('chat_id')->all();
        $previews = OlBotMessage::query()
            ->whereIn('chat_id', $chatIds)
            ->where('role', 'user')
            ->orderBy('id')
            ->get(['chat_id', 'body'])
            ->groupBy('chat_id')
            ->map(fn (Collection $rows) => trim((string) ($rows->first()?->body ?? '')));

        return $chats->map(function (OlBotChat $chat) use ($previews) {
            $sessionId = $this->sessionIdFromChatId((string) $chat->chat_id);

            return [
                'session_id' => $sessionId,
                'chat_id' => (string) $chat->chat_id,
                'started_at' => $chat->started_at?->toIso8601String(),
                'messages_count' => (int) $chat->messages_count,
                'preview' => mb_substr((string) ($previews->get($chat->chat_id) ?? ''), 0, 80),
            ];
        })->all();
    }

    /**
     * Load sandbox transcript for UI.
     *
     * @return array{session_id: string, chat_id: string, messages: list<array{id: string, role: string, body: string, meta: mixed, response_sec: int|null}>}
     */
    public function loadSession(OlBotBot $bot, string $sessionId): array
    {
        $sessionId = trim($sessionId);
        $chatId = $this->chatId($sessionId);
        $chat = OlBotChat::query()
            ->where('bot_id', $bot->id)
            ->where('is_sandbox', true)
            ->where('chat_id', $chatId)
            ->firstOrFail();

        $messages = OlBotMessage::query()
            ->where('chat_id', $chat->chat_id)
            ->orderBy('id')
            ->get()
            ->map(function (OlBotMessage $message) {
                return [
                    'id' => 'm-'.$message->id,
                    'role' => (string) $message->role,
                    'body' => (string) ($message->body ?? ''),
                    'meta' => $message->meta_json,
                    'response_sec' => $message->response_sec !== null ? (int) $message->response_sec : null,
                ];
            })
            ->all();

        return [
            'session_id' => $sessionId,
            'chat_id' => (string) $chat->chat_id,
            'messages' => $messages,
        ];
    }

    /**
     * @param  string  $chatId
     */
    private function sessionIdFromChatId(string $chatId): string
    {
        return str_starts_with($chatId, 'sandbox-') ? substr($chatId, strlen('sandbox-')) : $chatId;
    }
}
