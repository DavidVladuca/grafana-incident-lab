// Shared incident simulation state. Imported by both the lab and the shop.
// The lab and the shop run in the same origin (the shop is an iframe), so they
// share localStorage; a BroadcastChannel notifies the other side of changes.

export type ServiceId = 'catalog' | 'checkout' | 'payments' | 'database';

export interface ServiceHealth {
  /** Probability (0–1) that a request to this service fails. */
  errorRate: number;
  /** Extra latency added to every request, in ms. */
  latencyMs: number;
  /** Some requests hang for longer: how likely (0–1), and for how many ms. */
  stall?: { rate: number; ms: number };
}

export interface SimState {
  incidentId: string | null;
  resolved: boolean;
  services: Record<ServiceId, ServiceHealth>;
}

const STORAGE_KEY = 'grafana-lab:sim';
const CHANNEL_NAME = 'grafana-lab:sim';

const healthy = (): Record<ServiceId, ServiceHealth> => ({
  catalog: { errorRate: 0, latencyMs: 0 },
  checkout: { errorRate: 0, latencyMs: 0 },
  payments: { errorRate: 0, latencyMs: 0 },
  database: { errorRate: 0, latencyMs: 0 },
});

// What each incident breaks. Keyed by the game's incident ids (server/game/path.ts).
const incidentProfiles: Record<string, Partial<Record<ServiceId, ServiceHealth>>> = {
  // Checkout mostly works; now and then it hangs, and sometimes the connection drops.
  'incident-01': { checkout: { errorRate: 0.08, latencyMs: 0, stall: { rate: 0.3, ms: 4000 } } },
  // The sale: checkout is slow and some orders fail; browsing is mostly fine, with the odd page that hangs.
  'incident-02': {
    checkout: { errorRate: 0.07, latencyMs: 2200 },
    catalog: { errorRate: 0, latencyMs: 0, stall: { rate: 0.1, ms: 2000 } },
  },
  // The whole shop suffers: every request needs the database, and there is no connection for most of them.
  'incident-03': { database: { errorRate: 0.6, latencyMs: 2000 }, payments: { errorRate: 0.05, latencyMs: 4500 } },
};

// What is still wrong after an incident's repair: only what the shop cannot fix itself.
const leftOver: Partial<Record<string, Partial<Record<ServiceId, ServiceHealth>>>> = {
  // The payment provider is still slow, and sometimes fails.
  'incident-03': { payments: { errorRate: 0.05, latencyMs: 4500 } },
};

const initialState = (): SimState => ({ incidentId: null, resolved: false, services: healthy() });

let memory: SimState = initialState();
const channel = typeof BroadcastChannel !== 'undefined' ? new BroadcastChannel(CHANNEL_NAME) : null;

export function getState(): SimState {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) return JSON.parse(raw) as SimState;
  } catch {
    // storage unavailable — fall through to the in-memory copy
  }
  return memory;
}

function setState(next: SimState) {
  memory = next;
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
  } catch {
    // ignore
  }
  channel?.postMessage(next);
}

/** Put the shop into the broken state for an incident. */
export function startIncident(incidentId: string) {
  setState({
    incidentId,
    resolved: false,
    services: { ...healthy(), ...incidentProfiles[incidentId] },
  });
}

/** Mend the shop, once the incident's repair has taken effect. */
export function resolveIncident(incidentId: string) {
  setState({ incidentId, resolved: true, services: { ...healthy(), ...leftOver[incidentId] } });
}

export function subscribe(listener: (state: SimState) => void): () => void {
  if (!channel) return () => {};
  const handler = (e: MessageEvent<SimState>) => listener(e.data);
  channel.addEventListener('message', handler);
  return () => channel.removeEventListener('message', handler);
}
