// Arrival rates for each route: baseline x multiplier x slow wobble x AR(1) noise.
// Retries and admission control are added by the request model.

import type { Scenario } from '../../../src/sim/contract.ts';
import { CAL } from '../calibration.ts';
import type { Rng } from '../util/rng.ts';

export const ROUTES = ['products', 'availability', 'cart', 'checkout'] as const;
export type RouteId = (typeof ROUTES)[number];
export type RouteRates = Record<RouteId, number>;

export class Traffic {
  private ar = 0;
  private rng: Rng;

  constructor(rng: Rng) {
    this.rng = rng;
  }

  /** New-request rate (per second) for each route at run-relative time `relSec`. */
  rates(relSec: number, scenario: Scenario): RouteRates {
    const c = CAL.traffic;
    const rho = c.noiseCorrelation;
    this.ar = rho * this.ar + c.noiseSigma * Math.sqrt(1 - rho * rho) * this.rng.normal();
    const wobble = 1 + c.wobbleAmplitude * Math.sin((2 * Math.PI * relSec) / c.wobblePeriodSec);
    const total = c.baseRps * scenario.trafficMultiplier * wobble * (1 + this.ar);
    const out = {} as RouteRates;
    for (const r of ROUTES) out[r] = total * c.routeShare[r];
    return out;
  }
}
