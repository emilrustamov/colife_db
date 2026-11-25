<?php

namespace App\Jobs;

use App\Exceptions\OlDealNotReadyException;
use App\Exceptions\OlDialogAccessException;
use App\Services\OlDealSource;
use Illuminate\Bus\Queueable;
use Illuminate\Contracts\Queue\ShouldQueue;
use Illuminate\Foundation\Bus\Dispatchable;
use Illuminate\Queue\InteractsWithQueue;
use Illuminate\Queue\SerializesModels;
use Illuminate\Support\Facades\Log;
use Throwable;

class OpenLineMessageJob implements ShouldQueue
{
    use Dispatchable;
    use InteractsWithQueue;
    use Queueable;
    use SerializesModels;

    public int $tries = 6;

    public int $timeout = 60;

    /**
     * Initial delay before first attempt (seconds) — chat→deal link usually ready by then.
     */
    public const INITIAL_DELAY_SECONDS = 60;

    /**
     * Delay between NO_DEAL / Bitrix 5xx retries (seconds).
     */
    public const RETRY_DELAY_SECONDS = 60;

    /**
     * @param  array<string, mixed>  $packet
     */
    public function __construct(
        public string $domain,
        public array $packet
    ) {}

    /**
     * Apply deal SOURCE_ID from Open Lines message text.
     */
    public function handle(OlDealSource $service): void
    {
        try {
            $service->handle($this->domain, $this->packet);
        } catch (OlDialogAccessException $e) {
            Log::channel('bitrix_open_lines')->warning('OL_SOURCE_DIALOG_ACCESS_DENIED', [
                'chat_id' => (int) data_get($this->packet, 'chat.id', 0),
                'message_id' => (int) data_get($this->packet, 'message.id', 0),
                'error' => $e->getMessage(),
            ]);
        } catch (OlDealNotReadyException $e) {
            $this->retryOrGiveUp('OL_SOURCE_NO_DEAL', $e);
        } catch (Throwable $e) {
            if (! str_contains($e->getMessage(), 'INTERNAL_SERVER_ERROR')
                && ! preg_match('/status code 5\d\d\b/', $e->getMessage())) {
                throw $e;
            }

            $this->retryOrGiveUp('OL_SOURCE_BITRIX', $e, true);
        }
    }

    /**
     * Log permanent failures without retrying forever.
     */
    public function failed(?Throwable $exception): void
    {
        Log::channel('bitrix_open_lines')->error('OL_SOURCE_JOB_FAILED', [
            'domain' => $this->domain,
            'chat_id' => (int) data_get($this->packet, 'chat.id', 0),
            'message_id' => (int) data_get($this->packet, 'message.id', 0),
            'error' => $exception?->getMessage(),
        ]);
    }

    /**
     * Release for another attempt or log give-up (and rethrow when needed).
     */
    private function retryOrGiveUp(string $marker, Throwable $e, bool $rethrowWhenDone = false): void
    {
        $chatId = (int) data_get($this->packet, 'chat.id', 0);

        if ($this->attempts() < $this->tries) {
            Log::channel('bitrix_open_lines')->info($marker.'_RETRY', [
                'chat_id' => $chatId,
                'attempt' => $this->attempts(),
                'release_in' => self::RETRY_DELAY_SECONDS,
                'error' => $e->getMessage(),
            ]);
            $this->release(self::RETRY_DELAY_SECONDS);

            return;
        }

        Log::channel('bitrix_open_lines')->warning($marker.'_GAVE_UP', [
            'chat_id' => $chatId,
            'attempts' => $this->attempts(),
            'error' => $e->getMessage(),
        ]);

        if ($rethrowWhenDone) {
            throw $e;
        }
    }
}
