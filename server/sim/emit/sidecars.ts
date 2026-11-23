// Redis and PgBouncer: resources, per-tick metrics and logs. Metric names follow the OpenTelemetry Collector
// receivers (redis) or are our own (pgbouncer has no receiver in contrib).

import { CAL, MIB } from '../calibration.ts';
import type { MetricRegistry } from './registry.ts';
import type { LogRecord, ResourceDesc } from './types.ts';

export const REDIS_SOURCE: ResourceDesc = { service: 'redis', version: '7.4.1', instance: 'redis-0', extra: { 'k8s.namespace.name': 'wintergear', 'k8s.pod.name': 'redis-0', 'k8s.container.name': 'redis' } };
export const PGBOUNCER_SOURCE: ResourceDesc = { service: 'pgbouncer', version: '1.23.1', instance: 'pgbouncer-0', extra: { 'k8s.namespace.name': 'wintergear', 'k8s.pod.name': 'pgbouncer-0', 'k8s.container.name': 'pgbouncer' } };

export interface RedisTick {
  hits: number;
  misses: number;
  /** Fraction of the key set present at the end of the tick. */
  fill: number;
  /** Keys that expired in this tick (synchronised expiry bursts). */
  expired: number;
  clients: number;
  dtSec: number;
}

export function recordRedis(reg: MetricRegistry, t: RedisTick): void {
  const keys = Math.round(CAL.cache.keys * t.fill);
  reg.counter('redis.keyspace.hits', '{hit}', {}, 'Successful key lookups').add(t.hits);
  reg.counter('redis.keyspace.misses', '{miss}', {}, 'Failed key lookups').add(t.misses);
  // Every miss is followed by a SET that refills the key.
  reg.counter('redis.commands.processed', '{command}', {}, 'Commands processed').add(t.hits + 2 * t.misses);
  reg.counter('redis.keys.expired', '{event}', {}, 'Keys expired').add(t.expired);
  reg.gauge('redis.commands', '{ops}/s', {}, 'Commands per second').set(Math.round((t.hits + 2 * t.misses) / t.dtSec));
  reg.upDown('redis.clients.connected', '{client}', {}, 'Connected clients').set(t.clients);
  reg.gauge('redis.db.keys', '{key}', { db: 'db0' }, 'Keys in the database').set(keys);
  reg.gauge('redis.memory.used', 'By', {}, 'Memory used by Redis').set(Math.round(CAL.cache.baseMemoryMiB * MIB + keys * CAL.cache.bytesPerKey));
}

export interface PgBouncerTick {
  clientsActive: number;
  clientsWaiting: number;
  clientsIdle: number;
  serversActive: number;
  serversIdle: number;
}

export function recordPgBouncer(reg: MetricRegistry, t: PgBouncerTick): void {
  const c = (state: string) => reg.upDown('pgbouncer.clients', '{client}', { state }, 'Client connections by state');
  c('active').set(t.clientsActive);
  c('waiting').set(t.clientsWaiting);
  c('idle').set(t.clientsIdle);
  const s = (state: string) => reg.upDown('pgbouncer.servers', '{connection}', { state }, 'Server connections by state');
  s('active').set(t.serversActive);
  s('idle').set(t.serversIdle);
}

export function redisLog(timeMs: number, severity: LogRecord['severity'], body: string): LogRecord {
  return { resource: REDIS_SOURCE, timeMs, severity, body, attrs: {} };
}

export function pgbouncerLog(timeMs: number, severity: LogRecord['severity'], body: string): LogRecord {
  return { resource: PGBOUNCER_SOURCE, timeMs, severity, body, attrs: {} };
}
