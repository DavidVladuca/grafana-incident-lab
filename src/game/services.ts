// Are the services behind the lab running? Asked through the Vite proxy (vite.config.ts), because neither service
// allows this page to call it directly. Health endpoints only: the generator's other endpoints describe the system's
// real configuration and must never reach the player's browser.
import { useEffect, useState } from 'react';

export type ServiceStatus = 'connecting' | 'ready' | 'down';

export interface Services {
  grafana: ServiceStatus;
  telemetry: ServiceStatus;
}

const POLL_MS = 3000;
const TIMEOUT_MS = 2500;

async function check(url: string, healthy: (body: Record<string, unknown>) => boolean): Promise<ServiceStatus> {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(TIMEOUT_MS), cache: 'no-store' });
    return res.ok && healthy(await res.json()) ? 'ready' : 'down';
  } catch {
    return 'down';
  }
}

/** Grafana's address, filled in by vite.config.ts. */
declare const __GRAFANA_URL__: string;

/**
 * Address of the player's overview dashboard, scoped to the current run. Follows the run while the calling component
 * is shown; until a run is known, the dashboard picks the newest one itself.
 */
export function useGrafanaUrl(): string {
  const [runId, setRunId] = useState<string | null>(null);

  useEffect(() => {
    let stopped = false;
    let timer: number | undefined;
    const poll = async () => {
      await check('/status/telemetry', (body) => {
        if (!stopped && typeof body.runId === 'string') setRunId(body.runId);
        return true;
      });
      if (!stopped) timer = window.setTimeout(poll, POLL_MS);
    };
    void poll();
    return () => {
      stopped = true;
      window.clearTimeout(timer);
    };
  }, []);

  const query = runId ? `?var-run=${encodeURIComponent(runId)}` : '';
  return `${__GRAFANA_URL__}/d/wg-overview${query}`;
}

/** The overview dashboard of a finished game: its run, over the time it was played and a few minutes before. */
export function grafanaRunUrl(runId: string, fromMs: number, toMs: number): string {
  const before = 5 * 60_000;
  return `${__GRAFANA_URL__}/d/wg-overview?var-run=${encodeURIComponent(runId)}&from=${fromMs - before}&to=${toMs}`;
}

/** Polls both services for as long as the calling component is shown. */
export function useServices(): Services {
  const [services, setServices] = useState<Services>({ grafana: 'connecting', telemetry: 'connecting' });

  useEffect(() => {
    let stopped = false;
    let timer: number | undefined;
    const poll = async () => {
      const [grafana, telemetry] = await Promise.all([
        check('/status/grafana', (body) => body.database === 'ok'),
        check('/status/telemetry', (body) => body.status === 'ok'),
      ]);
      if (stopped) return;
      setServices({ grafana, telemetry });
      timer = window.setTimeout(poll, POLL_MS);
    };
    void poll();
    return () => {
      stopped = true;
      window.clearTimeout(timer);
    };
  }, []);

  return services;
}
