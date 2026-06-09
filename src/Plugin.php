<?php

namespace PriveWellness;

defined('ABSPATH') || exit;

use PriveWellness\Adapter\AdapterFactory;

class Plugin
{
    public function __construct()
    {
        self::migrate_legacy_options();

        $factory = new AdapterFactory();

        (new Settings($factory))->register();
        (new Booking($factory))->register();
        (new Shortcode())->register();
        (new Proxy())->register();

        $adapter = $factory->getActiveAdapter();
        if ($adapter) {
            $adapter->registerEventListeners();
        }
    }

    /**
     * Carry the connection key over from the old, unprefixed option name to the
     * prefixed one (renamed for WordPress.org compliance). Runs once: after the
     * copy the legacy option is removed, so connected sites stay connected
     * across the update without re-pairing.
     */
    private static function migrate_legacy_options(): void
    {
        $legacy = get_option('bookly_sync_api_key');
        if ($legacy !== false && get_option(Settings::OPTION_KEY) === false) {
            update_option(Settings::OPTION_KEY, $legacy);
            delete_option('bookly_sync_api_key');
        }
    }

    public static function activate(): void
    {
        Settings::on_activation();
    }

    public static function deactivate(): void
    {
        Settings::on_deactivation();
    }
}
