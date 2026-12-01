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
 * Address of the player's overview dashboard. The dashboards show the run that is live at the end of their time range
 * by themselves, so an open tab follows the game from run to run.
 */
export const grafanaUrl = (): string => `${__GRAFANA_URL__}/d/wg-overview`;

/**
 * The overview dashboard over one incident of a finished game: its run, pinned with the dashboards' `pin` variable
 * (a later run's history covers the same minutes), over the time that shows it.
 */
export function grafanaUrlAt({ runId, fromMs, toMs }: { runId: string; fromMs: number; toMs: number }): string {
  return `${__GRAFANA_URL__}/d/wg-overview?var-pin=${encodeURIComponent(runId)}&from=${fromMs}&to=${toMs}`;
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
