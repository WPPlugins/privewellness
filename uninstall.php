<?php
/**
 * PriveWellness.nl uninstall — runs when the plugin is deleted via WordPress admin.
 * Removes all plugin options, leaving no orphaned data behind.
 */

if (!defined('WP_UNINSTALL_PLUGIN')) {
    exit;
}

$privewellness_options = [
    'privewellness_api_key',
    'bookly_sync_api_key', // legacy name (pre-1.0.1) — clean up if still present
    'privewellness_widget_color',
    'privewellness_pairing_code',
    'privewellness_plugin_just_activated',
    'privewellness_callback_url',
];

foreach ($privewellness_options as $privewellness_option) {
    delete_option($privewellness_option);
    delete_site_option($privewellness_option);
}

// Remove the sync audit-log table and its scheduled prune.
global $wpdb;
$privewellness_log_table = $wpdb->prefix . 'privewellness_sync_log';
$wpdb->query("DROP TABLE IF EXISTS {$privewellness_log_table}"); // phpcs:ignore WordPress.DB.PreparedSQL.NotPrepared, WordPress.DB.DirectDatabaseQuery
wp_clear_scheduled_hook('privewellness_sync_log_prune');
