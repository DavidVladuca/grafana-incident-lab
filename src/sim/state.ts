// What the shop is going through: how its requests fare right now, as the telemetry of the game's run shows. The lab
// writes the reading it gets from the game server; the shop (an iframe on the same origin, or a tab of its own) reads
// it from localStorage on every request. With no reading, the shop works.
import type { ShopReading } from '../game/session';

const STORAGE_KEY = 'grafana-lab:shop';

let memory: ShopReading | null = null;

export function getShopHealth(): ShopReading | null {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    return raw ? (JSON.parse(raw) as ShopReading) : null;
  } catch {
    // storage unavailable — fall back to the in-memory copy
    return memory;
  }
}

export function setShopHealth(reading: ShopReading | null) {
  memory = reading;
  try {
    if (reading) localStorage.setItem(STORAGE_KEY, JSON.stringify(reading));
    else localStorage.removeItem(STORAGE_KEY);
  } catch {
    // ignore
  }
}
