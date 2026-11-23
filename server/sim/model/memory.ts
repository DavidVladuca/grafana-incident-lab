// Heap, GC and memory-limit model for one shop-api pod.
// Each handled request retains `leakBytesPerRequest` when the code path has the defect; GC time rises
// nonlinearly as the heap approaches its limit; at the container limit the pod is OOMKilled.

import { CAL, MIB } from '../calibration.ts';
import type { Rng } from '../util/rng.ts';
import type { Pod } from './runtime.ts';

export interface MemoryStepResult {
  /** Set when the working set reached the container limit during this window. */
  oomAtMs?: number;
  /** Fraction of the window the pod survived (1 if no OOM). */
  survivedFraction: number;
  minorGcSec: number[];
  majorGcSec: number[];
  gcShare: number;
  eventLoopDelayP99Sec: number;
}

/** Share of wall time spent in GC for a given live-heap / heap-limit ratio. */
export function gcShareAt(ratio: number): number {
  const m = CAL.memory;
  const x = Math.max(0, (ratio - m.gcShareKnee) / (1 - m.gcShareKnee));
  return Math.min(m.gcShareMax, m.gcShareBase + m.gcShareGain * Math.pow(Math.min(x, 1.2), m.gcSharePower));
}

/** Duration of one major (mark-compact) GC with this much live heap. */
export function majorPauseMs(liveBytes: number, ratio: number): number {
  const m = CAL.memory;
  const thrash = 1 + 3 * Math.max(0, (ratio - 0.8) / 0.2);
  return (m.majorGcBaseMs + (liveBytes / MIB) * m.majorGcMsPerLiveMiB) * thrash;
}

/**
 * Advance a pod's memory by one window.
 * @param served requests this pod handled in the window
 * @param inflight average in-flight requests (adds native memory)
 */
export function stepMemory(pod: Pod, served: number, inflight: number, windowStartMs: number, windowMs: number, rng: Rng): MemoryStepResult {
  const m = CAL.memory;
  const limitBytes = pod.spec.memoryMiB * MIB;
  const heapLimit = pod.heap.limitBytes;
  const nonHeap = (m.nonHeapMiB * MIB) + inflight * m.nonHeapPerInflightKiB * 1024;
  const young = m.youngGenMiB * MIB;

  const live0 = pod.heap.baseBytes + pod.heap.leakedBytes;
  const leakDelta = pod.spec.leaky ? served * m.leakBytesPerRequest : 0;
  const peak = (live: number) => live + nonHeap + 0.5 * young;

  let survived = 1;
  let oomAtMs: number | undefined;
  if (windowMs > 0 && leakDelta > 0 && peak(live0 + leakDelta) >= limitBytes) {
    const f = Math.min(1, Math.max(0, (limitBytes - peak(live0)) / (peak(live0 + leakDelta) - peak(live0))));
    survived = f;
    oomAtMs = windowStartMs + f * windowMs;
  }
  const effServed = served * survived;
  const live1 = live0 + (pod.spec.leaky ? effServed * m.leakBytesPerRequest : 0);
  pod.heap.leakedBytes = live1 - pod.heap.baseBytes;

  const ratio = Math.min(1.05, live1 / heapLimit);
  const share = gcShareAt(ratio);
  const pause = majorPauseMs(live1, ratio);
  const effMs = windowMs * survived;

  const majorCount = effMs > 0 ? rng.poisson((share * effMs) / pause) : 0;
  const majorGcSec: number[] = [];
  for (let i = 0; i < majorCount; i++) majorGcSec.push((pause * Math.exp(0.15 * rng.normal())) / 1000);
  const minorCount = rng.poisson((effServed * m.allocBytesPerRequest) / young);
  const minorGcSec: number[] = [];
  for (let i = 0; i < minorCount; i++) minorGcSec.push(rng.lognormal(m.minorGcMs.median, m.minorGcMs.sigma) / 1000 * (1 + 2 * Math.max(0, ratio - 0.7)));

  const used = Math.min(heapLimit, live1 + young * rng.range(0.1, 1));
  pod.heap.usedBytes = used;
  pod.heap.workingSetBytes = Math.min(limitBytes, used + nonHeap);
  pod.gc = { share, lastMajorPauseMs: majorGcSec.length ? Math.max(...majorGcSec) * 1000 : pod.gc.lastMajorPauseMs * 0.5 };

  const maxMajor = majorGcSec.length ? Math.max(...majorGcSec) : 0;
  const eventLoopDelayP99Sec = 0.003 + 0.9 * maxMajor + share * 0.05;
  return { oomAtMs, survivedFraction: survived, minorGcSec, majorGcSec, gcShare: share, eventLoopDelayP99Sec };
}
