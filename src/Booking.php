<?php

namespace PriveWellness;

defined('ABSPATH') || exit;

use PriveWellness\Adapter\AdapterFactory;
use PriveWellness\Adapter\BookingAdapterInterface;
use WP_REST_Request;
use WP_REST_Response;
use WP_Error;

class Booking
{
    private AdapterFactory $adapterFactory;

    public function __construct(AdapterFactory $adapterFactory)
    {
        $this->adapterFactory = $adapterFactory;
    }

    public function register(): void
    {
        add_action('rest_api_init', [$this, 'register_routes']);
    }

    public function register_routes(): void
    {
        register_rest_route('privewellness/v1', '/booking', [
            'methods'             => ['POST', 'PUT', 'DELETE'],
            'callback'            => [$this, 'handle_booking'],
            'permission_callback' => [$this, 'validate_api_key'],
        ]);

        register_rest_route('privewellness/v1', '/plugin/validate-key', [
            'methods'             => 'POST',
            'callback'            => [$this, 'validate_key'],
            'permission_callback' => '__return_true',
        ]);

        register_rest_route('privewellness/v1', '/staff-appointments', [
            'methods'             => 'GET',
            'callback'            => [$this, 'get_staff_appointments'],
            'permission_callback' => [$this, 'validate_api_key'],
        ]);

        register_rest_route('privewellness/v1', '/connect', [
            'methods'             => 'POST',
            'callback'            => [$this, 'handle_connect'],
            'permission_callback' => [$this, 'permission_connect'],
        ]);

        // Public: lets PriveWellness confirm the plugin is installed/active and
        // whether the site is already connected (concierge onboarding). Exposes
        // no secrets.
        register_rest_route('privewellness/v1', '/status', [
            'methods'             => 'GET',
            'callback'            => [$this, 'status'],
            'permission_callback' => '__return_true',
        ]);
    }

    public function status(): WP_REST_Response
    {
        $adapter = $this->adapterFactory->getActiveAdapter();

        return new WP_REST_Response([
            'installed'      => true,
            'version'        => defined('PRIVEWELLNESS_VERSION') ? PRIVEWELLNESS_VERSION : null,
            'connected'      => (new Settings($this->adapterFactory))->is_connected(),
            'booking_system' => $adapter ? $adapter->getName() : null,
        ], 200);
    }

    public function validate_api_key(WP_REST_Request $request)
    {
        if (!$this->is_valid_api_key($request)) {
            $reason = $this->key_matches($request) ? 'Ongeldige handtekening' : 'Ongeldige sleutel';
            SyncLog::record(
                SyncLog::DIRECTION_IN,
                'Geweigerd',
                SyncLog::STATUS_REJECTED,
                403,
                $request->get_route(),
                $reason
            );

            return new WP_Error('unauthorized', 'Invalid or missing API key', ['status' => 403]);
        }
        return true;
    }

    public function validate_key(WP_REST_Request $request): WP_REST_Response
    {
        if (!$this->key_matches($request)) {
            SyncLog::record(SyncLog::DIRECTION_IN, 'Sleutel valideren', SyncLog::STATUS_REJECTED, 403, '', 'Ongeldige sleutel');

            return new WP_REST_Response(['valid' => false, 'message' => 'invalid_key'], 403);
        }

        if (!$this->is_signature_valid($request)) {
            SyncLog::record(SyncLog::DIRECTION_IN, 'Sleutel valideren', SyncLog::STATUS_REJECTED, 403, '', 'Ongeldige handtekening');

            return new WP_REST_Response(['valid' => false, 'message' => 'invalid_signature'], 403);
        }

        $adapter = $this->adapterFactory->getActiveAdapter();

        SyncLog::record(SyncLog::DIRECTION_IN, 'Sleutel valideren', SyncLog::STATUS_SUCCESS, 200);

        return new WP_REST_Response([
            'valid'          => true,
            'booking_system' => $adapter ? $adapter->getName() : null,
        ], 200);
    }

    public function handle_booking(WP_REST_Request $request): WP_REST_Response
    {
        $adapter = $this->adapterFactory->getActiveAdapter();
        if (!$adapter) {
            return new WP_REST_Response(['error' => 'No supported booking system found'], 500);
        }

        switch ($request->get_method()) {
            case 'PUT':
                return $this->handle_new_booking($request, $adapter);
            case 'DELETE':
                return $this->handle_delete_booking($request, $adapter);
            default:
                return new WP_REST_Response(['error' => 'Invalid request method'], 405);
        }
    }

    /**
     * Gate the public /connect route on a valid connect secret — either the
     * one-time connect nonce (owner self-serve flow) or the site's pairing
     * code (concierge flow). Only peeked here; handle_connect() consumes it.
     *
     * @return true|WP_Error
     */
    public function permission_connect(WP_REST_Request $request)
    {
        $params = $request->get_json_params();
        $nonce = isset($params['nonce']) ? sanitize_text_field($params['nonce']) : '';

        if ($nonce === '' || !(new Settings($this->adapterFactory))->is_connect_secret_valid($nonce)) {
            SyncLog::record(SyncLog::DIRECTION_IN, 'Koppelen', SyncLog::STATUS_REJECTED, 403, '', 'Ongeldige of ontbrekende koppelcode');

            return new WP_Error('forbidden', 'Invalid or missing connect code', ['status' => 403]);
        }

        return true;
    }

    public function handle_connect(WP_REST_Request $request): WP_REST_Response
    {
        $params = $request->get_json_params();
        $uuid = sanitize_text_field($params['uuid'] ?? '');
        $nonce = sanitize_text_field($params['nonce'] ?? '');

        if (empty($uuid) || empty($nonce)) {
            return new WP_REST_Response(['success' => false, 'message' => 'Missing uuid or nonce'], 400);
        }

        if (!preg_match('/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i', $uuid)) {
            return new WP_REST_Response(['success' => false, 'message' => 'Invalid UUID format'], 400);
        }

        $settings = new Settings($this->adapterFactory);
        if (!$settings->validate_and_consume_connect_secret($nonce)) {
            SyncLog::record(SyncLog::DIRECTION_IN, 'Koppelen', SyncLog::STATUS_REJECTED, 403, '', 'Ongeldige of verlopen koppelcode');

            return new WP_REST_Response(['success' => false, 'message' => 'Invalid or expired connect code'], 403);
        }

        update_option(Settings::OPTION_KEY, $uuid);

        $callbackUrl = sanitize_text_field($params['callback_url'] ?? '');
        if ($callbackUrl) {
            update_option('privewellness_callback_url', esc_url_raw($callbackUrl));
        }

        $adapter = $this->adapterFactory->getActiveAdapter();
        if ($adapter) {
            $adapter->onActivation($uuid);
        }

        SyncLog::record(
            SyncLog::DIRECTION_IN,
            'Koppelen',
            SyncLog::STATUS_SUCCESS,
            200,
            $uuid,
            $adapter ? $adapter->getName() : ''
        );

        return new WP_REST_Response(['success' => true, 'message' => 'Connected successfully'], 200);
    }

    public function get_staff_appointments(WP_REST_Request $request): WP_REST_Response
    {
        $adapter = $this->adapterFactory->getActiveAdapter();
        if (!$adapter) {
            return new WP_REST_Response(['error' => 'No supported booking system found'], 500);
        }

        $fromDate = sanitize_text_field($request->get_param('from_date'));
        $data = $adapter->getStaffAppointments($fromDate ?: null);
        $data['booking_system'] = $adapter->getName();

        $appointmentCount = isset($data['appointments']) && is_array($data['appointments']) ? count($data['appointments']) : 0;
        SyncLog::record(
            SyncLog::DIRECTION_IN,
            'Beschikbaarheid opgehaald',
            SyncLog::STATUS_SUCCESS,
            200,
            $fromDate ? 'vanaf ' . $fromDate : '',
            /* translators: %d: number of appointments returned */
            sprintf('%d afspraken', $appointmentCount)
        );

        return new WP_REST_Response($data);
    }

    private function handle_new_booking(WP_REST_Request $request, BookingAdapterInterface $adapter): WP_REST_Response
    {
        $params = $request->get_json_params();

        // Extra's: list of { name, quantity, price_cents }.
        $extras = [];
        if (isset($params['extras']) && is_array($params['extras'])) {
            foreach ($params['extras'] as $extra) {
                if (!is_array($extra) || !isset($extra['name'])) {
                    continue;
                }
                $extras[] = [
                    'name'        => sanitize_text_field($extra['name']),
                    'quantity'    => max(1, (int) ($extra['quantity'] ?? 1)),
                    'price_cents' => (int) ($extra['price_cents'] ?? 0),
                ];
            }
        }

        // Owner-authored notes from PriveWellness: a plain list of strings the
        // adapter appends to the appointment note.
        $ownerNotes = [];
        if (isset($params['owner_notes']) && is_array($params['owner_notes'])) {
            foreach ($params['owner_notes'] as $note) {
                $note = sanitize_textarea_field((string) $note);
                if ($note !== '') {
                    $ownerNotes[] = $note;
                }
            }
        }

        $data = [
            'owner_notes'        => $ownerNotes,
            'start_date'         => sanitize_text_field($params['start_date'] ?? ''),
            'end_date'           => sanitize_text_field($params['end_date'] ?? ''),
            'customer_email'     => sanitize_email($params['customer_email'] ?? ''),
            'customer_phone'     => sanitize_text_field($params['customer_phone'] ?? ''),
            'customer_name'      => sanitize_text_field($params['customer_name'] ?? ''),
            'booking_detail_url' => sanitize_text_field($params['booking_detail_url'] ?? ''),
            'booking_reference'  => sanitize_text_field($params['booking_reference'] ?? ''),
            'guests'             => (int) ($params['guests'] ?? 2),
            'extra_guests'       => (int) ($params['extra_guests'] ?? 0),
            'extra_children'     => (int) ($params['extra_children'] ?? 0),
            'staff_id'           => (int) ($params['staff_id'] ?? 1),
            'price'              => sanitize_text_field($params['price'] ?? '0'),
            'arrangement'        => sanitize_text_field($params['arrangement'] ?? ''),
            'extras'             => $extras,
            'total_cents'        => (int) ($params['total_cents'] ?? 0),
            'paid_cents'         => (int) ($params['paid_cents'] ?? 0),
            'payment_status'     => sanitize_text_field($params['payment_status'] ?? ''),
        ];

        // An appointment_id means "update the payment state of this already-synced
        // booking" (e.g. it just got paid) rather than create a new appointment.
        $appointmentId = (int) ($params['appointment_id'] ?? 0);
        if ($appointmentId > 0) {
            $adapter->updateAppointmentPayment($appointmentId, $data);
            SyncLog::record(
                SyncLog::DIRECTION_IN,
                'Betaling bijgewerkt',
                SyncLog::STATUS_SUCCESS,
                200,
                (string) $appointmentId,
                $adapter->getName()
            );

            return new WP_REST_Response([
                'status'         => 'payment_updated',
                'appointment_id' => $appointmentId,
                'booking_system' => $adapter->getName(),
            ], 200);
        }

        if (!$data['start_date'] || !$data['end_date'] || !$data['customer_email'] || !$data['customer_name']) {
            SyncLog::record(SyncLog::DIRECTION_IN, 'Boeking aangemaakt', SyncLog::STATUS_ERROR, 400, '', 'Ontbrekende gegevens');

            return new WP_REST_Response(['error' => 'Missing required data'], 400);
        }

        $result = $adapter->createAppointment($data);

        SyncLog::record(
            SyncLog::DIRECTION_IN,
            'Boeking aangemaakt',
            SyncLog::STATUS_SUCCESS,
            201,
            (string) ($result['appointment_id'] ?? ''),
            $adapter->getName()
        );

        return new WP_REST_Response([
            'status'         => 'booking_created',
            'appointment_id' => $result['appointment_id'],
            'customer_id'    => $result['customer_id'],
            'booking_system' => $adapter->getName(),
        ], 201);
    }

    private function handle_delete_booking(WP_REST_Request $request, BookingAdapterInterface $adapter): WP_REST_Response
    {
        $params = $request->get_json_params();
        $appointmentId = (int) ($params['appointment_id'] ?? 0);

        if (!$appointmentId) {
            SyncLog::record(SyncLog::DIRECTION_IN, 'Boeking verwijderd', SyncLog::STATUS_ERROR, 400, '', 'Ontbrekende appointment_id');

            return new WP_REST_Response(['error' => 'Missing appointment_id'], 400);
        }

        if ($adapter->deleteAppointment($appointmentId)) {
            SyncLog::record(SyncLog::DIRECTION_IN, 'Boeking verwijderd', SyncLog::STATUS_SUCCESS, 204, (string) $appointmentId, $adapter->getName());

            return new WP_REST_Response(['status' => 'deleted', 'appointment_id' => $appointmentId], 204);
        }

        SyncLog::record(SyncLog::DIRECTION_IN, 'Boeking verwijderd', SyncLog::STATUS_ERROR, 400, (string) $appointmentId, 'Niet gevonden of niet verwijderbaar');

        return new WP_REST_Response(['error' => 'Appointment not found or could not be deleted'], 400);
    }

    private function is_valid_api_key(WP_REST_Request $request): bool
    {
        return $this->key_matches($request) && $this->is_signature_valid($request);
    }

    private function key_matches(WP_REST_Request $request): bool
    {
        $key = sanitize_text_field((string) $request->get_header('x-api-key'));
        $stored = get_option(Settings::OPTION_KEY);
        return $stored && hash_equals($stored, $key);
    }

    /**
     * Requests must carry a fresh HMAC signature over the request itself,
     * proving they were built by the PriveWellness platform just now. The
     * connection key alone (e.g. lifted from a captured request) is not
     * enough, and a captured signature expires after the replay window.
     *
     * Message: "{timestamp}\n{METHOD}\n{route}\n{body}", HMAC-SHA256 keyed
     * with the connection key. Window is ±5 minutes, filterable via
     * `privewellness_signature_ttl` for hosts with clock drift.
     */
    private function is_signature_valid(WP_REST_Request $request): bool
    {
        $stored = (string) get_option(Settings::OPTION_KEY);
        $timestamp = sanitize_text_field((string) $request->get_header('x-pw-timestamp'));
        $signature = strtolower(sanitize_text_field((string) $request->get_header('x-pw-signature')));

        $ttl = (int) apply_filters('privewellness_signature_ttl', 5 * MINUTE_IN_SECONDS);
        if ($stored === '' || $timestamp === '' || $signature === '' || abs(time() - (int) $timestamp) > $ttl) {
            return false;
        }

        $message = $timestamp . "\n" . $request->get_method() . "\n" . $request->get_route() . "\n" . $request->get_body();

        return hash_equals(hash_hmac('sha256', $message, $stored), $signature);
    }
}
