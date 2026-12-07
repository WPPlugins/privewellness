<?php

namespace PriveWellness\Adapter;

defined('ABSPATH') || exit;

/*
 * This adapter integrates directly with the Booknetic plugin's own database
 * tables (Booknetic exposes no public API). Table names are interpolated from
 * $wpdb->prefix, all user-supplied values pass through $wpdb->prepare(), and
 * results are request-scoped — so the direct-query, prefix-interpolation and
 * no-cache sniffs are acknowledged and intentionally suppressed for this file.
 */
// phpcs:disable WordPress.DB.DirectDatabaseQuery.DirectQuery, WordPress.DB.DirectDatabaseQuery.NoCaching, WordPress.DB.PreparedSQL.InterpolatedNotPrepared

class BookneticAdapter implements BookingAdapterInterface
{
    private const PLUGIN_FILE = 'booknetic/init.php';
    private const SERVICE_NAME = 'PriveWellness Sync (niet aanpassen)';

    public function getName(): string
    {
        return 'booknetic';
    }

    public function getLabel(): string
    {
        return 'Booknetic';
    }

    public function isAvailable(): bool
    {
        $active = $this->activePlugins();

        // Fast path: the canonical install (booknetic/init.php).
        if (in_array(self::PLUGIN_FILE, $active, true)) {
            return true;
        }

        // Any other Booknetic edition/version: "booknetic" anywhere in an ACTIVE
        // plugin's path covers booknetic-pro/, fs-booknetic/, alt main-file names,
        // etc., without false-positiving on a merely-installed (deactivated) copy.
        foreach ($active as $plugin) {
            if (stripos((string) $plugin, 'booknetic') !== false) {
                return true;
            }
        }

        // Booknetic is loaded at runtime under its own namespace, whatever the
        // plugin folder/main-file is named. (Not a DB-table check — bkntc_* tables
        // linger after an uninstall and would false-positive.)
        if (class_exists('\BookneticApp\Providers\Core\Bootstrap', false)) {
            return true;
        }

        // Last resort: a Booknetic folder is physically present in the plugins
        // directory (its main file declares "Booknetic"), even if it registers
        // under a name we didn't match above.
        return $this->bookneticFolderInstalled();
    }

    /**
     * Whether a Booknetic plugin folder exists in the WordPress plugins directory
     * — confirmed by a "Booknetic" Plugin Name header so a coincidental folder
     * name doesn't match. Catches odd folder names the active-plugins scan misses.
     */
    private function bookneticFolderInstalled(): bool
    {
        if (!defined('WP_PLUGIN_DIR')) {
            return false;
        }

        foreach ((array) glob(WP_PLUGIN_DIR . '/*booknetic*', GLOB_ONLYDIR) as $dir) {
            foreach ((array) glob($dir . '/*.php') as $file) {
                $header = (string) @file_get_contents($file, false, null, 0, 2048);
                if (stripos($header, 'Plugin Name:') !== false && stripos($header, 'booknetic') !== false) {
                    return true;
                }
            }
        }

        return false;
    }

    /**
     * Active plugins, including network-activated ones on multisite (which are
     * NOT in the per-site `active_plugins` option).
     *
     * @return string[]
     */
    private function activePlugins(): array
    {
        $active = (array) get_option('active_plugins', []);
        if (is_multisite()) {
            $active = array_merge($active, array_keys((array) get_site_option('active_sitewide_plugins', [])));
        }

        return $active;
    }

    public function createAppointment(array $data): array
    {
        global $wpdb;
        $prefix = $wpdb->prefix;

        $nameParts = explode(' ', $data['customer_name'], 2);
        $firstName = $nameParts[0];
        $lastName = $nameParts[1] ?? '';

        $customer_id = $wpdb->get_var(
            $wpdb->prepare("SELECT id FROM {$prefix}bkntc_customers WHERE email = %s", $data['customer_email'])
        );

        if (!$customer_id) {
            $wpdb->insert("{$prefix}bkntc_customers", [
                'first_name'   => $firstName,
                'last_name'    => $lastName,
                'email'        => $data['customer_email'],
                'phone_number' => $data['customer_phone'],
                'created_at'   => gmdate('Y-m-d'),
            ]);
            $customer_id = $wpdb->insert_id;
        }

        // The platform sends local (site) time; Booknetic stores real UTC epochs
        // and shows them in the WordPress timezone.
        $startsAt = $this->toEpoch($data['start_date']);
        $endsAt = $this->toEpoch($data['end_date']);

        $wpdb->insert("{$prefix}bkntc_appointments", [
            'service_id'  => $this->resolveServiceId($data['arrangement'] ?? ''),
            'staff_id'    => $data['staff_id'],
            'customer_id' => $customer_id,
            'starts_at'   => $startsAt,
            'ends_at'     => $endsAt,
            'busy_from'   => $startsAt,
            'busy_to'     => $endsAt,
            'status'      => 'approved',
            'weight'      => $data['guests'],
            'note'        => $this->buildNote($data),
            'created_at'  => time(),
        ]);
        $appointment_id = $wpdb->insert_id;

        return ['appointment_id' => (int) $appointment_id, 'customer_id' => (int) $customer_id];
    }

    public function updateAppointmentPayment(int $appointmentId, array $data): bool
    {
        global $wpdb;
        // Booknetic has no separate payment row we own; surface the paid amount /
        // arrangement / extra's on the appointment note so the owner still sees it.
        return (bool) $wpdb->update(
            "{$wpdb->prefix}bkntc_appointments",
            ['note' => $this->buildNote($data)],
            ['id' => $appointmentId]
        );
    }

    /**
     * Readable summary (arrangement, extra's, paid amount) for the appointment note.
     *
     * @param array<string, mixed> $data
     */
    private function buildNote(array $data): string
    {
        // Make the origin obvious at the very top of the note.
        $lines = ['── Boeking via PriveWellness.nl ──'];
        if (!empty($data['arrangement'])) {
            $lines[] = 'Arrangement: ' . $data['arrangement'];
        }
        $extras = [];
        foreach (($data['extras'] ?? []) as $extra) {
            if (!empty($extra['name'])) {
                $qty = max(1, (int) ($extra['quantity'] ?? 1));
                $extras[] = $extra['name'] . ($qty > 1 ? " ({$qty}x)" : '');
            }
        }
        if ($extras) {
            $lines[] = "Extra's: " . implode(', ', $extras);
        }
        if (isset($data['total_cents'], $data['paid_cents'])) {
            $total = number_format(((int) $data['total_cents']) / 100, 2, ',', '.');
            $paid = number_format(((int) $data['paid_cents']) / 100, 2, ',', '.');
            $status = $data['payment_status'] ?? '';
            $label = $status === 'paid' ? 'volledig betaald' : ($status === 'partial_payment' ? 'aanbetaling' : 'nog niet betaald');
            $lines[] = "Totaal: € {$total} — Betaald: € {$paid} ({$label})";
        }

        // Owner-authored notes from PriveWellness, so they surface in Booknetic too.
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
     * Local (site) date-time → the UTC epoch Booknetic stores. Booknetic itself
     * converts with the WordPress timezone (Date::epoch); strtotime() would read
     * the time as UTC, because WordPress sets PHP's default timezone to UTC.
     */
    private function toEpoch(string $localDateTime): int
    {
        return (new \DateTimeImmutable($localDateTime, wp_timezone()))->getTimestamp();
    }

    /** Booknetic's UTC epoch → local (site) 'Y-m-d H:i:s', the platform's wire format. */
    private function toLocal(int $epoch): string
    {
        return (new \DateTimeImmutable('@' . $epoch))->setTimezone(wp_timezone())->format('Y-m-d H:i:s');
    }

    public function deleteAppointment(int $appointmentId): bool
    {
        global $wpdb;
        return (bool) $wpdb->delete("{$wpdb->prefix}bkntc_appointments", ['id' => $appointmentId]);
    }

    /** @var array<string, bool> per-request cache for tableHasColumn() */
    private array $columnCache = [];

    public function getStaffAppointments(?string $fromDate = null): array
    {
        global $wpdb;
        $prefix = $wpdb->prefix;

        $fromTimestamp = $fromDate ? $this->toEpoch($fromDate) : time();
        // Holidays and special days are dates, not timestamps: block from this day on.
        $fromDay = substr($this->toLocal($fromTimestamp), 0, 10);

        $staffMembers = $wpdb->get_results(
            "SELECT id AS staff_id, name AS staff_name, profile_image, locations FROM {$prefix}bkntc_staff WHERE is_active = 1"
        );

        $result = [];

        foreach ($staffMembers as $staff) {
            // Occupancy, not the session: busy_from/busy_to carry the service's
            // buffer before/after (Booknetic fills them on every appointment), and
            // an appointment counts until its busy window has ENDED, so a session
            // that is already running stays blocked instead of dropping out of the
            // feed the moment it starts.
            // Epochs are turned into local (site) time here, not with FROM_UNIXTIME:
            // that uses MySQL's session timezone, which needn't be the site's.
            $appointments = $wpdb->get_results($wpdb->prepare(
                "SELECT a.id,
                        COALESCE(a.busy_from, a.starts_at) AS start_date,
                        COALESCE(a.busy_to, a.ends_at) AS end_date,
                        COALESCE(a.paid_amount, 0) AS full_price,
                        COALESCE(CONCAT(c.first_name, ' ', c.last_name), '') AS customer_name
                 FROM {$prefix}bkntc_appointments a
                 LEFT JOIN {$prefix}bkntc_customers c ON a.customer_id = c.id
                 WHERE a.staff_id = %d AND COALESCE(a.busy_to, a.ends_at) >= %d
                   AND a.status NOT IN ('cancelled', 'rejected')
                 ORDER BY a.starts_at",
                $staff->staff_id,
                $fromTimestamp
            ));
            foreach ($appointments as $appointment) {
                $appointment->start_date = $this->toLocal((int) $appointment->start_date);
                $appointment->end_date = $this->toLocal((int) $appointment->end_date);
            }

            $workingHours = $this->getWorkingHours((int) $staff->staff_id);

            $services = $wpdb->get_results($wpdb->prepare(
                "SELECT s.id, s.name AS title, s.price, s.duration * 60 AS duration,
                        s.timeslot_length AS slot_length, 1 AS units_min, s.max_capacity AS units_max
                 FROM {$prefix}bkntc_services s
                 INNER JOIN {$prefix}bkntc_service_staff ss ON s.id = ss.service_id
                 WHERE ss.staff_id = %d AND s.is_active = 1",
                $staff->staff_id
            ));

            // Blocked time that is NOT an appointment: holidays (whole days off) and
            // special days (a closed day, or hours that differ from the weekly
            // timesheet). Without these a slot looks free on PriveWellness while
            // Booknetic would refuse it. Same wire shape as an appointment, with a
            // stable synthetic id so the platform can update/remove the block later.
            $serviceIds = array_map(static fn ($s) => (int) $s->id, $services);
            $locationIds = $this->staffLocationIds($staff);
            $blocks = array_merge(
                $this->holidayBlocks((int) $staff->staff_id, $serviceIds, $locationIds, $fromDay),
                $this->specialDayBlocks((int) $staff->staff_id, $serviceIds, $locationIds, $fromDay)
            );

            $image = !empty($staff->profile_image) ? $staff->profile_image : null;
            if ($image && !str_starts_with($image, 'http')) {
                $image = get_site_url() . '/' . ltrim($image, '/');
            }

            $result[] = [
                'staff_id'      => $staff->staff_id,
                'staff_name'    => $staff->staff_name,
                'appointments'  => array_merge($appointments, $blocks),
                'working_hours' => $workingHours,
                'image'         => $image,
                'services'      => $services,
            ];
        }

        return [
            'staffs'   => $result,
            'settings' => [
                'time_slot_length' => get_option('bkntc_default_timeslot_length', '15'),
            ],
        ];
    }

    /**
     * Booknetic holidays from $fromDay on that apply to this staff member, each as a
     * full-day block.
     *
     * @param int[] $serviceIds
     * @param int[] $locationIds
     * @return object[]
     */
    private function holidayBlocks(int $staffId, array $serviceIds, array $locationIds, string $fromDay): array
    {
        global $wpdb;
        $table = $wpdb->prefix . 'bkntc_holidays';
        if (!$this->tableExists($table)) {
            return [];
        }

        $rows = $wpdb->get_results($wpdb->prepare(
            "SELECT id, date FROM {$table}
             WHERE date >= %s AND " . $this->scopeClause($table, $staffId, $serviceIds, $locationIds, true) . '
             ORDER BY date, id',
            $fromDay
        ));

        $blocks = [];
        foreach ($rows as $row) {
            $blocks[] = $this->block('holiday-' . $row->id, substr((string) $row->date, 0, 10), '00:00', '23:59', 'Gesloten (vrije dag)');
        }

        return $blocks;
    }

    /**
     * Booknetic special days from $fromDay on that apply to this staff member,
     * turned into the windows the platform must treat as closed.
     *
     * @param int[] $serviceIds
     * @param int[] $locationIds
     * @return object[]
     */
    private function specialDayBlocks(int $staffId, array $serviceIds, array $locationIds, string $fromDay): array
    {
        global $wpdb;
        $table = $wpdb->prefix . 'bkntc_special_days';
        if (!$this->tableExists($table)) {
            return [];
        }

        $rows = $wpdb->get_results($wpdb->prepare(
            "SELECT id, date, timesheet FROM {$table}
             WHERE date >= %s AND " . $this->scopeClause($table, $staffId, $serviceIds, $locationIds, false) . '
             ORDER BY date, id',
            $fromDay
        ));
        if (!$rows) {
            return [];
        }

        $weekly = $this->weeklySchedule($staffId);

        $byDate = [];
        foreach ($rows as $row) {
            $byDate[substr((string) $row->date, 0, 10)][] = $row;
        }

        $blocks = [];
        foreach ($byDate as $day => $dayRows) {
            foreach ($this->closedWindowsForSpecialDay($day, $dayRows, $weekly) as $i => $window) {
                $blocks[] = $this->block('special-' . $dayRows[0]->id . '-' . ($i + 1), $day, $window[0], $window[1], $window[2]);
            }
        }

        return $blocks;
    }

    /**
     * The parts of one date that are closed because of its special-day rows, as
     * [from, to, label] windows in HH:MM. Mirrors Booknetic's TimeSheetService:
     * any day_off row closes the whole day; otherwise the open ranges of all rows
     * are merged and their breaks unioned, and whatever the normal weekly hours
     * cover outside those ranges is closed. A special day on a weekday that is
     * normally closed adds nothing — the platform has no availability there anyway.
     *
     * @param object[] $rows special_days rows for this one date
     * @param array<int, array<string, mixed>> $weekly decoded weekly timesheet, Mon = 0
     * @return array<int, array{0: string, 1: string, 2: string}>
     */
    private function closedWindowsForSpecialDay(string $day, array $rows, array $weekly): array
    {
        $open = [];
        $breaks = [];
        foreach ($rows as $row) {
            $sheet = json_decode((string) $row->timesheet, true);
            if (is_array($sheet) && isset($sheet[0]) && is_array($sheet[0])) {
                $sheet = $sheet[0]; // some exports wrap the single day in a list
            }
            if (!is_array($sheet)) {
                continue;
            }
            if (!empty($sheet['day_off'])) {
                return [['00:00', '23:59', 'Gesloten (aangepaste dag)']];
            }

            $start = $this->hm($sheet['start'] ?? '');
            $end = $this->hm($sheet['end'] ?? '');
            if ($start !== '' && $end !== '' && $start < $end) {
                $open[] = [$start, $end];
            }
            foreach ((array) ($sheet['breaks'] ?? []) as $brk) {
                $bs = $this->hm($brk['start'] ?? $brk['start_time'] ?? '');
                $be = $this->hm($brk['end'] ?? $brk['end_time'] ?? '');
                if ($bs !== '' && $be !== '' && $bs < $be) {
                    $breaks[$bs . '-' . $be] = [$bs, $be];
                }
            }
        }
        if (!$open) {
            return [];
        }

        // Booknetic's weekly timesheet is 0-indexed from Monday.
        $normal = $weekly[(int) gmdate('N', (int) strtotime($day . ' 12:00:00')) - 1] ?? null;
        $cursor = is_array($normal) ? $this->hm($normal['start'] ?? '') : '';
        $close = is_array($normal) ? $this->hm($normal['end'] ?? '') : '';
        if (!empty($normal['day_off']) || $cursor === '' || $close === '') {
            return [];
        }

        $windows = [];
        foreach ($this->mergeRanges($open) as $range) {
            if ($range[0] > $cursor) {
                $windows[] = [$cursor, min($range[0], $close)];
            }
            $cursor = max($cursor, $range[1]);
        }
        if ($cursor < $close) {
            $windows[] = [$cursor, $close];
        }

        $result = [];
        foreach ($windows as $window) {
            if ($window[0] < $window[1]) {
                $result[] = [$window[0], $this->clampEnd($window[1]), 'Gesloten (aangepaste openingstijden)'];
            }
        }
        foreach ($breaks as $brk) {
            $result[] = [$brk[0], $this->clampEnd($brk[1]), 'Pauze'];
        }

        return $result;
    }

    /**
     * Booknetic's own rule (TimeSheetService::fetchHolidays / fetchSpecialtimesheets):
     * a row applies to a staff member when it is scoped to this staff, to one of
     * their services or to one of their locations — and, for holidays only, when it
     * is scoped to nobody at all (company-wide). `location_id` only exists on
     * Booknetic builds from May 2026 on, so it is used only when present.
     *
     * @param int[] $serviceIds
     * @param int[] $locationIds
     */
    private function scopeClause(string $table, int $staffId, array $serviceIds, array $locationIds, bool $includeCompanyWide): string
    {
        global $wpdb;
        $hasLocation = $this->tableHasColumn($table, 'location_id');

        $parts = [];
        if ($includeCompanyWide) {
            $parts[] = '(staff_id IS NULL AND service_id IS NULL' . ($hasLocation ? ' AND location_id IS NULL' : '') . ')';
        }
        $parts[] = $wpdb->prepare('staff_id = %d', $staffId);
        if ($serviceIds) {
            $parts[] = 'service_id IN (' . implode(',', array_map('intval', $serviceIds)) . ')';
        }
        if ($hasLocation && $locationIds) {
            $parts[] = 'location_id IN (' . implode(',', array_map('intval', $locationIds)) . ')';
        }

        return '(' . implode(' OR ', $parts) . ')';
    }

    /** @return int[] the location ids on a bkntc_staff row (stored as a delimited list) */
    private function staffLocationIds(object $staff): array
    {
        preg_match_all('/\d+/', (string) ($staff->locations ?? ''), $m);

        return array_map('intval', $m[0]);
    }

    /**
     * The staff member's decoded weekly timesheet (Mon = 0), or [] when none is
     * configured. Same lookup getWorkingHours() uses.
     *
     * @return array<int, array<string, mixed>>
     */
    private function weeklySchedule(int $staffId): array
    {
        global $wpdb;
        $row = $wpdb->get_row($wpdb->prepare(
            "SELECT timesheet FROM {$wpdb->prefix}bkntc_timesheet
             WHERE (staff_id = %d OR (service_id IS NULL AND staff_id IS NULL))
             ORDER BY staff_id DESC LIMIT 1",
            $staffId
        ), ARRAY_A);

        $schedule = empty($row['timesheet']) ? null : json_decode($row['timesheet'], true);

        return is_array($schedule) ? $schedule : [];
    }

    /**
     * @param array<int, array{0: string, 1: string}> $ranges HH:MM ranges
     * @return array<int, array{0: string, 1: string}> sorted, overlapping/adjacent ones merged
     */
    private function mergeRanges(array $ranges): array
    {
        usort($ranges, static fn (array $a, array $b): int => strcmp($a[0], $b[0]));

        $merged = [];
        foreach ($ranges as $range) {
            $last = count($merged) - 1;
            if ($last >= 0 && $range[0] <= $merged[$last][1]) {
                $merged[$last][1] = max($merged[$last][1], $range[1]);
            } else {
                $merged[] = $range;
            }
        }

        return $merged;
    }

    /**
     * A timesheet time as HH:MM, or '' when it isn't one. Booknetic stores '14:00' on
     * some installs and '14:00:00' on others; the windows are compared as strings and
     * get ':00' appended, so a mixed format broke both ('09:30:00:00' on Spa Alhambra).
     */
    private function hm($time): string
    {
        return preg_match('/^(\d{1,2}):(\d{2})/', (string) $time, $m) ? sprintf('%02d:%s', $m[1], $m[2]) : '';
    }

    /** Booknetic writes a closing time of '24:00'; the platform wants a time inside the day. */
    private function clampEnd(string $time): string
    {
        return $time >= '24:00' ? '23:59' : $time;
    }

    /** A block in the same shape as an appointment row, so the platform needs no special case. */
    private function block(string $id, string $day, string $from, string $to, string $label): object
    {
        return (object) [
            'id'            => $id,
            'start_date'    => $day . ' ' . $from . ':00',
            'end_date'      => $day . ' ' . $to . ':00',
            'full_price'    => '0',
            'customer_name' => $label,
        ];
    }

    private function tableExists(string $table): bool
    {
        global $wpdb;

        return $wpdb->get_var("SHOW TABLES LIKE '{$table}'") === $table;
    }

    private function tableHasColumn(string $table, string $column): bool
    {
        global $wpdb;
        $key = $table . '.' . $column;
        if (!array_key_exists($key, $this->columnCache)) {
            $this->columnCache[$key] = (bool) $wpdb->get_var("SHOW COLUMNS FROM {$table} LIKE '{$column}'");
        }

        return $this->columnCache[$key];
    }

    public function onActivation(string $apiKey): void
    {
        global $wpdb;
        $prefix = $wpdb->prefix;

        if (!$this->getServiceId()) {
            $wpdb->insert("{$prefix}bkntc_services", [
                'name'       => self::SERVICE_NAME,
                'duration'   => 60,
                'price'      => 0,
                'is_visible' => 0,
                'is_active'  => 1,
                'color'      => '#B48C4A',
            ]);
        }
    }

    public function onDeactivation(): void
    {
        global $wpdb;
        $wpdb->query($wpdb->prepare(
            "DELETE FROM {$wpdb->prefix}bkntc_services WHERE name = %s",
            self::SERVICE_NAME
        ));
    }

    /** @var array<string, array{event: string, id: int}> Queued sync events, flushed on shutdown. */
    private array $pendingEvents = [];

    public function registerEventListeners(): void
    {
        $apiKey = get_option(\PriveWellness\Settings::OPTION_KEY);
        if (empty($apiKey)) {
            return;
        }

        // Booknetic fires these synchronously inside the booking / WooCommerce
        // payment request. Forwarding inline made a BLOCKING HTTP call right in that
        // path, so a slow/unreachable platform could stall Booknetic's approval step
        // and leave the appointment stuck on "pending". Instead we queue the event
        // and flush it on shutdown — after the response is sent — so the sync can
        // never delay or break the booking/payment flow.
        add_action('bkntc_appointment_created', function ($appointmentData) {
            // The created hook passes the AppointmentRequestData object, which exposes
            // `appointmentId` (not `id`) — unlike the deleted/mutation hooks, which
            // pass the int id. Reading `->id` here used to yield null, so created
            // bookings never synced at all; resolve the id properly.
            $id = is_object($appointmentData)
                ? ($appointmentData->appointmentId ?? null)
                : (is_array($appointmentData) ? ($appointmentData['id'] ?? null) : $appointmentData);
            $this->queueAppointmentEvent('created', $id);
        });

        add_action('bkntc_appointment_deleted', function ($appointmentId) {
            $this->queueAppointmentEvent('deleted', $appointmentId);
        });

        add_action('bkntc_appointment_after_mutation', function ($appointmentId) {
            $this->queueAppointmentEvent('updated', $appointmentId);
        });
    }

    /** Queue an appointment event for delivery on shutdown (off the request's critical path). */
    private function queueAppointmentEvent(string $event, $appointmentId): void
    {
        $appointmentId = (int) $appointmentId;
        if ($appointmentId <= 0) {
            return;
        }

        if (empty($this->pendingEvents)) {
            add_action('shutdown', [$this, 'flushAppointmentEvents'], 100);
        }

        // Keyed so repeated events for the same appointment in one request collapse.
        $this->pendingEvents[$event . ':' . $appointmentId] = ['event' => $event, 'id' => $appointmentId];
    }

    /** Deliver the queued events after the response is sent, so a slow sync can't stall the booking. */
    public function flushAppointmentEvents(): void
    {
        $apiKey = get_option(\PriveWellness\Settings::OPTION_KEY);
        if (empty($apiKey) || empty($this->pendingEvents)) {
            return;
        }

        $events = $this->pendingEvents;
        $this->pendingEvents = [];

        // Send the response to the client first (PHP-FPM) so the blocking delivery
        // adds no user-facing latency. A harmless no-op on other SAPIs.
        if (function_exists('fastcgi_finish_request')) {
            @fastcgi_finish_request();
        }

        foreach ($events as $e) {
            try {
                $this->forwardAppointmentEvent($e['event'], ['id' => $e['id']], $apiKey);
            } catch (\Throwable $ex) {
                // A sync failure must never surface into Booknetic / WooCommerce.
                \PriveWellness\SyncLog::record(
                    \PriveWellness\SyncLog::DIRECTION_OUT,
                    'Boeking ' . $e['event'] . ' sync-fout',
                    \PriveWellness\SyncLog::STATUS_ERROR,
                    0,
                    (string) $e['id'],
                    $ex->getMessage()
                );
            }
        }
    }

    public function getServiceId(): ?int
    {
        global $wpdb;
        $id = $wpdb->get_var($wpdb->prepare(
            "SELECT id FROM {$wpdb->prefix}bkntc_services WHERE name = %s",
            self::SERVICE_NAME
        ));
        return $id ? (int) $id : null;
    }

    /**
     * The owner's matching Booknetic service for an arrangement name —
     * case-insensitive + whitespace-tolerant — falling back to the generic
     * PriveWellness sync service (then any service). Never creates a service.
     */
    private function resolveServiceId(string $arrangement): int
    {
        global $wpdb;
        $prefix = $wpdb->prefix;

        $arrangement = trim($arrangement);
        if ($arrangement !== '') {
            $id = $wpdb->get_var($wpdb->prepare(
                "SELECT id FROM {$prefix}bkntc_services
                 WHERE LOWER(TRIM(name)) = LOWER(TRIM(%s))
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

        $any = $wpdb->get_var("SELECT id FROM {$prefix}bkntc_services ORDER BY id LIMIT 1");
        return $any ? (int) $any : 0;
    }

    /**
     * @return list<array{day_index: string, start_time: ?string, end_time: ?string, breaks: list<object>}>
     */
    private function getWorkingHours(int $staffId): array
    {
        global $wpdb;
        $prefix = $wpdb->prefix;

        $row = $wpdb->get_row($wpdb->prepare(
            "SELECT timesheet FROM {$prefix}bkntc_timesheet
             WHERE (staff_id = %d OR (service_id IS NULL AND staff_id IS NULL))
             ORDER BY staff_id DESC LIMIT 1",
            $staffId
        ), ARRAY_A);

        if (empty($row['timesheet'])) {
            return [];
        }

        $schedule = json_decode($row['timesheet'], true);
        if (!is_array($schedule)) {
            return [];
        }

        $workingHours = [];
        foreach ($schedule as $dayIndex => $day) {
            if (!empty($day['day_off'])) {
                continue;
            }

            $breaks = [];
            if (!empty($day['breaks']) && is_array($day['breaks'])) {
                foreach ($day['breaks'] as $brk) {
                    $breaks[] = (object) [
                        'start_time' => $brk['start'] ?? $brk['start_time'] ?? '',
                        'end_time'   => $brk['end'] ?? $brk['end_time'] ?? '',
                    ];
                }
            }

            // Booknetic timesheet is 0-indexed (Mon=0); Bookly working hours are 1-indexed (Mon=1).
            $workingHours[] = [
                'day_index'  => (string) ($dayIndex + 1),
                'start_time' => $day['start'] ?? null,
                'end_time'   => $day['end'] ?? null,
                'breaks'     => $breaks,
            ];
        }

        return $workingHours;
    }

    private function forwardAppointmentEvent(string $event, $data, string $apiKey): void
    {
        global $wpdb;
        $prefix = $wpdb->prefix;

        $appointmentId = is_array($data) ? ($data['id'] ?? null) : (is_object($data) ? ($data->id ?? null) : null);
        if (!$appointmentId) {
            return;
        }

        $callbackUrl = get_option('privewellness_callback_url');
        if (empty($callbackUrl)) {
            return;
        }

        $payload = [
            'event'          => $event,
            'booking_system' => 'booknetic',
            'appointment_id' => (int) $appointmentId,
            'api_key'        => $apiKey,
            'origin_url'     => site_url(),
        ];

        if ($event !== 'deleted') {
            $appointment = $wpdb->get_row($wpdb->prepare(
                "SELECT a.id, a.staff_id, a.starts_at, a.ends_at, a.status, a.paid_amount, a.payment_status, a.service_id,
                        CONCAT(c.first_name, ' ', c.last_name) AS customer_name,
                        s.name AS staff_name
                 FROM {$prefix}bkntc_appointments a
                 LEFT JOIN {$prefix}bkntc_customers c ON a.customer_id = c.id
                 LEFT JOIN {$prefix}bkntc_staff s ON a.staff_id = s.id
                 WHERE a.id = %d",
                $appointmentId
            ));

            if (!$appointment) {
                return;
            }

            $payload['start_date']     = $this->toLocal((int) $appointment->starts_at);
            $payload['end_date']       = $this->toLocal((int) $appointment->ends_at);
            $payload['customer_name']  = $appointment->customer_name ?? '';
            $payload['staff_id']       = (int) ($appointment->staff_id ?? 0);
            $payload['staff_name']     = $appointment->staff_name ?? '';
            // Total booking value (not amount-paid): so the slot shows the
            // booking price even when the appointment is still unpaid/pending.
            // Formatted to 2 decimals — PriveWellness parses price by stripping
            // dots into cents, so Booknetic's native 4-decimal format must be
            // normalised here or it reads 100x too high.
            $payload['price']          = $this->resolveAppointmentTotal((int) $appointmentId, $appointment);
            $payload['paid_amount']    = number_format((float) ($appointment->paid_amount ?? 0), 2, '.', '');
            $payload['payment_status'] = $appointment->payment_status ?? '';
            $payload['status']         = $appointment->status ?? '';
        }

        // Blocking with a short timeout: a dropped sync means a Booknetic
        // booking never reaches PriveWellness, so we trade a little latency
        // on the booking-save for reliable delivery. wp_remote_post returns
        // a WP_Error on failure rather than throwing, so a down endpoint
        // never breaks the Booknetic booking flow.
        $response = wp_remote_post($callbackUrl, [
            'headers'  => [
                'Content-Type' => 'application/json',
                'X-API-Key'    => $apiKey,
            ],
            'body'     => json_encode($payload),
            'timeout'  => 5,
            'blocking' => true,
        ]);

        $actionLabel = 'Boeking ' . $event . ' verstuurd';
        if (is_wp_error($response)) {
            \PriveWellness\SyncLog::record(
                \PriveWellness\SyncLog::DIRECTION_OUT,
                $actionLabel,
                \PriveWellness\SyncLog::STATUS_ERROR,
                0,
                (string) $appointmentId,
                $response->get_error_message()
            );
        } else {
            $code = (int) wp_remote_retrieve_response_code($response);
            \PriveWellness\SyncLog::record(
                \PriveWellness\SyncLog::DIRECTION_OUT,
                $actionLabel,
                ($code >= 200 && $code < 300) ? \PriveWellness\SyncLog::STATUS_SUCCESS : \PriveWellness\SyncLog::STATUS_ERROR,
                $code,
                (string) $appointmentId,
                'booknetic'
            );
        }
    }

    /**
     * Total booking value as a 2-decimal string. Prefers the appointment's
     * price breakdown (service price minus discounts, plus extras), falling
     * back to the service's list price, then the paid amount.
     */
    private function resolveAppointmentTotal(int $appointmentId, object $appointment): string
    {
        global $wpdb;
        $prefix = $wpdb->prefix;

        $total = $wpdb->get_var($wpdb->prepare(
            "SELECT SUM(price * negative_or_positive) FROM {$prefix}bkntc_appointment_prices WHERE appointment_id = %d",
            $appointmentId
        ));

        if ($total === null && !empty($appointment->service_id)) {
            $total = $wpdb->get_var($wpdb->prepare(
                "SELECT price FROM {$prefix}bkntc_services WHERE id = %d",
                $appointment->service_id
            ));
        }

        if ($total === null) {
            $total = $appointment->paid_amount ?? 0;
        }

        return number_format((float) $total, 2, '.', '');
    }
}
