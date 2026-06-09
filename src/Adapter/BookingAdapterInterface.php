<?php

namespace PriveWellness\Adapter;

defined('ABSPATH') || exit;

interface BookingAdapterInterface
{
    public function getName(): string;

    public function getLabel(): string;

    public function isAvailable(): bool;

    /**
     * @param array{start_date: string, end_date: string, customer_name: string,
     *              customer_email: string, customer_phone: string,
     *              booking_detail_url: string, guests: int, staff_id: int, price: string} $data
     * @return array{appointment_id: int, customer_id: int}
     */
    public function createAppointment(array $data): array;

    public function deleteAppointment(int $appointmentId): bool;

    /**
     * @return array{staffs: list<array>, settings: array<string, string>}
     */
    public function getStaffAppointments(?string $fromDate = null): array;

    public function onActivation(string $apiKey): void;

    public function onDeactivation(): void;

    public function registerEventListeners(): void;

    public function getServiceId(): ?int;
}
