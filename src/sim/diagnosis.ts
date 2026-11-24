// Diagnosis: answer keys parsed from a node's rootCause / secondary text, checking a submission, and the record the
// game keeps (attempts, first-try success, true secondaries found). Pure and environment-neutral.
//
// The tree (grafana_incident_tree_v2.json) is the source of the key; designMeta.diagnosisCatalog is the vocabulary.
// Each catalog entry has one recognizer below. Text that no recognizer understands is reported, never guessed.

export type DiagnosisCatalog = Record<string, string[]>;

export type Verdict = 'primary' | 'true-secondary' | 'wrong';

export interface AnswerKey {
  /** Catalog names accepted as the primary diagnosis. Two when faults bind together (Incident 2 after action D). */
  primary: string[];
  /** Catalog names that are real but not the root: symptoms, consequences, triggers, slower secondary faults. */
  secondary: string[];
}

export interface KeyParse {
  key: AnswerKey;
  /** Secondary segments in which no catalog entry was recognized (context-only text). */
  unrecognized: string[];
}

/** One recognizer per catalog entry, matched on lower-case text. */
export const RECOGNIZERS: Record<string, RegExp> = {
  // Application / Code
  'Retained request objects / memory leak': /memory leak|retained request/,
  'Legacy N+1 query execution': /n\+1/,
  'External call inside DB transaction': /external call inside/,
  'Overly permissive query timeout': /overly permissive/,
  'Worker or request concurrency exhaustion': /concurrency exhaustion/,
  'Inefficient application CPU work': /inefficient application cpu/,
  'Non-atomic inventory handling': /non-atomic/,
  // Database
  'Missing composite index': /missing (composite )?index|index is missing/,
  'Excessive DB connections / connection ceiling': /connection ceiling|excessive db connections/,
  'Query execution / CPU saturation': /slow query execution|query throughput|query execution/,
  'Long-held row locks': /long-held row locks|lock convoy/,
  'Unbounded DB pool wait': /pool (waits?|saturation|exhaustion)/,
  'Insufficient DB capacity': /insufficient db capacity/,
  // Cache
  'Synchronized TTL expiry / cache stampede': /synchronized .*expiry|stampede/,
  'Stale inventory or availability': /stale/,
  'Redis outage': /redis outage/,
  'Low hit ratio': /low hit ratio/,
  // Traffic / Resilience
  'Aggressive retries / retry storm': /retry storm|immediate client retries|aggressive retries/,
  'Rate limit below real capacity': /rate limit below real capacity/,
  'Traffic spikes / load shedding': /traffic is the trigger|traffic spikes/,
  'Unbounded request queue': /unbounded request queue/,
  // Infrastructure
  'Insufficient replica capacity': /insufficient replica capacity/,
  'Memory limit too small for current workload': /memory limit too small/,
  'Replica churn / restart loop': /replica churn|pod restarts|restart loop/,
  'Unbalanced workload across replicas': /unbalanced/,
  // External Dependencies / Payments
  'Provider latency or HTTP 5xx': /provider latency/,
  'Missing circuit breaker / timeout': /circuit breaker/,
  'Provider failover policy': /failover policy/,
  'Non-idempotent payment retries': /non-idempotent/,
  'Payment reconciliation backlog': /reconciliation/,
};

/** Sentences that deny a cause ("X does not help", "Y is NOT involved") say nothing about what is true. */
const DENIAL = /does not help|not involved|not evidence/i;

export function catalogNames(catalog: DiagnosisCatalog): string[] {
  return Object.values(catalog).flat();
}

export function isCatalogName(catalog: DiagnosisCatalog, name: string): boolean {
  return catalogNames(catalog).includes(name);
}

function recognize(text: string, names: string[]): string[] {
  const lower = text.toLowerCase();
  return names.filter((n) => RECOGNIZERS[n]?.test(lower));
}

/** Parse the answer key from a node's rootCause and secondary text. */
export function buildAnswerKey(node: { rootCause: string; secondary: string }, catalog: DiagnosisCatalog): KeyParse {
  const names = catalogNames(catalog);
  const primary: string[] = [];
  // Primary: the text right after each "Category → " in rootCause (two of them for a tie), up to "(", "." or ",".
  for (const m of node.rootCause.matchAll(/→\s*([^(.,;]+)/g)) {
    for (const n of recognize(m[1]!, names)) if (!primary.includes(n)) primary.push(n);
  }
  const secondary: string[] = [];
  const unrecognized: string[] = [];
  for (const segment of node.secondary.split(/;\s+/)) {
    const kept = segment
      .split(/(?<=\.)\s+/)
      .filter((sentence) => !DENIAL.test(sentence))
      .join(' ');
    const found = recognize(kept, names).filter((n) => !primary.includes(n));
    if (!found.length && !recognize(segment, names).length) unrecognized.push(segment.trim());
    for (const n of found) if (!secondary.includes(n)) secondary.push(n);
  }
  return { key: { primary, secondary }, unrecognized };
}

export function checkDiagnosis(key: AnswerKey, name: string): Verdict {
  if (key.primary.includes(name)) return 'primary';
  if (key.secondary.includes(name)) return 'true-secondary';
  return 'wrong';
}

export interface DiagnosisRecord {
  /** Every submission, including repeats. Unlimited. */
  attempts: number;
  solved: boolean;
  /** True only if the very first submission was a primary diagnosis. */
  firstTry: boolean;
  /** The primary diagnosis that solved it. */
  solvedWith: string | null;
  /** True secondaries found: ones submitted before or after solving, plus the other half of a tie. */
  secondariesFound: string[];
  submissions: { name: string; verdict: Verdict }[];
}

export function newDiagnosisRecord(): DiagnosisRecord {
  return { attempts: 0, solved: false, firstTry: false, solvedWith: null, secondariesFound: [], submissions: [] };
}

/** Record one submission. Pure. Retries are unlimited; once solved, further submissions change nothing. */
export function recordDiagnosis(record: DiagnosisRecord, key: AnswerKey, name: string): { record: DiagnosisRecord; verdict: Verdict } {
  const verdict = checkDiagnosis(key, name);
  if (record.solved) return { record, verdict };
  const next: DiagnosisRecord = {
    ...record,
    attempts: record.attempts + 1,
    secondariesFound: [...record.secondariesFound],
    submissions: [...record.submissions, { name, verdict }],
  };
  if (verdict === 'true-secondary' && !next.secondariesFound.includes(name)) next.secondariesFound.push(name);
  if (verdict === 'primary') {
    next.solved = true;
    next.solvedWith = name;
    next.firstTry = record.attempts === 0;
    // Where two faults bind, either is accepted and the other is recorded as a true secondary.
    for (const other of key.primary) if (other !== name && !next.secondariesFound.includes(other)) next.secondariesFound.push(other);
  }
  return { record: next, verdict };
}

/** Player-facing feedback. Says whether the diagnosis is real and whether it is the root, and nothing else. */
export const FEEDBACK: Record<Verdict, string> = {
  primary: 'That is the root cause. The four operational actions are unlocked.',
  'true-secondary': 'That is real and visible in the telemetry, but it is not the root. Look for what is driving it.',
  wrong: 'The telemetry does not support that. Re-check the evidence and try another diagnosis.',
};
