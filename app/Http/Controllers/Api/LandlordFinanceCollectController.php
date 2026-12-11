<?php

namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use App\Jobs\CollectLandlordFinance;
use App\Models\LandlordFinanceSheet;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Throwable;

class LandlordFinanceCollectController extends Controller
{
    /**
     * Manual collect trigger from bound Apps Script (COLIFE_API_KEY).
     */
    public function __invoke(Request $request): JsonResponse
    {
        $spreadsheetId = trim((string) $request->input('spreadsheet_id', ''));
        if ($spreadsheetId === '') {
            return response()->json([
                'success' => false,
                'message' => 'spreadsheet_id is required.',
            ], 422);
        }

        $year = (int) $request->input('year', 2026);
        if ($year < 2000 || $year > 2100) {
            return response()->json([
                'success' => false,
                'message' => 'year is invalid.',
            ], 422);
        }

        $exists = LandlordFinanceSheet::query()
            ->active()
            ->where('spreadsheet_id', $spreadsheetId)
            ->exists();
        if (! $exists) {
            return response()->json([
                'success' => false,
                'message' => 'No active landlord_finance_sheets row for spreadsheet_id.',
            ], 404);
        }

        try {
            /** @var array{ok: int, failed: int, processed_items: int, skipped_items: int, entries: int, dry_run: bool} $result */
            $result = CollectLandlordFinance::dispatchSync(
                null,
                [$year],
                false,
                true,
                $spreadsheetId,
            );
        } catch (Throwable $e) {
            return response()->json([
                'success' => false,
                'message' => $e->getMessage(),
            ], 500);
        }

        return response()->json([
            'success' => true,
            'spreadsheet_id' => $spreadsheetId,
            'year' => $year,
            'result' => $result,
        ]);
    }
}
