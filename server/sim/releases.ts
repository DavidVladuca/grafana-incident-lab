import type { Release } from '../../src/sim/contract.ts';

/** Internal release ID -> the version string players see. Internal IDs never appear in telemetry. */
export const RELEASE_VERSIONS: Record<Release, string> = {
  legacy: '2026.10.4',
  'legacy-patched': '2026.10.5',
  'new-leaky': '2026.11.2',
  'new-safe': '2026.11.3',
};

export const displayVersion = (release: Release): string => RELEASE_VERSIONS[release];
