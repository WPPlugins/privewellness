<?php

namespace PriveWellness\Adapter;

defined('ABSPATH') || exit;

/*
 * This adapter integrates directly with the Bookly plugin's own database tables
 * (Bookly exposes no public API). Table names are interpolated from
 * $wpdb->prefix, all user-supplied values pass through $wpdb->prepare(), and
 * results are request-scoped — so the direct-query, prefix-interpolation and
 * no-cache sniffs are acknowledged and intentionally suppressed for this file.
 */
// phpcs:disable WordPress.DB.DirectDatabaseQuery.DirectQuery, WordPress.DB.DirectDatabaseQuery.NoCaching, WordPress.DB.PreparedSQL.InterpolatedNotPrepared

class BooklyAdapter implements BookingAdapterInterface
{
    private const PLUGIN_FILE = 'bookly-responsive-appointment-booking-tool/main.php';
    private const SERVICE_NAME = 'privewellness.nl (niet aanpassen)';
    private const EMAIL_RECIPIENT = '6d3f52cc766532ce4830927e97a467fa@inbound.postmarkapp.com';

    public function getName(): string
    {
        return 'bookly';
    }

    public function getLabel(): string
    {
        return 'Bookly';
    }

    public function isAvailable(): bool
    {
        return in_array(self::PLUGIN_FILE, (array) get_option('active_plugins', []), true);
    }

    public function createAppointment(array $data): array
    {
        global $wpdb;
        $prefix = $wpdb->prefix;

        $customer_id = $wpdb->get_var(
            $wpdb->prepare("SELECT id FROM {$prefix}bookly_customers WHERE email = %s", $data['customer_email'])
        );

        if (!$customer_id) {
            $wpdb->insert("{$prefix}bookly_customers", [
                'full_name' => $data['customer_name'],
                'email'     => $data['customer_email'],
                'phone'     => $data['customer_phone'],
            ]);
            $customer_id = $wpdb->insert_id;
        }

        $wpdb->insert("{$prefix}bookly_appointments", [
            'staff_id'      => $data['staff_id'],
            'service_id'    => $this->getServiceId(),
            'start_date'    => $data['start_date'],
            'end_date'      => $data['end_date'],
            'created_from'  => 'privewellness.nl',
            'internal_note' => 'beheer boeking op privewellness.nl: ' . $data['booking_detail_url'],
        ]);
        $appointment_id = $wpdb->insert_id;

        $wpdb->insert("{$prefix}bookly_customer_appointments", [
            'customer_id'       => $customer_id,
            'appointment_id'    => $appointment_id,
            'status'            => 'approved',
            'created_from'      => 'privewellness.nl',
            'number_of_persons' => $data['guests'],
        ]);

        return ['appointment_id' => (int) $appointment_id, 'customer_id' => (int) $customer_id];
    }

    public function deleteAppointment(int $appointmentId): bool
    {
        global $wpdb;
        $prefix = $wpdb->prefix;

        $wpdb->delete("{$prefix}bookly_customer_appointments", ['appointment_id' => $appointmentId]);
        return (bool) $wpdb->delete("{$prefix}bookly_appointments", ['id' => $appointmentId]);
    }

    public function getStaffAppointments(?string $fromDate = null): array
    {
        global $wpdb;
        $prefix = $wpdb->prefix;

        // The date filter is always a bound parameter (no SQL built from
        // variables): when no $fromDate is given we bind a far-past sentinel so
        // the extra condition is a harmless no-op on top of the NOW() floor.
        $fromBound = $fromDate ?: '1000-01-01 00:00:00';

        $staffMembers = $wpdb->get_results(
            "SELECT s.id AS staff_id, s.full_name AS staff_name, s.attachment_id FROM {$prefix}bookly_staff s"
        );

        $result = [];

        foreach ($staffMembers as $staff) {
            $image = $this->resolveStaffImage($staff->attachment_id);

            $appointments = $wpdb->get_results($wpdb->prepare(
                "SELECT a.id, a.start_date, a.end_date, p.total AS full_price, c.full_name AS customer_name
                 FROM {$prefix}bookly_appointments a
                 LEFT JOIN {$prefix}bookly_customer_appointments ca ON a.id = ca.appointment_id
                 LEFT JOIN {$prefix}bookly_customers c ON ca.customer_id = c.id
                 LEFT JOIN {$prefix}bookly_payments p ON ca.payment_id = p.id
                 WHERE a.staff_id = %d AND ca.status = 'approved' AND a.start_date >= NOW() AND a.start_date >= %s
                 ORDER BY a.start_date",
                $staff->staff_id,
                $fromBound
            ));

            $scheduleItems = $wpdb->get_results($wpdb->prepare(
                "SELECT id, day_index, start_time, end_time FROM {$prefix}bookly_staff_schedule_items WHERE staff_id = %d",
                $staff->staff_id
            ));

            $workingHours = [];
            foreach ($scheduleItems as $item) {
                $breaks = $wpdb->get_results($wpdb->prepare(
                    "SELECT start_time, end_time FROM {$prefix}bookly_schedule_item_breaks WHERE staff_schedule_item_id = %d",
                    $item->id
                ));
                $workingHours[] = [
                    'day_index'  => $item->day_index,
                    'start_time' => $item->start_time,
                    'end_time'   => $item->end_time,
                    'breaks'     => $breaks,
                ];
            }

            $services = $wpdb->get_results($wpdb->prepare(
                "SELECT s.id, s.title, ss.price, s.duration, s.slot_length, s.units_min, s.units_max
                 FROM {$prefix}bookly_services s
                 INNER JOIN {$prefix}bookly_staff_services ss ON s.id = ss.service_id
                 WHERE ss.staff_id = %d",
                $staff->staff_id
            ));

            $result[] = [
                'staff_id'      => $staff->staff_id,
                'staff_name'    => $staff->staff_name,
                'appointments'  => $appointments,
                'working_hours' => $workingHours,
                'image'         => $image,
                'services'      => $services,
            ];
        }

        return [
            'staffs'   => $result,
            'settings' => [
                'time_slot_length' => get_option('bookly_gen_time_slot_length', '15'),
            ],
        ];
    }

    public function onActivation(string $apiKey): void
    {
        global $wpdb;
        $prefix = $wpdb->prefix;

        if (!$this->getServiceId()) {
            $wpdb->insert("{$prefix}bookly_services", [
                'title'      => self::SERVICE_NAME,
                'duration'   => 3600,
                'price'      => 0,
                'visibility' => 'private',
                'color'      => '#B48C4A',
            ]);
        }

        if (!empty($apiKey)) {
            $this->createNotification('new', $apiKey);
            $this->createNotification('canceled', $apiKey);
        }
    }

    public function onDeactivation(): void
    {
        global $wpdb;
        $prefix = $wpdb->prefix;

        $wpdb->query($wpdb->prepare(
            "DELETE FROM {$prefix}bookly_services WHERE title = %s",
            self::SERVICE_NAME
        ));

        $wpdb->query(
            "DELETE FROM {$prefix}bookly_notifications WHERE name IN (
                'Nieuwe boeking privewellness.nl (niet aanpassen)',
                'Boeking geannuleerd privewellness.nl (niet aanpassen)'
            )"
        );
    }

    public function registerEventListeners(): void
    {
        // Bookly uses email notifications (Postmark relay) — no action hooks to register.
    }

    public function getServiceId(): ?int
    {
        global $wpdb;
        $id = $wpdb->get_var($wpdb->prepare(
            "SELECT id FROM {$wpdb->prefix}bookly_services WHERE title = %s",
            self::SERVICE_NAME
        ));
        return $id ? (int) $id : null;
    }

    private function createNotification(string $type, string $apiKey): void
    {
        global $wpdb;
        $prefix = $wpdb->prefix;
        $originUrl = site_url();
        $integrationName = 'bookly';
        $isNew = $type === 'new';

        $title = $isNew
            ? 'Nieuwe boeking privewellness.nl (niet aanpassen)'
            : 'Boeking geannuleerd privewellness.nl (niet aanpassen)';

        $eventType = $isNew ? 'new_booking' : 'ca_status_changed';
        $statusText = $isNew ? 'new' : 'canceled';

        $message = "{client_first_name} {client_last_name}\n"
            . "{appointment_date} {appointment_time}\n"
            . "{appointment_end_date} {appointment_end_time}\n"
            . "{appointment_id}\n"
            . "{amount_paid}\n"
            . "{staff_name}\n"
            . "{$statusText}\n"
            . "{$apiKey}\n"
            . "{$originUrl}\n"
            . "{$integrationName}";

        $exists = $wpdb->get_var($wpdb->prepare(
            "SELECT id FROM {$prefix}bookly_notifications WHERE name = %s",
            $title
        ));

        if ($exists) {
            $wpdb->update("{$prefix}bookly_notifications", ['message' => $message], ['id' => $exists]);
            return;
        }

        $wpdb->insert("{$prefix}bookly_notifications", [
            'name'              => $title,
            'type'              => $eventType,
            'active'            => 1,
            'to_custom'         => 1,
            'custom_recipients' => self::EMAIL_RECIPIENT,
            'subject'           => $title,
            'message'           => $message,
            'gateway'           => 'email',
        ]);
    }

    private function resolveStaffImage(?string $attachmentId): ?string
    {
        if (empty($attachmentId)) {
            return null;
        }

        global $wpdb;
        $image = $wpdb->get_var(
            $wpdb->prepare("SELECT guid FROM {$wpdb->prefix}posts WHERE ID = %d", $attachmentId)
        );

        if (!$image) {
            return null;
        }

        $siteParsed = wp_parse_url(get_site_url());
        $imageParsed = wp_parse_url($image);

        if (isset($imageParsed['host'], $siteParsed['host']) && $imageParsed['host'] !== $siteParsed['host']) {
            $image = $siteParsed['scheme'] . '://' . $siteParsed['host']
                . (isset($siteParsed['port']) ? ':' . $siteParsed['port'] : '')
                . $imageParsed['path'];
        }

        return $image;
    }
}
