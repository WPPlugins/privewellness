<?php

namespace PriveWellness;

defined('ABSPATH') || exit;

class Shortcode
{
    public function register()
    {
        add_shortcode('privewellness_unit_calendar', [$this, 'render_calendar']);
        add_action('wp_enqueue_scripts', [$this, 'register_assets']);
    }

    /**
     * Register (but don't enqueue) the self-contained calendar bundle. The
     * shortcode enqueues these by handle, so they only load on pages that
     * actually use [privewellness_unit_calendar]. jQuery is a dependency (the bundle uses
     * WordPress's copy rather than shipping its own).
     */
    public function register_assets(): void
    {
        $dist_path = PRIVEWELLNESS_PLUGIN_PATH . 'assets/dist/';
        $dist_url  = PRIVEWELLNESS_PLUGIN_URL . 'assets/dist/';

        wp_register_style(
            'privewellness-widget',
            $dist_url . 'widget.css',
            [],
            file_exists($dist_path . 'widget.css') ? filemtime($dist_path . 'widget.css') : PRIVEWELLNESS_VERSION
        );

        wp_register_script(
            'privewellness-widget',
            $dist_url . 'widget.js',
            ['jquery'],
            file_exists($dist_path . 'widget.js') ? filemtime($dist_path . 'widget.js') : PRIVEWELLNESS_VERSION,
            true
        );
    }

    public function render_calendar($atts = [])
    {
        wp_enqueue_style('privewellness-widget');
        wp_enqueue_script('privewellness-widget');

        // The unit is identified by its PriveWellness UUID: from the explicit
        // [privewellness_unit_calendar uuid="..."] attribute, or the ?pw_unit query param set
        // when a unit is chosen from the picker. With neither, the widget shows
        // a unit picker.
        $atts = shortcode_atts(['uuid' => ''], $atts, 'privewellness_unit_calendar');
        $uuid = $atts['uuid'];
        if ($uuid === '' && isset($_GET['pw_unit'])) { // phpcs:ignore WordPress.Security.NonceVerification.Recommended -- public widget; value is validated as a UUID below.
            // phpcs:ignore WordPress.Security.NonceVerification.Recommended -- public widget; value is validated as a UUID below.
            $candidate = sanitize_text_field(wp_unslash($_GET['pw_unit']));
            if (preg_match('/^[0-9a-fA-F-]{36}$/', $candidate)) {
                $uuid = $candidate;
            }
        }

        $accent = esc_attr(sanitize_hex_color((string) get_option(Settings::COLOR_OPTION_KEY, Settings::DEFAULT_COLOR)) ?: Settings::DEFAULT_COLOR);
        $baseUrl = esc_url( home_url('index.php?rest_route=/privewellness/v1/') );

        // Stylesheet URL passed to the host element so the JS can inject it into
        // the widget's Shadow DOM (the head-enqueued copy can't cross the shadow
        // boundary). Versioned so cache-busting matches the enqueued handle.
        $dist_path = PRIVEWELLNESS_PLUGIN_PATH . 'assets/dist/';
        $dist_url  = PRIVEWELLNESS_PLUGIN_URL . 'assets/dist/';
        $cssVer = file_exists($dist_path . 'widget.css') ? filemtime($dist_path . 'widget.css') : PRIVEWELLNESS_VERSION;
        $cssUrl = esc_url($dist_url . 'widget.css?ver=' . $cssVer);

        // Single line on purpose: wpautop/wptexturize otherwise inject <p>/<br>
        // and smart-quote the attributes, breaking the nested DOM.
        //
        // The full wizard markup is rendered in both modes. With a uuid it shows
        // that unit straight away; without one it shows the unit picker first and
        // the wizard binds the chosen unit to the (already present) calendar via
        // AJAX — no page reload. The calendar stays idle until a unit is set.
        $uuid = esc_attr($uuid);
        $cal = '<div data-controller="unit-calendar" data-unit-calendar-unit-uuid-value="' . $uuid . '" data-unit-calendar-base-url-value="' . $baseUrl . '"><div data-unit-calendar-target="calendar" class="shadow-sm"></div></div>';

        $html  = '<div class="pw-wiz" data-controller="booking-wizard"';
        if ($uuid !== '') {
            $html .= ' data-booking-wizard-uuid-value="' . $uuid . '"';
        }
        $html .= ' data-booking-wizard-base-url-value="' . $baseUrl . '"';
        $html .= ' data-booking-wizard-accent-value="' . $accent . '">';
        $html .= '<div class="pw-wiz-unitname" data-booking-wizard-target="unitName"></div>';
        $html .= '<div class="pw-wiz-head" data-booking-wizard-target="head"><div class="pw-wiz-steps" data-booking-wizard-target="steps"></div><div class="pw-wiz-summary" data-booking-wizard-target="summary"></div></div>';
        $html .= '<div class="pw-wiz-slides">';
        $html .= '<section class="pw-wiz-slide pw-wiz-units" data-booking-wizard-target="units" hidden></section>';
        $html .= '<section class="pw-wiz-slide" data-booking-wizard-target="date">' . $cal . '</section>';
        $html .= '<section class="pw-wiz-slide" data-booking-wizard-target="slot" hidden></section>';
        $html .= '<section class="pw-wiz-slide" data-booking-wizard-target="options" hidden></section>';
        $html .= '<section class="pw-wiz-slide" data-booking-wizard-target="details" hidden></section>';
        $html .= '<section class="pw-wiz-slide" data-booking-wizard-target="payment" hidden></section>';
        $html .= '<section class="pw-wiz-slide" data-booking-wizard-target="result" hidden></section>';
        $html .= '</div>';
        $html .= '<div class="pw-wiz-nav"><button type="button" class="pw-wiz-back" data-booking-wizard-target="back" data-action="booking-wizard#back" hidden>&larr; Terug</button></div>';
        $html .= '<div class="pw-wiz-poweredby">Powered by <a href="https://privewellness.nl" target="_blank" rel="noopener">PriveWellness.nl</a></div>';
        $html .= '</div>';

        // Host wrapper: the bundle attaches a Shadow DOM to this element and
        // moves the widget inside it for full CSS isolation from the theme.
        return '<div class="pw-booking-host" data-pw-widget data-pw-css-url="' . $cssUrl . '">' . $html . '</div>';
    }






}
