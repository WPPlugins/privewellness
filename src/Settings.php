<?php

namespace PriveWellness;

defined('ABSPATH') || exit;

use PriveWellness\Adapter\AdapterFactory;

class Settings
{
    public const OPTION_KEY = 'privewellness_api_key';
    public const COLOR_OPTION_KEY = 'privewellness_widget_color';
    public const DEFAULT_COLOR = '#B48C4A';
    // Long-lived code shown on the settings page so PriveWellness can connect the
    // site for the owner (concierge onboarding). The owner just shares this code.
    public const PAIRING_CODE_KEY = 'privewellness_pairing_code';

    private AdapterFactory $adapterFactory;

    public function __construct(AdapterFactory $adapterFactory)
    {
        $this->adapterFactory = $adapterFactory;
    }

    public function register(): void
    {
        add_action('admin_menu', [$this, 'add_admin_menu']);
        add_action('admin_init', [$this, 'register_settings']);
        add_action('admin_init', [$this, 'maybe_redirect_to_settings']);
        add_action('admin_enqueue_scripts', [$this, 'enqueue_connect_scripts']);
        add_action('wp_ajax_privewellness_connection_status', [$this, 'ajax_connection_status']);
        add_filter('plugin_action_links_privewellness/privewellness.php', [$this, 'add_settings_link']);
    }

    public function add_admin_menu(): void
    {
        add_menu_page(
            'PriveWellness.nl',
            'PriveWellness.nl',
            'manage_options',
            'privewellness-settings',
            [$this, 'render_settings_page'],
            'dashicons-calendar-alt',
            58
        );
    }

    public function register_settings(): void
    {
        register_setting('privewellness_settings_group', self::OPTION_KEY, [
            'sanitize_callback' => [$this, 'handle_api_key_save'],
        ]);

        register_setting('privewellness_widget_settings_group', self::COLOR_OPTION_KEY, [
            'sanitize_callback' => [$this, 'sanitize_color'],
            'default'           => self::DEFAULT_COLOR,
        ]);
    }

    public function sanitize_color($value): string
    {
        $sanitized = sanitize_hex_color((string) $value);
        return $sanitized ?: self::DEFAULT_COLOR;
    }

    public function render_settings_page(): void
    {
        $api_key = esc_attr(get_option(self::OPTION_KEY));
        $is_connected = !empty($api_key) && $this->is_valid_uuid($api_key);
        // `settings-updated` is a display flag set by core's Settings API redirect (no form data processed here).
        $saved = isset($_GET['settings-updated']) && sanitize_text_field(wp_unslash($_GET['settings-updated'])); // phpcs:ignore WordPress.Security.NonceVerification.Recommended
        $adapter = $this->adapterFactory->getActiveAdapter();

        echo '<div class="wrap"><h1>PriveWellness.nl</h1>';

        settings_errors(self::OPTION_KEY);

        if ($saved && !get_settings_errors(self::OPTION_KEY)) {
            echo '<div class="notice notice-success is-dismissible"><p>' . esc_html__('Settings saved!', 'privewellness') . '</p></div>';
        }

        if (!$adapter) {
            echo '<div class="notice notice-error"><p><strong>' . esc_html__('No supported booking system found.', 'privewellness') . '</strong> '
                . esc_html__('Install and activate a supported booking system to use synchronisation.', 'privewellness') . '</p></div>';
        } else {
            echo '<div class="notice notice-info"><p>' . esc_html__('Booking system:', 'privewellness') . ' <strong>' . esc_html($adapter->getLabel()) . '</strong></p></div>';
        }

        if ($is_connected) {
            $this->render_connected_page($api_key);
        } else {
            $this->render_connect_page();
        }

        $this->render_widget_color_settings();

        echo '</div>';
    }

    private function render_widget_color_settings(): void
    {
        $color = esc_attr(get_option(self::COLOR_OPTION_KEY, self::DEFAULT_COLOR));

        echo '<div class="card" style="max-width:600px;padding:20px;margin-top:20px;">
            <h2 style="margin-top:0;">' . esc_html__('Widget colour', 'privewellness') . '</h2>
            <p>' . wp_kses(
                sprintf(
                    /* translators: %s: the shortcode tag */
                    __('Choose the accent colour of the booking-calendar widget (shortcode %s).', 'privewellness'),
                    '<code>[privewellness_unit_calendar]</code>'
                ),
                ['code' => []]
            ) . '</p>
            <form method="post" action="options.php">';
        settings_fields('privewellness_widget_settings_group');
        echo '      <input type="text" name="' . esc_attr(self::COLOR_OPTION_KEY) . '" value="' . esc_attr($color) . '" class="privewellness-color-field" data-default-color="' . esc_attr(self::DEFAULT_COLOR) . '"/>';
        submit_button(__('Save colour', 'privewellness'));
        echo '  </form>
        </div>';
    }

    private function render_connected_page(string $api_key): void
    {
        echo '<div class="card" style="max-width:600px;padding:20px;margin-top:20px;">
            <h2 style="margin-top:0;"><span class="dashicons dashicons-yes-alt" style="color:#46b450;font-size:24px;margin-right:8px;"></span>' . esc_html__('Connected to PriveWellness.nl', 'privewellness') . '</h2>
            <p>' . esc_html__('This website is successfully linked to your PriveWellness account.', 'privewellness') . '</p>
            <hr>
            <details>
                <summary style="cursor:pointer;color:#666;">' . esc_html__('Advanced settings', 'privewellness') . '</summary>
                <form method="post" action="options.php" style="margin-top:15px;">';
        settings_fields('privewellness_settings_group');
        echo '      <table class="form-table">
                        <tr valign="top">
                            <th scope="row">' . esc_html__('Connection ID', 'privewellness') . '</th>
                            <td><input type="text" name="' . esc_attr(self::OPTION_KEY) . '" value="' . esc_attr($api_key) . '" class="regular-text"/></td>
                        </tr>
                    </table>';
        submit_button(__('Save', 'privewellness'));
        echo '  </form>
                <form method="post" action="options.php" style="margin-top:10px;">';
        settings_fields('privewellness_settings_group');
        echo '      <input type="hidden" name="' . esc_attr(self::OPTION_KEY) . '" value="">
                    <button type="submit" id="privewellness-disconnect-btn" class="button">
                        <span class="dashicons dashicons-dismiss" style="margin-top:4px;margin-right:4px;"></span>' . esc_html__('Disconnect', 'privewellness') . '
                    </button>
                </form>
            </details>
        </div>';
    }

    private function render_connect_page(): void
    {
        $code = self::format_pairing_code($this->get_or_create_pairing_code());

        echo '<div class="card" style="max-width:600px;padding:20px;margin-top:20px;">
            <h2 style="margin-top:0;">' . esc_html__('Connect with PriveWellness.nl', 'privewellness') . '</h2>
            <p>' . esc_html__('Share the pairing code below with PriveWellness. We\'ll connect your site for you.', 'privewellness') . '</p>
            <p style="margin-bottom:6px;">' . esc_html__('Your pairing code:', 'privewellness') . '</p>
            <div id="privewellness-pairing-code" style="font-size:28px;font-weight:700;letter-spacing:3px;font-family:monospace;background:#f6f7f7;border:1px solid #dcdcde;border-radius:6px;padding:12px 16px;display:inline-block;">' . esc_html($code) . '</div>
            <p style="color:#666;margin-top:10px;">
                <span class="dashicons dashicons-update" id="privewellness-pairing-spinner" style="margin-top:3px;"></span>
                ' . esc_html__('Waiting for PriveWellness to complete the connection… Keep this page open.', 'privewellness') . '
            </p>
        </div>';
    }

    public function handle_api_key_save($new_value)
    {
        $sanitized = sanitize_text_field($new_value);

        if (empty($sanitized)) {
            return '';
        }

        if (!$this->is_valid_uuid($sanitized)) {
            add_settings_error(
                self::OPTION_KEY,
                'invalid_uuid',
                __('The connection ID must be a valid value (e.g. 01234567-89ab-cdef-0123-456789abcdef).', 'privewellness'),
                'error'
            );
            return get_option(self::OPTION_KEY);
        }

        $adapter = $this->adapterFactory->getActiveAdapter();
        if ($adapter) {
            $adapter->onActivation($sanitized);
        }

        return $sanitized;
    }

    public static function on_activation(): void
    {
        $factory = new AdapterFactory();
        $adapter = $factory->getActiveAdapter();
        $apiKey = get_option(self::OPTION_KEY);

        if ($adapter && !empty($apiKey)) {
            $adapter->onActivation($apiKey);
        }

        add_option('privewellness_plugin_just_activated', true);
    }

    public static function on_deactivation(): void
    {
        $factory = new AdapterFactory();
        $adapter = $factory->getActiveAdapter();

        if ($adapter) {
            $adapter->onDeactivation();
        }
    }

    public function maybe_redirect_to_settings(): void
    {
        if (get_option('privewellness_plugin_just_activated')) {
            delete_option('privewellness_plugin_just_activated');
            // Skip the one-time redirect during bulk activation; only checks presence of a core flag, no form data processed.
            if (current_user_can('manage_options') && !isset($_GET['activate-multi'])) { // phpcs:ignore WordPress.Security.NonceVerification.Recommended
                wp_safe_redirect(admin_url('admin.php?page=privewellness-settings'));
                exit;
            }
        }
    }

    // ── Pairing code (concierge connect) ────────────────────────────────

    /**
     * The site's pairing code: a stable, human-shareable secret the owner
     * generates and passes to PriveWellness so we can connect the site for
     * them. Generated once and reused until the site connects.
     */
    public function get_or_create_pairing_code(): string
    {
        $code = get_option(self::PAIRING_CODE_KEY);
        if (!is_string($code) || $code === '') {
            // "PW" + 6 digits, e.g. PW098263.
            $code = 'PW' . str_pad((string) wp_rand(0, 999999), 6, '0', STR_PAD_LEFT);
            update_option(self::PAIRING_CODE_KEY, $code);
        }

        return $code;
    }

    /** Display form, e.g. "PW098263" (shown as-is). */
    public static function format_pairing_code(string $code): string
    {
        return $code;
    }

    private function normalize_pairing_code(string $code): string
    {
        return strtoupper(preg_replace('/[^A-Za-z0-9]/', '', $code));
    }

    private function is_pairing_code_valid(string $code): bool
    {
        $stored = get_option(self::PAIRING_CODE_KEY);
        $code = $this->normalize_pairing_code($code);

        return is_string($stored) && $stored !== '' && $code !== '' && hash_equals($stored, $code);
    }

    public function clear_pairing_code(): void
    {
        delete_option(self::PAIRING_CODE_KEY);
    }

    /** Non-consuming check of the pairing code. Used by the REST permission_callback. */
    public function is_connect_secret_valid(string $code): bool
    {
        return $this->is_pairing_code_valid($code);
    }

    /** Validate and consume the pairing code so it can't be replayed. Used by handle_connect. */
    public function validate_and_consume_connect_secret(string $code): bool
    {
        if (!$this->is_pairing_code_valid($code)) {
            return false;
        }
        $this->clear_pairing_code();

        return true;
    }

    public function is_connected(): bool
    {
        $key = get_option(self::OPTION_KEY);

        return is_string($key) && $this->is_valid_uuid($key);
    }

    public function ajax_connection_status(): void
    {
        check_ajax_referer('privewellness_connect', '_nonce');
        if (!current_user_can('manage_options')) {
            wp_send_json_error('Unauthorized', 403);
        }

        wp_send_json_success(['connected' => $this->is_connected()]);
    }

    public function enqueue_connect_scripts(string $hook): void
    {
        // Match the plugin's admin page regardless of where it lives in the menu
        // (top-level "toplevel_page_…" or, historically, "settings_page_…").
        if (strpos($hook, 'privewellness-settings') === false) {
            return;
        }

        wp_enqueue_script(
            'privewellness-connect',
            PRIVEWELLNESS_PLUGIN_URL . 'assets/js/connect.js',
            [],
            PRIVEWELLNESS_VERSION,
            true
        );

        wp_localize_script('privewellness-connect', 'privewellnessConnect', [
            'ajax_url'   => admin_url('admin-ajax.php'),
            'ajax_nonce' => wp_create_nonce('privewellness_connect'),
        ]);

        // Native WP colour picker for the widget accent colour.
        wp_enqueue_style('wp-color-picker');
        wp_enqueue_script('wp-color-picker');
        wp_add_inline_script(
            'wp-color-picker',
            'jQuery(function($){ $(".privewellness-color-field").wpColorPicker(); });'
        );
    }

    public function add_settings_link($links): array
    {
        $link = sprintf(
            '<a href="%s">%s</a>',
            admin_url('admin.php?page=privewellness-settings'),
            __('Settings', 'privewellness')
        );
        array_unshift($links, $link);
        return $links;
    }

    private function is_valid_uuid(string $uuid): bool
    {
        return preg_match('/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i', $uuid) === 1;
    }
}
