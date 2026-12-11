<?php

namespace App\Console\Commands;

use App\Jobs\SyncDiskJob;
use App\Services\CollectFailureAlert;
use App\Services\DiskSync;
use Illuminate\Console\Command;
use Illuminate\Support\Facades\Log;
use Throwable;

class SyncDiskCommand extends Command
{
    protected $signature = 'bitrix:sync-disk
                            {listId? : Bitrix universal list IBLOCK_ID}
                            {--element= : Sync a single list element ID}
                            {--dry-run : Reconcile Bitrix file refs vs local DB/storage without writing}
                            {--queue : Dispatch sync to the queue instead of running inline}';

    protected $description = '[OPS] Sync Bitrix list document files onto local disk storage. Not scheduled; also triggered via API /disk/*.';

    /**
     * Execute the console command.
     */
    public function handle(DiskSync $service, CollectFailureAlert $alerts): int
    {
        $listId = (int) ($this->argument('listId')
            ?: config('services.bitrix.lists.disk_iblock_id', 322));

        if ($listId <= 0) {
            $this->error('Invalid list ID.');

            return self::FAILURE;
        }

        $elementOption = $this->option('element');
        $elementId = is_numeric($elementOption) ? (int) $elementOption : null;

        if ($this->option('dry-run') && $this->option('queue')) {
            $this->error('--dry-run cannot be combined with --queue.');

            return self::FAILURE;
        }

        if ($this->option('queue')) {
            SyncDiskJob::dispatch($listId, $elementId);
            $this->info(sprintf(
                'Queued disk sync for list %d%s.',
                $listId,
                $elementId !== null ? ', element '.$elementId : ''
            ));

            return self::SUCCESS;
        }

        if ($this->option('dry-run')) {
            return $this->runDryRun($service, $listId, $elementId);
        }

        $this->info(sprintf(
            'Bitrix disk sync started for list %d%s...',
            $listId,
            $elementId !== null ? ', element '.$elementId : ''
        ));

        try {
            $result = $service->sync($listId, $elementId);

            $this->info(sprintf(
                'Completed. Elements: %d processed, %d skipped, downloaded: %d, unchanged: %d, marked deleted: %d, failed: %d.',
                $result['processed_elements'],
                $result['skipped_elements'],
                $result['downloaded'],
                $result['unchanged'],
                $result['marked_deleted'],
                $result['failed']
            ));

            if ($result['failed'] > 0) {
                $this->warn('Failed element ids: '.implode(', ', $result['failed_ids']));
                $alerts->notify(
                    'disk_sync_errors',
                    '💾',
                    'Disk sync отвалился',
                    'AE',
                    'bitrix:sync-disk list='.$listId.' failed='.$result['failed'],
                    new \RuntimeException('failed_ids: '.implode(', ', array_slice($result['failed_ids'], 0, 20))),
                );
            }

            return self::SUCCESS;
        } catch (Throwable $e) {
            Log::channel('bitrix_disk')->error('Bitrix disk sync failed', [
                'list_id' => $listId,
                'element_id' => $elementId,
                'error' => $e->getMessage(),
            ]);
            $alerts->notify(
                'disk_sync_errors',
                '💾',
                'Disk sync отвалился',
                'AE',
                'bitrix:sync-disk list='.$listId,
                $e,
            );

            $this->error('Bitrix disk sync failed: '.$e->getMessage());

            return self::FAILURE;
        }
    }

    /**
     * Print dry-run reconcile report without mutating storage or DB.
     */
    private function runDryRun(DiskSync $service, int $listId, ?int $elementId): int
    {
        $this->info(sprintf(
            'Bitrix disk reconcile (dry-run) for list %d%s...',
            $listId,
            $elementId !== null ? ', element '.$elementId : ''
        ));

        try {
            $result = $service->reconcile($listId, $elementId);
        } catch (Throwable $e) {
            Log::channel('bitrix_disk')->error('Bitrix disk reconcile failed', [
                'list_id' => $listId,
                'element_id' => $elementId,
                'error' => $e->getMessage(),
            ]);
            $this->error('Bitrix disk reconcile failed: '.$e->getMessage());

            return self::FAILURE;
        }

        $this->table(
            ['metric', 'count'],
            [
                ['bitrix_elements', $result['bitrix_elements']],
                ['skipped_elements', $result['skipped_elements']],
                ['bitrix_files', $result['bitrix_files']],
                ['ok', $result['ok']],
                ['missing_row', $result['missing_row']],
                ['missing_file', $result['missing_file']],
                ['soft_deleted_present', $result['soft_deleted_present']],
                ['would_mark_deleted', $result['would_mark_deleted']],
                ['local_only_elements', $result['local_only_elements']],
                ['failed', $result['failed']],
            ]
        );

        foreach (['missing_row', 'missing_file', 'soft_deleted_present', 'would_mark_deleted'] as $bucket) {
            $samples = $result['samples'][$bucket] ?? [];
            if ($samples === []) {
                continue;
            }
            $this->warn($bucket.' samples (up to 20):');
            foreach ($samples as $sample) {
                $this->line(sprintf(
                    '  element=%s field=%s file=%s local_id=%s path=%s',
                    $sample['element_bitrix_id'] ?? '',
                    $sample['field_code'] ?? '',
                    $sample['bitrix_file_id'] ?? '',
                    $sample['local_id'] ?? '—',
                    $sample['local_path'] ?? '—'
                ));
            }
        }

        if (($result['samples']['local_only_elements'] ?? []) !== []) {
            $this->warn('local_only_elements samples: '.implode(', ', $result['samples']['local_only_elements']));
        }

        if ($result['failed'] > 0) {
            $this->warn('Failed element ids: '.implode(', ', $result['failed_ids']));
        }

        return self::SUCCESS;
    }
}
