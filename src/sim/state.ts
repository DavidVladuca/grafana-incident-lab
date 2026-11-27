// Shared incident simulation state. Imported by both the lab and the shop.
// The lab and the shop run in the same origin (the shop is an iframe), so they
// share localStorage; a BroadcastChannel notifies the other side of changes.

export type ServiceId = 'catalog' | 'checkout' | 'payments' | 'database';

export interface ServiceHealth {
  /** Probability (0–1) that a request to this service fails. */
  errorRate: number;
  /** Extra latency added to every request, in ms. */
  latencyMs: number;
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

// What each incident breaks. Mirrors src/data/incidents.ts ids.
const incidentProfiles: Record<string, Partial<Record<ServiceId, ServiceHealth>>> = {
  'incident-01': { checkout: { errorRate: 0.75, latencyMs: 1200 } },
  'incident-02': { catalog: { errorRate: 0.05, latencyMs: 4000 } },
  'incident-03': { database: { errorRate: 0.35, latencyMs: 600 } },
};

// The remediation option id that resolves each incident.
const correctFix: Record<string, string> = {
  'incident-01': 'rollback',
  'incident-02': 'scale',
  'incident-03': 'restart-db',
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

/** Apply a remediation. Returns true if it fixed the active incident. */
export function applyRemediation(optionId: string): boolean {
  const { incidentId } = getState();
  if (!incidentId || correctFix[incidentId] !== optionId) return false;
  setState({ incidentId, resolved: true, services: healthy() });
  return true;
}

export function subscribe(listener: (state: SimState) => void): () => void {
  if (!channel) return () => {};
  const handler = (e: MessageEvent<SimState>) => listener(e.data);
  channel.addEventListener('message', handler);
  return () => channel.removeEventListener('message', handler);
}
