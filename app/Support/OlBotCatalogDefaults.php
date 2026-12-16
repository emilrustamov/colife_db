<?php

namespace App\Support;

final class OlBotCatalogDefaults
{
    /**
     * @var list<string>
     */
    public const SCENARIOS = [
        'ejari',
        'non_target',
        'out_of_budget',
        'postponed',
        'sharing',
        'short_term',
        'urgent_move_in',
    ];

    /**
     * @var list<string>
     */
    public const SKILLS = [
        'robot_message',
        'operator_summary',
        'client_notices',
        'runtime_gates',
    ];

    /**
     * @var list<string>
     */
    public const TOOLS = [
        'search_apartments',
        'get_min_price',
        'get_apartment_by_unit_number',
        'classify_budget_target',
        'qualify_lead',
        'leave_chat',
        'set_wikibot_in_chat_status',
        'set_move_in_date',
    ];
}
