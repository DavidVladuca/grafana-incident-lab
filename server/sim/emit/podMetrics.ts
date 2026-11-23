// Process- and container-level metrics of a shop-api pod, plus deployment status.

import { MetricRegistry } from './registry.ts';
import type { MetricPoint } from './types.ts';
import type { MemoryStepResult } from '../model/memory.ts';
import type { Pod, RuntimeState } from '../model/runtime.ts';
import { MIB } from '../calibration.ts';

export const GC_BOUNDS = [0.001, 0.0025, 0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5];

export interface PodSample {
  mem: MemoryStepResult;
  /** CPU cores in use. */
  cpuCores: number;
}

/** Record this tick's process metrics into the pod's registry. */
export function recordPodMetrics(pod: Pod, s: PodSample): void {
  const r = pod.registry;
  r.gauge('v8js.memory.heap.used', 'By', {}, 'Heap memory in use').set(Math.round(pod.heap.usedBytes));
  r.gauge('v8js.memory.heap.limit', 'By', {}, 'Heap size limit').set(Math.round(pod.heap.limitBytes));
  const minor = r.histogram('v8js.gc.duration', 's', GC_BOUNDS, { 'v8js.gc.type': 'minor' }, 'Garbage collection duration');
  const major = r.histogram('v8js.gc.duration', 's', GC_BOUNDS, { 'v8js.gc.type': 'major' }, 'Garbage collection duration');
  for (const d of s.mem.minorGcSec) minor.record(d);
  for (const d of s.mem.majorGcSec) major.record(d);
  r.gauge('nodejs.eventloop.delay.p99', 's', {}, 'Event loop delay, 99th percentile').set(s.mem.eventLoopDelayP99Sec);
  r.gauge('container.memory.working_set', 'By', {}, 'Container memory working set').set(Math.round(pod.heap.workingSetBytes));
  r.gauge('k8s.container.memory_limit', 'By', {}, 'Container memory limit').set(pod.spec.memoryMiB * MIB);
  r.gauge('container.cpu.usage', '{cpu}', {}, 'Container CPU usage').set(Math.round(s.cpuCores * 1000) / 1000);
  r.upDown('k8s.container.restarts', '{restart}', {}, 'Container restarts').set(pod.restarts);
}

/** Deployment status: one gauge pair, emitted from its own resource. */
export function deploymentMetrics(rt: RuntimeState, available: number, timeMs: number, runStartMs: number): MetricPoint[] {
  const reg = new MetricRegistry(
    {
      service: 'shop-api',
      version: rt.deployment.spec.version,
      instance: 'shop-api-deployment',
      extra: { 'k8s.namespace.name': 'wintergear', 'k8s.deployment.name': rt.deployment.name },
    },
    runStartMs,
  );
  const attrs = { 'k8s.deployment.name': rt.deployment.name };
  reg.upDown('k8s.deployment.desired', '{pod}', attrs, 'Desired number of pods').set(rt.deployment.desired);
  reg.upDown('k8s.deployment.available', '{pod}', attrs, 'Pods ready to serve traffic').set(available);
  reg.gauge('shop.payment.reconciliation.pending', '{payment}', {}, 'Payments that need manual reconciliation').set(Math.round(rt.reconciliationPending));
  return reg.collect(timeMs);
}
