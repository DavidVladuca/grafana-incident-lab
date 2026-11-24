import { describe, expect, it } from 'vitest';
import { FEEDBACK, RECOGNIZERS, buildAnswerKey, catalogNames, checkDiagnosis, isCatalogName, newDiagnosisRecord, recordDiagnosis, type AnswerKey } from '../../../src/sim/diagnosis.ts';
import { tree } from './tree.ts';

const catalog = tree.designMeta.diagnosisCatalog;
const kinds = tree.designMeta.diagnosisKinds;
const incidentNodes = Object.values(tree.nodes).filter((n) => n.choices.length > 0);
const causes = new Set(kinds['cause (can be primary)']);
const keys = Object.fromEntries(incidentNodes.map((n) => [n.id, buildAnswerKey(n, catalog)]));

/** Context-only secondary text: says what is NOT the root and names no diagnosis. */
const CONTEXT_ONLY = [/larger memory limit only delays the crash/i, /replica count contributes/i, /larger tier does not help/i, /pgbouncer multiplexing does not help/i];

describe('answer keys from the tree', () => {
  it('has a recognizer for every catalog entry and none for a missing one', () => {
    expect(Object.keys(RECOGNIZERS).sort()).toEqual([...catalogNames(catalog)].sort());
  });

  it('covers all 21 incident nodes (1 + 4 + 16), each with at least one primary', () => {
    expect(incidentNodes).toHaveLength(21);
    for (const n of incidentNodes) expect(keys[n.id]!.key.primary.length, n.id).toBeGreaterThan(0);
  });

  it('every primary is a catalog entry of kind "cause"; only n-D has two', () => {
    for (const n of incidentNodes) {
      for (const p of keys[n.id]!.key.primary) {
        expect(isCatalogName(catalog, p), `${n.id}: ${p}`).toBe(true);
        expect(causes.has(p), `${n.id}: ${p} is not a cause`).toBe(true);
      }
      expect(keys[n.id]!.key.primary.length, n.id).toBe(n.id === 'n-D' ? 2 : 1);
    }
  });

  it('every secondary is a catalog entry, never also a primary, and nothing in the text is silently ignored', () => {
    for (const n of incidentNodes) {
      const { key, unrecognized } = keys[n.id]!;
      for (const s of key.secondary) {
        expect(isCatalogName(catalog, s), `${n.id}: ${s}`).toBe(true);
        expect(key.primary.includes(s), `${n.id}: ${s} is both`).toBe(false);
      }
      for (const u of unrecognized) expect(CONTEXT_ONLY.some((re) => re.test(u)), `${n.id}: unrecognized segment "${u}"`).toBe(true);
    }
  });

  it('no node lists a distractor as true', () => {
    const distractors = new Set(kinds['distractor (usually wrong)']);
    for (const n of incidentNodes) for (const s of keys[n.id]!.key.secondary) expect(distractors.has(s), `${n.id}: ${s}`).toBe(false);
  });

  it('the key, node by node (reviewed by hand against the tree text)', () => {
    const view = Object.fromEntries(incidentNodes.map((n) => [n.id, keys[n.id]!.key]));
    expect(view['n-root']).toEqual({ primary: ['Retained request objects / memory leak'], secondary: expect.arrayContaining(['Replica churn / restart loop', 'Unbounded DB pool wait']) });
    expect(view['n-A']!.primary).toEqual(['Missing composite index']);
    expect(view['n-A']!.secondary).toEqual(expect.arrayContaining(['Query execution / CPU saturation', 'Unbounded DB pool wait', 'Traffic spikes / load shedding']));
    // The missing reservations index is explicitly NOT involved on the legacy release.
    expect(view['n-B']!.primary).toEqual(['Legacy N+1 query execution']);
    expect(view['n-B']!.secondary).toEqual(['Query execution / CPU saturation']);
    expect(view['n-C']!.primary).toEqual(['Excessive DB connections / connection ceiling']);
    expect(view['n-C']!.secondary).toEqual(expect.arrayContaining(['Retained request objects / memory leak', 'Missing composite index']));
    expect(view['n-D']!.primary).toEqual(['Retained request objects / memory leak', 'Missing composite index']);
    expect(view['n-D']!.secondary).toEqual(['Unbounded DB pool wait']);
    expect(view['n-AA']!.primary).toEqual(['External call inside DB transaction']);
    expect(view['n-AA']!.secondary).toEqual(
      expect.arrayContaining(['Long-held row locks', 'Unbounded DB pool wait', 'Provider latency or HTTP 5xx', 'Missing circuit breaker / timeout', 'Non-idempotent payment retries']),
    );
    expect(view['n-AB']!.secondary).toEqual(expect.arrayContaining(['Missing composite index', 'Synchronized TTL expiry / cache stampede', 'Stale inventory or availability']));
    expect(view['n-AD']!.secondary).toEqual(expect.arrayContaining(['Rate limit below real capacity', 'Aggressive retries / retry storm']));
    expect(view['n-BD']!.secondary).toEqual(expect.arrayContaining(['Legacy N+1 query execution', 'Overly permissive query timeout']));
    expect(view['n-BC']!.secondary).not.toContain('Insufficient DB capacity');
    expect(view['n-CA']!.secondary).toEqual(expect.arrayContaining(['Retained request objects / memory leak', 'Missing composite index']));
    expect(view['n-DD']!.secondary).toEqual(expect.arrayContaining(['Replica churn / restart loop', 'Retained request objects / memory leak']));
  });

  it('all 16 stage-2 nodes share one primary: external call inside DB transaction', () => {
    for (const n of incidentNodes.filter((x) => x.stage === 2)) expect(keys[n.id]!.key.primary).toEqual(['External call inside DB transaction']);
  });

  it('records the one design wording that differs from the catalog (n-B)', () => {
    expect(tree.nodes['n-B']!.rootCause).toContain('Legacy N+1 availability query');
    expect(catalogNames(catalog)).toContain('Legacy N+1 query execution');
  });
});

describe('checking and recording diagnoses', () => {
  const key: AnswerKey = keys['n-A']!.key;

  it('classifies primary, true-but-not-primary and wrong', () => {
    expect(checkDiagnosis(key, 'Missing composite index')).toBe('primary');
    expect(checkDiagnosis(key, 'Unbounded DB pool wait')).toBe('true-secondary');
    expect(checkDiagnosis(key, 'Redis outage')).toBe('wrong');
    expect(checkDiagnosis(key, 'Retained request objects / memory leak')).toBe('wrong');
  });

  it('first-try success is recorded', () => {
    const { record } = recordDiagnosis(newDiagnosisRecord(), key, 'Missing composite index');
    expect(record).toMatchObject({ attempts: 1, solved: true, firstTry: true, solvedWith: 'Missing composite index', secondariesFound: [] });
  });

  it('retries are unlimited; wrong ones count; true secondaries are recorded once', () => {
    let r = newDiagnosisRecord();
    for (const d of ['Redis outage', 'Unbounded DB pool wait', 'Unbounded DB pool wait', 'Low hit ratio']) r = recordDiagnosis(r, key, d).record;
    expect(r).toMatchObject({ attempts: 4, solved: false, firstTry: false, secondariesFound: ['Unbounded DB pool wait'] });
    for (let i = 0; i < 50; i++) r = recordDiagnosis(r, key, 'Redis outage').record;
    expect(r.attempts).toBe(54);
    r = recordDiagnosis(r, key, 'Missing composite index').record;
    expect(r).toMatchObject({ attempts: 55, solved: true, firstTry: false });
  });

  it('after solving, further submissions change nothing', () => {
    const solved = recordDiagnosis(newDiagnosisRecord(), key, 'Missing composite index').record;
    expect(recordDiagnosis(solved, key, 'Redis outage').record).toBe(solved);
  });

  it('does not mutate the previous record', () => {
    const r0 = newDiagnosisRecord();
    recordDiagnosis(r0, key, 'Unbounded DB pool wait');
    expect(r0).toEqual(newDiagnosisRecord());
  });

  it('Incident 2 after D: either fault is accepted as primary and the other is recorded as a true secondary', () => {
    const tie = keys['n-D']!.key;
    for (const [pick, other] of [
      ['Retained request objects / memory leak', 'Missing composite index'],
      ['Missing composite index', 'Retained request objects / memory leak'],
    ] as const) {
      const { record, verdict } = recordDiagnosis(newDiagnosisRecord(), tie, pick);
      expect(verdict).toBe('primary');
      expect(record).toMatchObject({ solved: true, firstTry: true, solvedWith: pick });
      expect(record.secondariesFound).toEqual([other]);
    }
  });

  it('feedback texts name no cause', () => {
    for (const text of Object.values(FEEDBACK)) for (const name of catalogNames(catalog)) expect(text.includes(name)).toBe(false);
  });
});
