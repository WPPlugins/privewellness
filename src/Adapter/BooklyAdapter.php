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

        // The chosen arrangement maps to the owner's matching Bookly service
        // (Basic/Love/Luxury/…) so the appointment reads as that service; falls
        // back to the generic privewellness service when there's no match.
        $service_id = $this->resolveServiceId($data['arrangement'] ?? '');

        // Size the service so the owner can edit the synced guest count: Bookly
        // validates persons against the service's capacity_max, which defaults to
        // 1. Raise it to the unit's max party size (never lower an owner's higher
        // value).
        $persons = max(1, (int) ($data['guests'] ?? 1));
        $this->ensureServiceCapacity($service_id, max($persons, (int) ($data['unit_max_guests'] ?? 0)));

        $wpdb->insert("{$prefix}bookly_appointments", [
            'staff_id'      => $data['staff_id'],
            'service_id'    => $service_id,
            'start_date'    => $data['start_date'],
            'end_date'      => $data['end_date'],
            'created_from'  => 'privewellness.nl',
            'internal_note' => $this->buildInternalNote($data),
        ]);
        $appointment_id = $wpdb->insert_id;

        $wpdb->insert("{$prefix}bookly_customer_appointments", [
            'customer_id'       => $customer_id,
            'appointment_id'    => $appointment_id,
            'status'            => 'approved',
            'created_from'      => 'privewellness.nl',
            'number_of_persons' => $persons,
            'extras'            => $this->mapExtras($data['extras'] ?? []),
            'notes'             => $this->buildCustomerNote($data),
        ]);
        $customer_appointment_id = (int) $wpdb->insert_id;

        // Record the payment so the owner sees the real amount (and full/partial)
        // instead of "0,00 paid".
        $this->writePayment($customer_appointment_id, null, $data);

        return ['appointment_id' => (int) $appointment_id, 'customer_id' => (int) $customer_id];
    }

    public function updateAppointmentPayment(int $appointmentId, array $data): bool
    {
        global $wpdb;
        $prefix = $wpdb->prefix;

        $row = $wpdb->get_row($wpdb->prepare(
            "SELECT id, payment_id FROM {$prefix}bookly_customer_appointments WHERE appointment_id = %d",
            $appointmentId
        ));
        if (!$row) {
            return false;
        }

        $this->writePayment((int) $row->id, $row->payment_id ? (int) $row->payment_id : null, $data);

        // Refresh the note so the paid amount / status stays current.
        $wpdb->update(
            "{$prefix}bookly_appointments",
            ['internal_note' => $this->buildInternalNote($data)],
            ['id' => $appointmentId]
        );

        return true;
    }

    /**
     * Create or update the Bookly payment row for a customer-appointment and link
     * it. Drives the "X / Y paid" the owner sees in Bookly.
     *
     * @param array<string, mixed> $data
     */
    private function writePayment(int $customerAppointmentId, ?int $existingPaymentId, array $data): void
    {
        global $wpdb;
        $prefix = $wpdb->prefix;

        $total = round(((int) ($data['total_cents'] ?? 0)) / 100, 2);
        $paid  = round(((int) ($data['paid_cents'] ?? 0)) / 100, 2);
        $status = $data['payment_status'] ?? '';

        if ($status === 'paid') {
            $paidType = 'in_full';
            $payStatus = 'completed';
        } elseif ($status === 'partial_payment') {
            $paidType = 'deposit';
            $payStatus = 'completed';
        } else {
            $paidType = 'in_full';
            $payStatus = 'pending';
        }

        $fields = [
            'type'       => 'local',
            'total'      => $total,
            'tax'        => 0,
            'paid'       => $paid,
            'paid_type'  => $paidType,
            'status'     => $payStatus,
            'details'    => $this->buildPaymentDetails($data, $total, $paid),
            'updated_at' => current_time('mysql'),
        ];

        if ($existingPaymentId) {
            $wpdb->update("{$prefix}bookly_payments", $fields, ['id' => $existingPaymentId]);
            return;
        }

        $fields['created_at'] = current_time('mysql');
        $wpdb->insert("{$prefix}bookly_payments", $fields);
        $payment_id = (int) $wpdb->insert_id;

        $wpdb->update(
            "{$prefix}bookly_customer_appointments",
            ['payment_id' => $payment_id],
            ['id' => $customerAppointmentId]
        );
    }

    /**
     * Grow the service's capacity_max to at least $minCapacity so a synced
     * multi-guest booking can be edited by the owner (Bookly rejects saving an
     * appointment whose persons exceed the service capacity). Never lowers an
     * owner's existing higher capacity.
     */
    private function ensureServiceCapacity(int $serviceId, int $minCapacity): void
    {
        if ($serviceId <= 0 || $minCapacity <= 1) {
            return;
        }

        global $wpdb;
        $prefix = $wpdb->prefix;

        $wpdb->query($wpdb->prepare(
            "UPDATE {$prefix}bookly_services SET capacity_max = %d WHERE id = %d AND capacity_max < %d",
            $minCapacity,
            $serviceId,
            $minCapacity
        ));
    }

    /**
     * The owner's matching Bookly service for an arrangement name, falling back to
     * the generic privewellness service (then any service) so service_id is valid.
     */
    private function resolveServiceId(string $arrangement): int
    {
        global $wpdb;
        $prefix = $wpdb->prefix;

        $arrangement = trim($arrangement);
        if ($arrangement !== '') {
            // Match the owner's existing Bookly service for this arrangement.
            // Case-insensitive + whitespace-tolerant so "Basis" still matches
            // "basis" / "Basis " etc. (never creates a service).
            $id = $wpdb->get_var($wpdb->prepare(
                "SELECT id FROM {$prefix}bookly_services
                 WHERE LOWER(TRIM(title)) = LOWER(TRIM(%s))
                 ORDER BY id LIMIT 1",
                $arrangement
            ));
            if ($id) {
                return (int) $id;
            }
        }

        $generic = $this->getServiceId();
        if ($generic) {
            return $generic;
        }

        $any = $wpdb->get_var("SELECT id FROM {$prefix}bookly_services ORDER BY id LIMIT 1");
        return $any ? (int) $any : 0;
    }

    /**
     * Bookly Service-Extras JSON ({ "<extra_id>": <qty> }) for the booking's
     * extra's, matched by name. Returns '[]' when Bookly Pro / a match is absent.
     *
     * @param array<int, array<string, mixed>> $extras
     */
    private function mapExtras(array $extras): string
    {
        global $wpdb;
        $prefix = $wpdb->prefix;

        if (!$extras) {
            return '[]';
        }
        $table = $wpdb->get_var($wpdb->prepare('SHOW TABLES LIKE %s', $prefix . 'bookly_service_extras'));
        if (!$table) {
            return '[]';
        }

        $mapped = [];
        foreach ($extras as $extra) {
            $name = isset($extra['name']) ? trim((string) $extra['name']) : '';
            if ($name === '') {
                continue;
            }
            $id = $wpdb->get_var($wpdb->prepare(
                "SELECT id FROM {$prefix}bookly_service_extras WHERE title = %s LIMIT 1",
                $name
            ));
            if ($id) {
                $mapped[(string) (int) $id] = max(1, (int) ($extra['quantity'] ?? 1));
            }
        }

        return $mapped ? wp_json_encode($mapped) : '[]';
    }

    /**
     * @param array<string, mixed> $data
     */
    private function buildPaymentDetails(array $data, float $total, float $paid): string
    {
        $items = [];
        if (!empty($data['arrangement'])) {
            $items[] = ['type' => 'service', 'service_name' => (string) $data['arrangement']];
        }
        foreach (($data['extras'] ?? []) as $extra) {
            if (!empty($extra['name'])) {
                $items[] = [
                    'type'     => 'extra',
                    'name'     => (string) $extra['name'],
                    'quantity' => (int) ($extra['quantity'] ?? 1),
                    'price'    => round(((int) ($extra['price_cents'] ?? 0)) / 100, 2),
                ];
            }
        }

        return (string) wp_json_encode([
            'source' => 'privewellness.nl',
            'items'  => $items,
            'total'  => $total,
            'paid'   => $paid,
        ]);
    }

    /**
     * Human-readable breakdown shown on the Bookly appointment (internal note).
     *
     * @param array<string, mixed> $data
     */
    private function buildInternalNote(array $data): string
    {
        // Make the origin obvious at the very top of the note.
        $lines = ['── Boeking via PriveWellness.nl ──'];
        if (!empty($data['arrangement'])) {
            $lines[] = 'Arrangement: ' . $data['arrangement'];
        }
        $extraLines = [];
        foreach (($data['extras'] ?? []) as $extra) {
            if (!empty($extra['name'])) {
                $qty = max(1, (int) ($extra['quantity'] ?? 1));
                $extraLines[] = $extra['name'] . ($qty > 1 ? " ({$qty}x)" : '');
            }
        }
        if ($extraLines) {
            $lines[] = "Extra's: " . implode(', ', $extraLines);
        }

        $guests = (int) ($data['guests'] ?? 0);
        if ($guests > 0) {
            $lines[] = 'Gasten: ' . $guests;
        }

        $total = round(((int) ($data['total_cents'] ?? 0)) / 100, 2);
        $paid  = round(((int) ($data['paid_cents'] ?? 0)) / 100, 2);
        $status = $data['payment_status'] ?? '';
        $label = $status === 'paid' ? 'volledig betaald' : ($status === 'partial_payment' ? 'aanbetaling' : 'nog niet betaald');
        $lines[] = sprintf('Totaal: € %s — Betaald: € %s (%s)', number_format($total, 2, ',', '.'), number_format($paid, 2, ',', '.'), $label);

        // Owner-authored notes from PriveWellness, so they surface in Bookly too.
        $ownerNotes = array_values(array_filter(array_map(
            static fn ($n): string => trim((string) $n),
            (array) ($data['owner_notes'] ?? [])
        )));
        if ($ownerNotes) {
            $lines[] = '';
            $lines[] = 'Notities (toevoegen/wijzigen op privewellness.nl — zie boekingslink hieronder):';
            foreach ($ownerNotes as $note) {
                $lines[] = '• ' . $note;
            }
        }

        if (!empty($data['booking_detail_url'])) {
            $lines[] = 'Beheer op privewellness.nl: ' . $data['booking_detail_url'];
        }

        return implode("\n", $lines);
    }

    /**
     * @param array<string, mixed> $data
     */
    private function buildCustomerNote(array $data): string
    {
        $parts = [];
        if (!empty($data['arrangement'])) {
            $parts[] = (string) $data['arrangement'];
        }
        foreach (($data['extras'] ?? []) as $extra) {
            if (!empty($extra['name'])) {
                $parts[] = (string) $extra['name'];
            }
        }

        return implode(' + ', $parts);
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

            // For BLOCKING we care about occupancy, not who booked it: return every
            // appointment on this staff's calendar that isn't cancelled/rejected,
            // INCLUDING manual blocks with no customer (owner-created holds for
            // bookings taken elsewhere, e.g. privesauna.nl — these have no
            // customer_appointments row, so the old `ca.status = 'approved'` filter
            // silently dropped them and left the slot bookable on our side).
            // GROUP BY collapses the extra rows a multi-customer appointment yields.
            $appointments = $wpdb->get_results($wpdb->prepare(
                "SELECT a.id, a.start_date, a.end_date,
                        COALESCE(MAX(p.total), 0) AS full_price,
                        COALESCE(MAX(c.full_name), '') AS customer_name
                 FROM {$prefix}bookly_appointments a
                 LEFT JOIN {$prefix}bookly_customer_appointments ca ON a.id = ca.appointment_id
                 LEFT JOIN {$prefix}bookly_customers c ON ca.customer_id = c.id
                 LEFT JOIN {$prefix}bookly_payments p ON ca.payment_id = p.id
                 WHERE a.staff_id = %d AND a.start_date >= NOW() AND a.start_date >= %s
                   AND (ca.status IS NULL OR ca.status NOT IN ('cancelled', 'rejected'))
                 GROUP BY a.id, a.start_date, a.end_date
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
