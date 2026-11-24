// The shop's view of how the real system is doing: the customer view of the controller (GET /game/customer), refreshed
// in the background while the shop is used. Without a game, or when the controller is unreachable, there is no view
// and the shop is healthy. Each shop frame keeps its own copy; the controller caches the answer for a few seconds.

import type { CustomerView, RouteExperience } from '../sim/api-types';
import { controller } from '../game/client';

const REFRESH_MS = 5000;
const FIRST_WAIT_MS = 1500;

let latest: CustomerView | null = null;
let fetchedAt = 0;
let inflight: Promise<void> | null = null;

function refresh(): Promise<void> {
  if (!inflight) {
    inflight = controller
      .customer()
      .then((res) => {
        latest = res.running ? res : null;
      })
      .catch(() => {
        latest = null; // controller down: healthy shop
      })
      .finally(() => {
        fetchedAt = Date.now();
        inflight = null;
      });
  }
  return inflight;
}

/** Make sure the view is recent: wait for the very first answer (briefly), refresh stale data in the background. */
export async function ensureFresh(): Promise<void> {
  if (fetchedAt === 0) {
    await Promise.race([refresh(), new Promise<void>((r) => setTimeout(r, FIRST_WAIT_MS))]);
    return;
  }
  if (Date.now() - fetchedAt > REFRESH_MS) void refresh();
}

export function experienceFor(route: string): RouteExperience | null {
  return latest?.routes.find((r) => r.route === route) ?? null;
}

export function paymentFailureRatio(): number {
  return latest?.paymentFailureRatio ?? 0;
}
