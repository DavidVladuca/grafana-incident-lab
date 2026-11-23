import type { Rng } from './rng.ts';

const K8S_ALPHABET = 'bcdfghjklmnpqrstvwxz2456789';

/** Deterministic ID generator. Uses its own PRNG stream so it never shifts other draws. */
export class IdGen {
  private rng: Rng;

  constructor(rng: Rng) {
    this.rng = rng;
  }

  traceId(): string {
    let id = this.rng.hex(16);
    if (/^0+$/.test(id)) id = '0'.repeat(31) + '1';
    return id;
  }

  spanId(): string {
    let id = this.rng.hex(8);
    if (/^0+$/.test(id)) id = '0'.repeat(15) + '1';
    return id;
  }

  private k8s(len: number): string {
    let s = '';
    for (let i = 0; i < len; i++) s += K8S_ALPHABET[this.rng.int(0, K8S_ALPHABET.length - 1)];
    return s;
  }

  /** Pod-template-hash style suffix of a ReplicaSet name, e.g. `6d8f9c7b4`. */
  replicaSetHash(): string {
    return this.k8s(9);
  }

  /** Random pod suffix, e.g. `x2k9p`. */
  podSuffix(): string {
    return this.k8s(5);
  }

  /** Postgres backend PID-like number. */
  pid(): number {
    return this.rng.int(1000, 99999);
  }
}
