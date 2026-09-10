<?php
/**
 * Plugin Name: PriveWellness.nl
 * Description: Koppel je WordPress-site met PriveWellness.nl — synchroniseer je afspraken, verrijk je units met beschikbaarheid in de kalender, of laat je hele website draaien op ons complete thema.
 * Version: 1.12.11
 * Requires at least: 6.0
 * Requires PHP: 7.4
 * Author: PriveWellness.nl B.V.
 * Author URI: https://privewellness.nl
 * License: GPL v2 or later
 * License URI: https://www.gnu.org/licenses/gpl-2.0.html
 * Text Domain: privewellness
 * Domain Path: /languages
 */

use PriveWellness\Plugin;

defined('ABSPATH') || exit;

define('PRIVEWELLNESS_PLUGIN_PATH', plugin_dir_path(__FILE__));
define('PRIVEWELLNESS_PLUGIN_URL', plugin_dir_url(__FILE__));

$privewellnessAssetMtime = @filemtime(PRIVEWELLNESS_PLUGIN_PATH . 'assets/js/connect.js');
define('PRIVEWELLNESS_VERSION', $privewellnessAssetMtime ? (string) $privewellnessAssetMtime : '1.0.0');

require_once __DIR__ . '/vendor/autoload.php';

register_activation_hook(__FILE__, [Plugin::class, 'activate']);
register_deactivation_hook(__FILE__, [Plugin::class, 'deactivate']);

// Load the bundled Dutch translation (and any WordPress.org language packs).
add_action('init', static function (): void {
    load_plugin_textdomain('privewellness', false, dirname(plugin_basename(__FILE__)) . '/languages');
});

(new Plugin());
