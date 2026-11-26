// Tiny client for telemetry-sim's control API (step 2). The controller talks to the simulator only through this.

import type { PresetName, SystemState } from '../../src/sim/contract.ts';

export interface SimStatus {
  runId: string;
  /** True once the transitions of the last applied state are over. */
  settled: boolean;
  /**
   * False while the backend is still getting the run ready (the real backend resets its database and warms up first, so the
   * incident does not exist yet). Absent means ready: the generator is ready at once. docs/backend-api.md.
   */
  ready?: boolean;
  /** ISO time the backend expects to be ready, when it knows. */
  readyAt?: string | null;
  /** Why the run failed to start, if it did. */
  failed?: string | null;
}

export interface SimClient {
  startRun(body: { seed?: number | string; state: SystemState; scenario: PresetName; backfillMinutes: number }): Promise<{ runId: string }>;
  putState(state: SystemState): Promise<void>;
  setPreset(name: PresetName): Promise<void>;
  status(): Promise<SimStatus>;
  stop(): Promise<void>;
  healthy(): Promise<boolean>;
}

export class HttpSimClient implements SimClient {
  private readonly baseUrl: string;

  constructor(baseUrl: string) {
    this.baseUrl = baseUrl;
  }

  private async call(method: string, path: string, body?: unknown): Promise<any> {
    let res: Response;
    try {
      res = await fetch(this.baseUrl + path, {
        method,
        headers: { 'content-type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(120_000),
      });
    } catch (e) {
      throw new Error(`telemetry-sim is not reachable at ${this.baseUrl} (${(e as Error).message})`);
    }
    const json = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(`telemetry-sim ${method} ${path} failed with HTTP ${res.status}: ${JSON.stringify(json)}`);
    return json;
  }

  async startRun(body: { seed?: number | string; state: SystemState; scenario: PresetName; backfillMinutes: number }): Promise<{ runId: string }> {
    const out = await this.call('POST', '/run', body);
    return { runId: String(out.runId) };
  }

  async putState(state: SystemState): Promise<void> {
    await this.call('PUT', '/state', state);
  }

  async setPreset(name: PresetName): Promise<void> {
    await this.call('POST', `/scenario/preset/${encodeURIComponent(name)}`);
  }

  async status(): Promise<SimStatus> {
    const out = await this.call('GET', '/state');
    const failed = out.phase === 'failed';
    const ready = out.phase === undefined || out.phase === 'running';
    return { runId: String(out.runId), settled: out.settled === true, ready, readyAt: typeof out.warmupEndsAt === 'string' ? out.warmupEndsAt : null, failed: failed ? String(out.error ?? 'the run failed to start') : null };
  }

  async stop(): Promise<void> {
    await this.call('POST', '/stop');
  }

  async healthy(): Promise<boolean> {
    try {
      const res = await fetch(`${this.baseUrl}/health`, { signal: AbortSignal.timeout(3_000) });
      return res.ok;
    } catch {
      return false;
    }
  }
}
