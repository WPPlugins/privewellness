<?php

namespace PriveWellness;

defined('ABSPATH') || exit;

/**
 * Audit log of the server-to-server traffic between this WordPress site and the
 * PriveWellness platform: bookings the platform pushes in, availability it
 * pulls, the pairing handshake, and the bookings this site pushes back up — plus
 * rejected (bad key/signature) attempts. Browser-facing widget proxy reads are
 * deliberately NOT logged; they are visitor traffic, not integration sync.
 *
 * Entries are written to a dedicated table and shown under
 * PriveWellness.nl → Synchronisatie. A daily cron prunes old rows so the table
 * can never grow unbounded on a busy site.
 */
class SyncLog
{
    public const DIRECTION_IN = 'in';   // platform → this site
    public const DIRECTION_OUT = 'out'; // this site → platform

    public const STATUS_SUCCESS = 'success';
    public const STATUS_ERROR = 'error';
    public const STATUS_REJECTED = 'rejected';

    public const PRUNE_HOOK = 'privewellness_sync_log_prune';

    /** Keep at most this many days / rows, whichever is hit first. */
    private const RETENTION_DAYS = 90;
    private const MAX_ROWS = 5000;

    public static function table_name(): string
    {
        global $wpdb;

        return $wpdb->prefix . 'privewellness_sync_log';
    }

    /**
     * Create the log table. Safe to call repeatedly (dbDelta is idempotent);
     * invoked on activation and lazily if the table is somehow missing.
     */
    public static function install(): void
    {
        global $wpdb;

        $table = self::table_name();
        $charset = $wpdb->get_charset_collate();

        require_once ABSPATH . 'wp-admin/includes/upgrade.php';
        dbDelta(
            "CREATE TABLE {$table} (
                id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
                created_at DATETIME NOT NULL,
                direction VARCHAR(8) NOT NULL,
                action VARCHAR(64) NOT NULL,
                reference VARCHAR(191) NOT NULL DEFAULT '',
                status VARCHAR(16) NOT NULL,
                http_status SMALLINT UNSIGNED NOT NULL DEFAULT 0,
                message VARCHAR(255) NOT NULL DEFAULT '',
                remote_ip VARCHAR(45) NOT NULL DEFAULT '',
                PRIMARY KEY (id),
                KEY created_at (created_at),
                KEY status (status)
            ) {$charset};"
        );
    }

    public static function drop(): void
    {
        global $wpdb;

        $table = self::table_name();
        // Table name is built from the trusted WP prefix; not user input.
        $wpdb->query("DROP TABLE IF EXISTS {$table}"); // phpcs:ignore WordPress.DB.PreparedSQL.NotPrepared
    }

    /**
     * Record one sync event. Never throws and never breaks the calling flow —
     * a logging failure must not affect a booking sync.
     */
    public static function record(
        string $direction,
        string $action,
        string $status,
        int $httpStatus = 0,
        string $reference = '',
        string $message = ''
    ): void {
        global $wpdb;

        $table = self::table_name();

        // Self-heal if the table was dropped (e.g. partial install): create it
        // once and carry on, so we never lose an event to a missing table.
        // phpcs:ignore WordPress.DB.DirectDatabaseQuery
        if ($wpdb->get_var("SHOW TABLES LIKE '{$table}'") !== $table) {
            self::install();
        }

        $wpdb->insert(
            $table,
            [
                'created_at'  => gmdate('Y-m-d H:i:s'),
                'direction'   => $direction,
                'action'      => mb_substr($action, 0, 64),
                'reference'   => mb_substr($reference, 0, 191),
                'status'      => $status,
                'http_status' => $httpStatus,
                'message'     => mb_substr($message, 0, 255),
                'remote_ip'   => self::client_ip(),
            ],
            ['%s', '%s', '%s', '%s', '%s', '%d', '%s', '%s']
        );
    }

    /**
     * @param array{status?: string} $filters
     * @return array<int, object>
     */
    public static function recent(int $limit, int $offset, array $filters = []): array
    {
        global $wpdb;

        $table = self::table_name();
        $where = self::where_clause($filters);

        // $where is built from a fixed whitelist; limit/offset are ints.
        return $wpdb->get_results($wpdb->prepare(
            "SELECT * FROM {$table} {$where} ORDER BY id DESC LIMIT %d OFFSET %d", // phpcs:ignore WordPress.DB.PreparedSQL.InterpolatedNotPrepared
            $limit,
            $offset
        )) ?: [];
    }

    /** @param array{status?: string} $filters */
    public static function count(array $filters = []): int
    {
        global $wpdb;

        $table = self::table_name();
        $where = self::where_clause($filters);

        return (int) $wpdb->get_var("SELECT COUNT(*) FROM {$table} {$where}"); // phpcs:ignore WordPress.DB.PreparedSQL
    }

    public static function clear(): void
    {
        global $wpdb;

        $table = self::table_name();
        $wpdb->query("TRUNCATE TABLE {$table}"); // phpcs:ignore WordPress.DB.PreparedSQL.NotPrepared, WordPress.DB.DirectDatabaseQuery
    }

    /** Drop rows older than the retention window, then cap total row count. */
    public static function prune(): void
    {
        global $wpdb;

        $table = self::table_name();

        $cutoff = gmdate('Y-m-d H:i:s', time() - (self::RETENTION_DAYS * DAY_IN_SECONDS));
        $wpdb->query($wpdb->prepare("DELETE FROM {$table} WHERE created_at < %s", $cutoff)); // phpcs:ignore WordPress.DB.PreparedSQL.InterpolatedNotPrepared

        $total = (int) $wpdb->get_var("SELECT COUNT(*) FROM {$table}"); // phpcs:ignore WordPress.DB.PreparedSQL
        if ($total > self::MAX_ROWS) {
            $overflow = $total - self::MAX_ROWS;
            // Delete the oldest overflow rows.
            $wpdb->query($wpdb->prepare(
                "DELETE FROM {$table} ORDER BY id ASC LIMIT %d", // phpcs:ignore WordPress.DB.PreparedSQL.InterpolatedNotPrepared
                $overflow
            ));
        }
    }

    public static function schedule_prune(): void
    {
        if (!wp_next_scheduled(self::PRUNE_HOOK)) {
            wp_schedule_event(time() + HOUR_IN_SECONDS, 'daily', self::PRUNE_HOOK);
        }
    }

    public static function unschedule_prune(): void
    {
        $timestamp = wp_next_scheduled(self::PRUNE_HOOK);
        if ($timestamp) {
            wp_unschedule_event($timestamp, self::PRUNE_HOOK);
        }
    }

    /** @param array{status?: string} $filters */
    private static function where_clause(array $filters): string
    {
        global $wpdb;

        $status = $filters['status'] ?? '';
        $allowed = [self::STATUS_SUCCESS, self::STATUS_ERROR, self::STATUS_REJECTED];
        if (in_array($status, $allowed, true)) {
            return $wpdb->prepare('WHERE status = %s', $status);
        }

        return '';
    }

    private static function client_ip(): string
    {
        $ip = isset($_SERVER['REMOTE_ADDR']) ? sanitize_text_field(wp_unslash($_SERVER['REMOTE_ADDR'])) : '';

        return mb_substr($ip, 0, 45);
    }
}
