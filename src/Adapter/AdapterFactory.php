<?php

namespace PriveWellness\Adapter;

defined('ABSPATH') || exit;

class AdapterFactory
{
    /** @var BookingAdapterInterface[] */
    private array $adapters;

    public function __construct()
    {
        $this->adapters = [
            new BooklyAdapter(),
            new BookneticAdapter(),
        ];
    }

    public function getActiveAdapter(): ?BookingAdapterInterface
    {
        foreach ($this->adapters as $adapter) {
            if ($adapter->isAvailable()) {
                return $adapter;
            }
        }
        return null;
    }

    public function getAdapter(string $name): ?BookingAdapterInterface
    {
        foreach ($this->adapters as $adapter) {
            if ($adapter->getName() === $name) {
                return $adapter;
            }
        }
        return null;
    }

    /**
     * @return BookingAdapterInterface[]
     */
    public function getAvailableAdapters(): array
    {
        return array_values(array_filter($this->adapters, fn($a) => $a->isAvailable()));
    }
}
