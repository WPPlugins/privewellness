<?php

namespace PriveWellness;

defined('ABSPATH') || exit;

/**
 * Read-only admin viewer for the sync audit log, under
 * PriveWellness.nl → Synchronisatie. Lists the latest WordPress↔platform
 * traffic with a status filter, pagination, and a "clear log" action.
 */
class SyncLogAdmin
{
    private const PER_PAGE = 50;
    private const MENU_SLUG = 'privewellness-sync-log';
    private const CLEAR_ACTION = 'privewellness_clear_sync_log';

    public function register(): void
    {
        add_action('admin_menu', [$this, 'add_menu'], 11);
        add_action('admin_post_' . self::CLEAR_ACTION, [$this, 'handle_clear']);
    }

    public function add_menu(): void
    {
        add_submenu_page(
            'privewellness-settings',
            __('Synchronisatie', 'privewellness'),
            __('Synchronisatie', 'privewellness'),
            'manage_options',
            self::MENU_SLUG,
            [$this, 'render']
        );
    }

    public function handle_clear(): void
    {
        if (!current_user_can('manage_options')) {
            wp_die(esc_html__('Geen toegang.', 'privewellness'));
        }

        check_admin_referer(self::CLEAR_ACTION);
        SyncLog::clear();

        wp_safe_redirect(add_query_arg(
            ['page' => self::MENU_SLUG, 'cleared' => '1'],
            admin_url('admin.php')
        ));
        exit;
    }

    public function render(): void
    {
        if (!current_user_can('manage_options')) {
            return;
        }

        // Read-only filter/pagination params; no state change, so no nonce needed.
        // phpcs:disable WordPress.Security.NonceVerification.Recommended
        $status = isset($_GET['status']) ? sanitize_text_field(wp_unslash($_GET['status'])) : '';
        $paged = isset($_GET['paged']) ? max(1, (int) $_GET['paged']) : 1;
        // phpcs:enable WordPress.Security.NonceVerification.Recommended

        $filters = $status !== '' ? ['status' => $status] : [];
        $total = SyncLog::count($filters);
        $pages = max(1, (int) ceil($total / self::PER_PAGE));
        $paged = min($paged, $pages);
        $offset = ($paged - 1) * self::PER_PAGE;

        $rows = SyncLog::recent(self::PER_PAGE, $offset, $filters);

        echo '<div class="wrap">';
        echo '<h1>' . esc_html__('Synchronisatie-logboek', 'privewellness') . '</h1>';
        echo '<p class="description">'
            . esc_html__('Alle server-naar-server communicatie tussen deze website en het PriveWellness-platform. Boekingen die binnenkomen, beschikbaarheid die wordt opgevraagd, de koppeling, en boekingen die deze site terugstuurt.', 'privewellness')
            . '</p>';

        if (isset($_GET['cleared'])) { // phpcs:ignore WordPress.Security.NonceVerification.Recommended
            echo '<div class="notice notice-success is-dismissible"><p>'
                . esc_html__('Logboek gewist.', 'privewellness') . '</p></div>';
        }

        $this->render_filter_tabs($status);

        if (empty($rows)) {
            echo '<p>' . esc_html__('Nog geen synchronisatie geregistreerd.', 'privewellness') . '</p>';
            echo '</div>';
            return;
        }

        // Top toolbar: clear-log action on the left, count + pagination on the
        // right — the standard WordPress list-table layout.
        $this->render_tablenav('top', $paged, $pages, $status, $total, true);

        echo '<table class="widefat striped">';
        echo '<thead><tr>'
            . '<th>' . esc_html__('Tijd', 'privewellness') . '</th>'
            . '<th>' . esc_html__('Richting', 'privewellness') . '</th>'
            . '<th>' . esc_html__('Actie', 'privewellness') . '</th>'
            . '<th>' . esc_html__('Referentie', 'privewellness') . '</th>'
            . '<th>' . esc_html__('Status', 'privewellness') . '</th>'
            . '<th>' . esc_html__('HTTP', 'privewellness') . '</th>'
            . '<th>' . esc_html__('Bericht', 'privewellness') . '</th>'
            . '</tr></thead><tbody>';

        foreach ($rows as $row) {
            echo '<tr>';
            echo '<td>' . esc_html($this->local_time($row->created_at)) . '</td>';
            echo '<td>' . esc_html($this->direction_label($row->direction)) . '</td>';
            echo '<td>' . esc_html($row->action) . '</td>';
            echo '<td>' . esc_html($row->reference) . '</td>';
            echo '<td>' . wp_kses_post($this->status_badge($row->status)) . '</td>';
            echo '<td>' . esc_html($row->http_status ? (string) $row->http_status : '—') . '</td>';
            echo '<td>' . esc_html($row->message) . '</td>';
            echo '</tr>';
        }

        echo '</tbody></table>';

        // Bottom toolbar: count + pagination only (no clear button).
        $this->render_tablenav('bottom', $paged, $pages, $status, $total, false);
        echo '</div>';
    }

    private function render_filter_tabs(string $status): void
    {
        $base = admin_url('admin.php');
        $tabs = [
            ''                       => __('Alles', 'privewellness'),
            SyncLog::STATUS_SUCCESS  => __('Geslaagd', 'privewellness'),
            SyncLog::STATUS_ERROR    => __('Fout', 'privewellness'),
            SyncLog::STATUS_REJECTED => __('Geweigerd', 'privewellness'),
        ];

        echo '<ul class="subsubsub">';
        $i = 0;
        foreach ($tabs as $key => $label) {
            $url = add_query_arg(
                array_filter(['page' => self::MENU_SLUG, 'status' => $key]),
                $base
            );
            $current = $status === $key ? ' class="current"' : '';
            $sep = $i++ < count($tabs) - 1 ? ' | ' : '';
            echo '<li><a href="' . esc_url($url) . '"' . $current . '>'
                . esc_html($label) . '</a>' . esc_html($sep) . '</li>';
        }
        echo '</ul>';
    }

    private function render_clear_button(): void
    {
        echo '<form method="post" action="' . esc_url(admin_url('admin-post.php')) . '" class="alignleft actions" style="margin:0;">';
        echo '<input type="hidden" name="action" value="' . esc_attr(self::CLEAR_ACTION) . '">';
        wp_nonce_field(self::CLEAR_ACTION);
        echo '<button type="submit" class="button" onclick="return confirm(\''
            . esc_js(__('Weet je zeker dat je het hele logboek wilt wissen?', 'privewellness'))
            . '\');">' . esc_html__('Logboek wissen', 'privewellness') . '</button>';
        echo '</form>';
    }

    private function render_tablenav(string $which, int $paged, int $pages, string $status, int $total, bool $withClear): void
    {
        echo '<div class="tablenav ' . esc_attr($which) . '">';

        if ($withClear) {
            $this->render_clear_button();
        }

        echo '<div class="tablenav-pages">';
        echo '<span class="displaying-num">' . sprintf(
            /* translators: %d: number of log entries */
            esc_html__('%d regels', 'privewellness'),
            (int) $total
        ) . '</span>';

        if ($pages > 1) {
            $args = array_filter(['page' => self::MENU_SLUG, 'status' => $status]);
            $base = admin_url('admin.php');

            echo '<span class="pagination-links">';
            if ($paged > 1) {
                echo '<a class="button" href="' . esc_url(add_query_arg(array_merge($args, ['paged' => $paged - 1]), $base)) . '">‹</a> ';
            }
            echo '<span class="paging-input" style="margin:0 4px;">' . sprintf(
                /* translators: 1: current page, 2: total pages */
                esc_html__('%1$d van %2$d', 'privewellness'),
                $paged,
                $pages
            ) . '</span> ';
            if ($paged < $pages) {
                echo '<a class="button" href="' . esc_url(add_query_arg(array_merge($args, ['paged' => $paged + 1]), $base)) . '">›</a>';
            }
            echo '</span>';
        }

        echo '</div>';
        echo '<br class="clear">';
        echo '</div>';
    }

    private function direction_label(string $direction): string
    {
        return $direction === SyncLog::DIRECTION_OUT
            ? __('→ Naar platform', 'privewellness')
            : __('← Van platform', 'privewellness');
    }

    private function status_badge(string $status): string
    {
        $map = [
            SyncLog::STATUS_SUCCESS  => ['#e6f4ea', '#1e7e34', __('Geslaagd', 'privewellness')],
            SyncLog::STATUS_ERROR    => ['#fde8e8', '#c0392b', __('Fout', 'privewellness')],
            SyncLog::STATUS_REJECTED => ['#fff4e5', '#b9770e', __('Geweigerd', 'privewellness')],
        ];
        [$bg, $fg, $label] = $map[$status] ?? ['#eee', '#444', $status];

        return '<span style="display:inline-block;padding:2px 8px;border-radius:10px;font-size:12px;background:'
            . esc_attr($bg) . ';color:' . esc_attr($fg) . ';">' . esc_html($label) . '</span>';
    }

    /** Render a stored UTC datetime in the site's configured timezone. */
    private function local_time(string $utc): string
    {
        $ts = strtotime($utc . ' UTC');

        return $ts ? wp_date('d-m-Y H:i:s', $ts) : $utc;
    }
}
