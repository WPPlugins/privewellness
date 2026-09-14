<?php

namespace PriveWellness;

defined('ABSPATH') || exit;

use WP_REST_Request;
use WP_REST_Response;

/**
 * Same-origin proxy for the [privewellness_unit_calendar] booking widget.
 *
 * The widget's JavaScript calls these WordPress REST routes (same origin, so no
 * CORS) and this class forwards each one to the PriveWellness platform with the
 * site's stored connection key as a Bearer token — the key never reaches the
 * browser. This mirrors the routes the PriveWellness theme exposes, so the
 * shortcode works on any theme.
 *
 * Availability is returned as JSON; the price/booking-form fragments are Turbo
 * Stream HTML passed straight through. The booking itself is completed on the
 * PriveWellness platform (the form submission redirects there), so this proxy
 * only covers browsing availability, live prices and the booking form.
 *
 * The platform base URL defaults to https://privewellness.nl and can be
 * overridden with the PRIVEWELLNESS_API_BASE constant or the
 * `privewellness_api_base` filter (used for local development).
 */
class Proxy
{
    public function register(): void
    {
        add_action('rest_api_init', [$this, 'register_routes']);
        // The backend sends Stripe back to {site}/booking/view/{ref} (a pretty
        // path, not a REST route). Catch it here on any permalink structure and
        // bounce to the shortcode page (see handlePrettyBookingReturn()).
        add_action('template_redirect', [$this, 'handlePrettyBookingReturn']);
        // Review-request links for widget bookings land on /review/{token}.
        add_action('template_redirect', [$this, 'handleReviewPage']);
    }

    /**
     * Front-end catch for the Stripe return at /booking/view/{ref}?status=…
     * (the backend redirects there). Bounces to the wizard's page if the
     * pw_return_url cookie is set.
     */
    public function handlePrettyBookingReturn(): void
    {
        $uri = isset($_SERVER['REQUEST_URI']) ? sanitize_text_field(wp_unslash($_SERVER['REQUEST_URI'])) : '';
        $path = (string) wp_parse_url($uri, PHP_URL_PATH);
        if (preg_match('#/booking/view/([A-Za-z0-9]+)/?$#', $path, $m)) {
            // phpcs:ignore WordPress.Security.NonceVerification.Recommended -- public Stripe-return landing; status is a display flag.
            $status = isset($_GET['status']) ? sanitize_text_field(wp_unslash($_GET['status'])) : '';
            $this->bounceToReturnUrl($m[1], $status); // exits if the wizard cookie is set
            // No wizard cookie: this is the "Beheer je boeking" link from the
            // confirmation e-mail — render the on-site booking-management view.
            $this->renderBookingManagePage($m[1]);
        }
    }

    /**
     * Standalone "manage my booking" page (booking-manage widget) on the owner's
     * own domain. Loads the booking immediately with pay-remaining + cancel.
     */
    private function renderBookingManagePage(string $reference): void
    {
        $accent = sanitize_hex_color((string) get_option(Settings::COLOR_OPTION_KEY, Settings::DEFAULT_COLOR)) ?: Settings::DEFAULT_COLOR;
        $baseUrl = home_url('index.php?rest_route=/privewellness/v1/');
        $distPath = PRIVEWELLNESS_PLUGIN_PATH . 'assets/dist/';
        $distUrl  = PRIVEWELLNESS_PLUGIN_URL . 'assets/dist/';
        $cssVer = file_exists($distPath . 'widget.css') ? filemtime($distPath . 'widget.css') : PRIVEWELLNESS_VERSION;
        $jsVer  = file_exists($distPath . 'widget.js') ? filemtime($distPath . 'widget.js') : PRIVEWELLNESS_VERSION;
        $cssUrl = $distUrl . 'widget.css?ver=' . $cssVer;
        $jsUrl  = $distUrl . 'widget.js?ver=' . $jsVer;

        nocache_headers();
        status_header(200);
        header('Content-Type: text/html; charset=utf-8');

        $host = '<div class="pw-booking-host" data-pw-widget data-pw-css-url="' . esc_url($cssUrl) . '">'
            . '<div class="pw-bm-card" data-controller="booking-manage"'
            . ' data-booking-manage-reference-value="' . esc_attr($reference) . '"'
            . ' data-booking-manage-base-url-value="' . esc_attr($baseUrl) . '"'
            . ' data-booking-manage-accent-value="' . esc_attr($accent) . '"></div></div>';

        echo '<!DOCTYPE html><html ' . get_language_attributes() . '><head><meta charset="utf-8">'
            . '<meta name="viewport" content="width=device-width, initial-scale=1">'
            . '<meta name="robots" content="noindex">'
            . '<title>' . esc_html__('Manage your booking', 'privewellness') . ' — ' . esc_html(get_bloginfo('name')) . '</title>'
            . '<link rel="stylesheet" href="' . esc_url($cssUrl) . '">'
            . '<style>body{margin:0;background:#f4efe6;min-height:100vh;display:flex;align-items:flex-start;justify-content:center;padding:40px 16px;font-family:system-ui,-apple-system,"Segoe UI",Roboto,Helvetica,Arial,sans-serif;}.pw-booking-host{width:100%;max-width:920px;}</style>'
            . '</head><body>'
            . $host
            . '<script src="' . esc_url($jsUrl) . '"></script>'
            . '</body></html>';
        exit;
    }

    /**
     * Front-end catch for the review link at /review/{token}. For a booking made
     * through the owner's widget the review-request e-mail points here (instead
     * of privewellness.nl), so the guest reviews on the owner's own domain — the
     * same idea as the "Beheer je boeking" view above.
     */
    public function handleReviewPage(): void
    {
        $uri = isset($_SERVER['REQUEST_URI']) ? sanitize_text_field(wp_unslash($_SERVER['REQUEST_URI'])) : '';
        $path = (string) wp_parse_url($uri, PHP_URL_PATH);
        if (preg_match('#/review/([a-f0-9]{40})/?$#', $path, $m)) {
            $this->renderReviewPage($m[1]);
        }
    }

    /**
     * Standalone review page (review widget) on the owner's own domain. Loads the
     * review by its one-time token and submits the four category ratings.
     */
    private function renderReviewPage(string $token): void
    {
        $accent = sanitize_hex_color((string) get_option(Settings::COLOR_OPTION_KEY, Settings::DEFAULT_COLOR)) ?: Settings::DEFAULT_COLOR;
        $baseUrl = home_url('index.php?rest_route=/privewellness/v1/');
        $distPath = PRIVEWELLNESS_PLUGIN_PATH . 'assets/dist/';
        $distUrl  = PRIVEWELLNESS_PLUGIN_URL . 'assets/dist/';
        $cssVer = file_exists($distPath . 'widget.css') ? filemtime($distPath . 'widget.css') : PRIVEWELLNESS_VERSION;
        $jsVer  = file_exists($distPath . 'widget.js') ? filemtime($distPath . 'widget.js') : PRIVEWELLNESS_VERSION;
        $cssUrl = $distUrl . 'widget.css?ver=' . $cssVer;
        $jsUrl  = $distUrl . 'widget.js?ver=' . $jsVer;

        nocache_headers();
        status_header(200);
        header('Content-Type: text/html; charset=utf-8');

        $host = '<div class="pw-booking-host" data-pw-widget data-pw-css-url="' . esc_url($cssUrl) . '">'
            . '<div class="pw-bm-card" data-controller="review"'
            . ' data-review-token-value="' . esc_attr($token) . '"'
            . ' data-review-base-url-value="' . esc_attr($baseUrl) . '"'
            . ' data-review-accent-value="' . esc_attr($accent) . '"></div></div>';

        echo '<!DOCTYPE html><html ' . get_language_attributes() . '><head><meta charset="utf-8">'
            . '<meta name="viewport" content="width=device-width, initial-scale=1">'
            . '<meta name="robots" content="noindex">'
            . '<title>' . esc_html__('Write a review', 'privewellness') . ' — ' . esc_html(get_bloginfo('name')) . '</title>'
            . '<link rel="stylesheet" href="' . esc_url($cssUrl) . '">'
            . '<style>body{margin:0;background:#f4efe6;min-height:100vh;display:flex;align-items:flex-start;justify-content:center;padding:40px 16px;font-family:system-ui,-apple-system,"Segoe UI",Roboto,Helvetica,Arial,sans-serif;}.pw-booking-host{width:100%;max-width:560px;}</style>'
            . '</head><body>'
            . $host
            . '<script src="' . esc_url($jsUrl) . '"></script>'
            . '</body></html>';
        exit;
    }

    /**
     * If the wizard left a pw_return_url cookie, redirect the browser back to
     * the shortcode page with the booking ref + status, then stop.
     */
    private function bounceToReturnUrl(string $reference, string $status): void
    {
        if (empty($_COOKIE['pw_return_url'])) {
            return;
        }
        $returnUrl = esc_url_raw(wp_unslash($_COOKIE['pw_return_url']));
        setcookie('pw_return_url', '', time() - 3600, '/'); // consume once
        if ($returnUrl !== '') {
            $sep = strpos($returnUrl, '?') !== false ? '&' : '?';
            $extra = '';
            // Restored voucher/gift-card credit (cents) when a slot-taken booking
            // was cancelled — forwarded so the wizard can show what came back.
            // phpcs:ignore WordPress.Security.NonceVerification.Recommended -- public Stripe-return landing; display-only flags.
            $voucherRestored = isset($_GET['voucher_restored']) ? absint(wp_unslash($_GET['voucher_restored'])) : 0;
            // phpcs:ignore WordPress.Security.NonceVerification.Recommended -- public Stripe-return landing; display-only flags.
            $giftCardRestored = isset($_GET['giftcard_restored']) ? absint(wp_unslash($_GET['giftcard_restored'])) : 0;
            if ($voucherRestored > 0) {
                $extra .= '&pw_voucher_restored=' . $voucherRestored;
            }
            if ($giftCardRestored > 0) {
                $extra .= '&pw_giftcard_restored=' . $giftCardRestored;
            }
            wp_safe_redirect($returnUrl . $sep . 'pw_ref=' . rawurlencode($reference) . '&pw_status=' . rawurlencode($status) . $extra);
            exit;
        }
    }

    public function register_routes(): void
    {
        $ns = 'privewellness/v1';

        register_rest_route($ns, '/unit/planning/(?P<uuid>[0-9a-fA-F-]{36})/(?P<date>[0-9]{4}-[0-9]{1,2}-[0-9]{1,2})', [
            'methods'             => 'GET',
            'callback'            => [$this, 'planning'],
            'permission_callback' => '__return_true',
        ]);

        // Booking form submit → JSON {reference} (or {errors}).
        register_rest_route($ns, '/booking/new/(?P<uuid>[0-9a-fA-F-]{36})/(?P<date>[0-9]{4}-[0-9]{1,2}-[0-9]{1,2})', [
            'methods'             => 'POST',
            'callback'            => [$this, 'booking_new'],
            'permission_callback' => '__return_true',
        ]);

        // Published units for the company (name, thumbnail) — the no-uuid picker.
        register_rest_route($ns, '/widget/units', [
            'methods'             => 'GET',
            'callback'            => [$this, 'widget_units'],
            'permission_callback' => '__return_true',
        ]);

        // Selectable payment methods + transaction fee for the payment step.
        register_rest_route($ns, '/widget/payment-methods', [
            'methods'             => 'GET',
            'callback'            => [$this, 'widget_payment_methods'],
            'permission_callback' => '__return_true',
        ]);

        // Structured timeslot data for the custom wizard slide (JSON).
        register_rest_route($ns, '/widget/timeslots/(?P<uuid>[0-9a-fA-F-]{36})/(?P<date>[0-9]{4}-[0-9]{1,2}-[0-9]{1,2})', [
            'methods'             => 'GET',
            'callback'            => [$this, 'widget_timeslots'],
            'permission_callback' => '__return_true',
        ]);

        // Payment overview: POST starts the Stripe payment (returns a redirect
        // to the Stripe checkout URL); GET is unused by the wizard but proxied.
        register_rest_route($ns, '/booking/payment-overview/(?P<reference>[A-Za-z0-9]+)', [
            'methods'             => ['GET', 'POST'],
            'callback'            => [$this, 'payment_overview'],
            'permission_callback' => '__return_true',
        ]);

        // Apply / validate a giftcard or voucher on a booking.
        register_rest_route($ns, '/card/redeem/(?P<reference>[A-Za-z0-9]+)', [
            'methods'             => ['GET', 'POST'],
            'callback'            => [$this, 'card_redeem'],
            'permission_callback' => '__return_true',
        ]);

        // Booking confirmation + the Stripe-return landing (see booking_view()).
        register_rest_route($ns, '/booking/view/(?P<reference>[A-Za-z0-9]+)', [
            'methods'             => 'GET',
            'callback'            => [$this, 'booking_view'],
            'permission_callback' => '__return_true',
        ]);

        // A single booking's details for the on-site "manage my booking" view.
        register_rest_route($ns, '/widget/booking/(?P<reference>[A-Za-z0-9]+)', [
            'methods'             => 'GET',
            'callback'            => [$this, 'widget_booking'],
            'permission_callback' => '__return_true',
        ]);

        // Cancel a booking from the manage view.
        register_rest_route($ns, '/widget/booking/(?P<reference>[A-Za-z0-9]+)/cancel', [
            'methods'             => 'POST',
            'callback'            => [$this, 'widget_booking_cancel'],
            'permission_callback' => '__return_true',
        ]);

        // Reschedule a booking from the manage view (move to another available slot).
        register_rest_route($ns, '/widget/booking/(?P<reference>[A-Za-z0-9]+)/reschedule', [
            'methods'             => 'POST',
            'callback'            => [$this, 'widget_booking_reschedule'],
            'permission_callback' => '__return_true',
        ]);

        // On-site review: GET loads the review by token, POST submits the ratings.
        register_rest_route($ns, '/widget/review/(?P<token>[a-f0-9]{40})', [
            'methods'             => ['GET', 'POST'],
            'callback'            => [$this, 'widget_review'],
            'permission_callback' => '__return_true',
        ]);
    }

    public function widget_review(WP_REST_Request $request): WP_REST_Response
    {
        $path = '/api/widget/review/' . rawurlencode(sanitize_text_field($request['token']));

        return $this->json_passthrough(
            $request->get_method() === 'POST' ? $this->remote_post($path, $request) : $this->remote_get($path)
        );
    }

    public function widget_booking(WP_REST_Request $request): WP_REST_Response
    {
        $response = $this->remote_get('/api/widget/booking/' . rawurlencode(sanitize_text_field($request['reference'])));
        if (is_wp_error($response)) {
            return new WP_REST_Response(['message' => 'Request failed'], 502);
        }

        return new WP_REST_Response(
            json_decode(wp_remote_retrieve_body($response), true),
            wp_remote_retrieve_response_code($response) ?: 200
        );
    }

    public function widget_booking_cancel(WP_REST_Request $request): WP_REST_Response
    {
        return $this->json_passthrough(
            $this->remote_post('/api/widget/booking/' . rawurlencode(sanitize_text_field($request['reference'])) . '/cancel', $request)
        );
    }

    public function widget_booking_reschedule(WP_REST_Request $request): WP_REST_Response
    {
        return $this->json_passthrough(
            $this->remote_post('/api/widget/booking/' . rawurlencode(sanitize_text_field($request['reference'])) . '/reschedule', $request)
        );
    }

    public function planning(WP_REST_Request $request): WP_REST_Response
    {
        $uuid = sanitize_text_field($request['uuid']);
        $date = sanitize_text_field($request['date']);

        $response = $this->remote_get('/api/unit/planning/' . rawurlencode($uuid) . '/' . rawurlencode($date));

        if (is_wp_error($response)) {
            return new WP_REST_Response(['message' => 'Request failed'], 502);
        }

        $code = wp_remote_retrieve_response_code($response) ?: 200;
        $data = json_decode(wp_remote_retrieve_body($response), true);

        return new WP_REST_Response($data, $code);
    }

    public function booking_new(WP_REST_Request $request): WP_REST_Response
    {
        $path = '/api/booking/new/'
            . rawurlencode(sanitize_text_field($request['uuid'])) . '/'
            . rawurlencode(sanitize_text_field($request['date']));

        return $this->json_passthrough($this->remote_post($path, $request));
    }

    public function widget_units(WP_REST_Request $request): WP_REST_Response
    {
        $response = $this->remote_get('/api/widget/units');
        if (is_wp_error($response)) {
            return new WP_REST_Response(['message' => 'Request failed'], 502);
        }

        return new WP_REST_Response(
            json_decode(wp_remote_retrieve_body($response), true),
            wp_remote_retrieve_response_code($response) ?: 200
        );
    }

    public function widget_payment_methods(WP_REST_Request $request): WP_REST_Response
    {
        $response = $this->remote_get('/api/widget/payment-methods');
        if (is_wp_error($response)) {
            return new WP_REST_Response(['message' => 'Request failed'], 502);
        }

        return new WP_REST_Response(
            json_decode(wp_remote_retrieve_body($response), true),
            wp_remote_retrieve_response_code($response) ?: 200
        );
    }

    public function widget_timeslots(WP_REST_Request $request): WP_REST_Response
    {
        $path = '/api/widget/timeslots/'
            . rawurlencode(sanitize_text_field($request['uuid'])) . '/'
            . rawurlencode(sanitize_text_field($request['date']));

        $response = $this->remote_get($path);
        if (is_wp_error($response)) {
            return new WP_REST_Response(['message' => 'Request failed'], 502);
        }

        return new WP_REST_Response(
            json_decode(wp_remote_retrieve_body($response), true),
            wp_remote_retrieve_response_code($response) ?: 200
        );
    }

    public function payment_overview(WP_REST_Request $request): WP_REST_Response
    {
        $path = '/api/booking/payment-overview/' . rawurlencode(sanitize_text_field($request['reference']));

        return $this->json_passthrough(
            $request->get_method() === 'POST' ? $this->remote_post($path, $request) : $this->remote_get($path)
        );
    }

    public function card_redeem(WP_REST_Request $request): WP_REST_Response
    {
        $path = '/api/card/redeem/' . rawurlencode(sanitize_text_field($request['reference']));

        return $this->json_passthrough(
            $request->get_method() === 'POST' ? $this->remote_post($path, $request) : $this->remote_get($path)
        );
    }

    /**
     * Booking confirmation, and the landing point after Stripe payment: the
     * backend's process-payment redirects here. If the wizard left a
     * `pw_return_url` cookie before starting payment, bounce the browser back to
     * the shortcode page with the booking ref + status so the embedded wizard
     * can show the result; otherwise render the confirmation fragment.
     */
    public function booking_view(WP_REST_Request $request): void
    {
        $reference = sanitize_text_field($request['reference']);
        // phpcs:ignore WordPress.Security.NonceVerification.Recommended -- public Stripe-return landing; status is a display flag, no state changed here.
        $status = isset($_GET['status']) ? sanitize_text_field(wp_unslash($_GET['status'])) : '';

        $this->bounceToReturnUrl($reference, $status); // exits if the wizard cookie is set

        // No wizard cookie (e.g. the Stripe return was opened outside the widget):
        // send the visitor to the platform's hosted confirmation page rather than
        // proxying its HTML back through here.
        $url = $this->api_base() . '/booking/view/' . rawurlencode($reference)
            . ($status !== '' ? '?status=' . rawurlencode($status) : '');
        wp_redirect($url); // phpcs:ignore WordPress.Security.SafeRedirect.wp_redirect_wp_redirect -- first-party platform URL
        exit;
    }

    private function api_base(): string
    {
        $base = defined('PRIVEWELLNESS_API_BASE') ? PRIVEWELLNESS_API_BASE : 'https://privewellness.nl';

        return rtrim((string) apply_filters('privewellness_api_base', $base), '/');
    }

    /**
     * @return array|\WP_Error
     */
    private function remote_get(string $path)
    {
        return wp_remote_get($this->api_base() . $path, [
            'timeout' => 15,
            'headers' => ['Authorization' => 'Bearer ' . get_option(Settings::OPTION_KEY, '')],
        ]);
    }

    /**
     * @return array|\WP_Error
     */
    private function remote_post(string $path, WP_REST_Request $request)
    {
        $body = array_map([$this, 'sanitize_recursive'], (array) $request->get_body_params());

        return wp_remote_post($this->api_base() . $path, [
            'timeout' => 15,
            'headers' => ['Authorization' => 'Bearer ' . get_option(Settings::OPTION_KEY, '')],
            'body'    => $body,
        ]);
    }

    /**
     * Return the upstream JSON response through the REST API, preserving its
     * status code. WordPress handles the output encoding — nothing is echoed.
     *
     * @param array|\WP_Error $response
     */
    private function json_passthrough($response): WP_REST_Response
    {
        if (is_wp_error($response)) {
            return new WP_REST_Response(['message' => 'Request failed'], 502);
        }

        return new WP_REST_Response(
            json_decode(wp_remote_retrieve_body($response), true),
            wp_remote_retrieve_response_code($response) ?: 200
        );
    }

    /**
     * @param mixed $value
     * @return mixed
     */
    private function sanitize_recursive($value)
    {
        if (is_array($value)) {
            return array_map([$this, 'sanitize_recursive'], $value);
        }

        return sanitize_text_field(wp_unslash($value));
    }
}
