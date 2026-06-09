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
