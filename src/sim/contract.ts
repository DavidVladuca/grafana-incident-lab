// Shared contract for the telemetry generator (server/sim) and the lab UI.
// Environment-neutral on purpose: no DOM, no Node imports, erasable TypeScript only.

export const RELEASES = ['new-leaky', 'new-safe', 'legacy', 'legacy-patched'] as const;
export type Release = (typeof RELEASES)[number];

export type PaymentProviderId = 'primary' | 'secondary';

/** The 18 configuration fields from designMeta.states. Discrete values; changed by actions (step 3). */
export interface SystemState {
  release: Release;
  /** Invariant: true only together with release `new-leaky`. */
  memoryLeak: boolean;
  replicas: number;
  memoryMiB: number;
  /** Composite index on reservations(sku, status). */
  indexPresent: boolean;
  poolPerReplica: number;
  postgresMaxConnections: number;
  pgBouncer: boolean;
  dbSize: 'standard' | 'large';
  cache: 'none' | 'naive-5min';
  admissionRps: number | null;
  clientBackoff: boolean;
  sqlTimeoutSec: number;
  restartEveryMin: number | null;
  paymentFlow: 'inside-transaction' | 'short-transaction';
  paymentGuard: 'none' | 'timeout+breaker';
  paymentIdempotency: boolean;
  paymentProvider: PaymentProviderId;
}

export const STATE_FIELDS = [
  'release',
  'memoryLeak',
  'replicas',
  'memoryMiB',
  'indexPresent',
  'poolPerReplica',
  'postgresMaxConnections',
  'pgBouncer',
  'dbSize',
  'cache',
  'admissionRps',
  'clientBackoff',
  'sqlTimeoutSec',
  'restartEveryMin',
  'paymentFlow',
  'paymentGuard',
  'paymentIdempotency',
  'paymentProvider',
] as const satisfies readonly (keyof SystemState)[];

/** The state entering Incident 1 (design node n-root). */
export const INITIAL_STATE: SystemState = {
  release: 'new-leaky',
  memoryLeak: true,
  replicas: 2,
  memoryMiB: 512,
  indexPresent: false,
  poolPerReplica: 20,
  postgresMaxConnections: 60,
  pgBouncer: false,
  dbSize: 'standard',
  cache: 'none',
  admissionRps: null,
  clientBackoff: false,
  sqlTimeoutSec: 2,
  restartEveryMin: null,
  paymentFlow: 'inside-transaction',
  paymentGuard: 'none',
  paymentIdempotency: false,
  paymentProvider: 'primary',
};

export type Validation<T> = { ok: true; value: T } | { ok: false; errors: string[] };

const isObj = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null && !Array.isArray(x);
const isInt = (x: unknown, min: number, max: number): x is number => typeof x === 'number' && Number.isInteger(x) && x >= min && x <= max;

/** Validate a full SystemState. Unknown or missing fields are errors. */
export function validateState(input: unknown): Validation<SystemState> {
  if (!isObj(input)) return { ok: false, errors: ['state must be an object'] };
  const errors: string[] = [];
  const known = new Set<string>(STATE_FIELDS);
  for (const k of Object.keys(input)) if (!known.has(k)) errors.push(`unknown field "${k}"`);
  for (const k of STATE_FIELDS) if (!(k in input)) errors.push(`missing field "${k}"`);
  if (errors.length) return { ok: false, errors };

  const s = input;
  const oneOf = (field: string, values: readonly unknown[]) => {
    if (!values.includes(s[field])) errors.push(`${field} must be one of ${values.map((v) => JSON.stringify(v)).join(', ')}`);
  };
  const bool = (field: string) => {
    if (typeof s[field] !== 'boolean') errors.push(`${field} must be a boolean`);
  };
  const int = (field: string, min: number, max: number) => {
    if (!isInt(s[field], min, max)) errors.push(`${field} must be an integer between ${min} and ${max}`);
  };
  const intOrNull = (field: string, min: number, max: number) => {
    if (s[field] !== null && !isInt(s[field], min, max)) errors.push(`${field} must be null or an integer between ${min} and ${max}`);
  };

  oneOf('release', RELEASES);
  bool('memoryLeak');
  int('replicas', 1, 8);
  int('memoryMiB', 128, 16384);
  bool('indexPresent');
  int('poolPerReplica', 1, 200);
  int('postgresMaxConnections', 10, 1000);
  bool('pgBouncer');
  oneOf('dbSize', ['standard', 'large']);
  oneOf('cache', ['none', 'naive-5min']);
  intOrNull('admissionRps', 1, 100000);
  bool('clientBackoff');
  int('sqlTimeoutSec', 1, 120);
  intOrNull('restartEveryMin', 1, 1440);
  oneOf('paymentFlow', ['inside-transaction', 'short-transaction']);
  oneOf('paymentGuard', ['none', 'timeout+breaker']);
  bool('paymentIdempotency');
  oneOf('paymentProvider', ['primary', 'secondary']);
  if (s.memoryLeak === true && s.release !== 'new-leaky') errors.push('memoryLeak can only be true with release "new-leaky"');

  return errors.length ? { ok: false, errors } : { ok: true, value: { ...(s as unknown as SystemState) } };
}

export const PHASES = ['baseline', 'incident-1', 'incident-2', 'incident-3', 'verification', 'recurrence'] as const;
export type Phase = (typeof PHASES)[number];

export interface ProviderCondition {
  /** Latency range of the slow calls, or null for the provider's normal latency on every call. */
  tailLatencyMs: [number, number] | null;
  /** Share of calls that take tailLatencyMs, 0–1; the rest keep the normal latency. Ignored when tailLatencyMs is null. */
  slowFraction: number;
  /** Intermittent 5xx probability, 0–1. */
  errorRate: number;
}

/** External conditions the player cannot fix. */
export interface Scenario {
  phase: Phase;
  /** 1 normal, 5 Black Friday. */
  trafficMultiplier: number;
  providers: Record<PaymentProviderId, ProviderCondition>;
}

export const PRESET_NAMES = PHASES;
export type PresetName = Phase;

const healthy = (): ProviderCondition => ({ tailLatencyMs: null, slowFraction: 0, errorRate: 0 });
// The design: a quarter of the calls take 4–6 s (simulationParameters.payment.slowRequestFraction).
const slowPrimary = (): ProviderCondition => ({ tailLatencyMs: [4000, 6000], slowFraction: 0.25, errorRate: 0.05 });

export const SCENARIO_PRESETS: Record<PresetName, Scenario> = {
  baseline: { phase: 'baseline', trafficMultiplier: 1, providers: { primary: healthy(), secondary: healthy() } },
  'incident-1': { phase: 'incident-1', trafficMultiplier: 1, providers: { primary: healthy(), secondary: healthy() } },
  'incident-2': { phase: 'incident-2', trafficMultiplier: 5, providers: { primary: healthy(), secondary: healthy() } },
  'incident-3': { phase: 'incident-3', trafficMultiplier: 5, providers: { primary: slowPrimary(), secondary: healthy() } },
  verification: { phase: 'verification', trafficMultiplier: 5, providers: { primary: slowPrimary(), secondary: healthy() } },
  recurrence: {
    phase: 'recurrence',
    trafficMultiplier: 5,
    providers: { primary: slowPrimary(), secondary: { tailLatencyMs: [3000, 5000], slowFraction: 0.25, errorRate: 0.04 } },
  },
};

export function presetScenario(name: string): Scenario | null {
  return (PRESET_NAMES as readonly string[]).includes(name) ? structuredClone(SCENARIO_PRESETS[name as PresetName]) : null;
}

function validateProvider(path: string, p: unknown, errors: string[]): ProviderCondition | null {
  const before = errors.length;
  if (!isObj(p)) {
    errors.push(`${path} must be an object`);
    return null;
  }
  const tail = p.tailLatencyMs;
  let tailOk = tail === null;
  if (Array.isArray(tail) && tail.length === 2 && tail.every((n) => typeof n === 'number' && Number.isFinite(n) && n >= 0) && tail[0] <= tail[1]) tailOk = true;
  if (!tailOk) errors.push(`${path}.tailLatencyMs must be null or [min, max] in ms with 0 <= min <= max`);
  if (typeof p.errorRate !== 'number' || !(p.errorRate >= 0 && p.errorRate <= 1)) errors.push(`${path}.errorRate must be a number between 0 and 1`);
  // Optional for older callers: without it, every call is slow, as before.
  const slow = p.slowFraction ?? 1;
  if (typeof slow !== 'number' || !(slow >= 0 && slow <= 1)) errors.push(`${path}.slowFraction must be a number between 0 and 1`);
  if (errors.length > before) return null;
  return { tailLatencyMs: tail === null ? null : [(tail as number[])[0], (tail as number[])[1]], slowFraction: tail === null ? 0 : (slow as number), errorRate: p.errorRate as number };
}

export function validateScenario(input: unknown): Validation<Scenario> {
  if (!isObj(input)) return { ok: false, errors: ['scenario must be an object'] };
  const errors: string[] = [];
  if (!(PHASES as readonly unknown[]).includes(input.phase)) errors.push(`phase must be one of ${PHASES.join(', ')}`);
  if (typeof input.trafficMultiplier !== 'number' || !(input.trafficMultiplier > 0 && input.trafficMultiplier <= 50)) errors.push('trafficMultiplier must be a number in (0, 50]');
  const prov = isObj(input.providers) ? input.providers : null;
  if (!prov) errors.push('providers must be an object with primary and secondary');
  const primary = prov ? validateProvider('providers.primary', prov.primary, errors) : null;
  const secondary = prov ? validateProvider('providers.secondary', prov.secondary, errors) : null;
  if (errors.length || !primary || !secondary) return { ok: false, errors };
  return { ok: true, value: { phase: input.phase as Phase, trafficMultiplier: input.trafficMultiplier as number, providers: { primary, secondary } } };
}
