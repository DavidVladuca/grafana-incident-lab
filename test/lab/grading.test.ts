// Incident 1 grading: verdicts follow the design, every problem has feedback, and nothing but a correct report names
// the answer.

import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { createGrader } from '../../server/game/grade.ts';
import { diagnosisCategories } from '../../src/data/diagnoses.ts';

const grade = createGrader(fileURLToPath(new URL('../../grafana_incident_tree_FINAL_ARCHITECTURE.json', import.meta.url)));
const ids = diagnosisCategories.flatMap((c) => c.entries.map((e) => e.id));
const results = ids.map((id) => grade('n-root', id)!);
const withVerdict = (verdict: string) => results.filter((r) => r.verdict === verdict).map((r) => r.diagnosisId).sort();

describe('Incident 3 grading', () => {
  const third = ids.map((id) => grade('n-AA', id)!);
  const verdicts = (verdict: string) => third.filter((r) => r.verdict === verdict).map((r) => r.diagnosisId).sort();

  it('accepts only the call inside the transaction, and calls its trigger, consequences and latent faults close', () => {
    expect(verdicts('correct')).toEqual(['application.payment_in_transaction']);
    expect(verdicts('close')).toEqual([
      'database.long_held_locks',
      'database.pool_wait',
      'payment.missing_guard',
      'payment.nonidempotent_retry',
      'payment.provider_degradation',
    ]);
    expect(verdicts('wrong')).toHaveLength(ids.length - 6);
  });

  it('answers every problem in full', () => {
    for (const r of third) {
      expect(r.headline.length, r.diagnosisId).toBeGreaterThan(10);
      expect(r.summary.length, r.diagnosisId).toBeGreaterThan(20);
      expect(r.sections.length, r.diagnosisId).toBeGreaterThan(1);
    }
  });

  it('does not give the answer away before it is found', () => {
    for (const r of third.filter((r) => r.verdict !== 'correct')) {
      expect(JSON.stringify([r.headline, r.summary, r.sections]), r.diagnosisId).not.toMatch(/transaction|BEGIN|COMMIT/i);
    }
  });
});

describe('Incident 2 grading', () => {
  const second = ids.map((id) => grade('n-A', id)!);
  const verdicts = (verdict: string) => second.filter((r) => r.verdict === verdict).map((r) => r.diagnosisId).sort();

  it('accepts only the missing index, and calls its symptoms and trigger close', () => {
    expect(verdicts('correct')).toEqual(['database.missing_index']);
    expect(verdicts('close')).toEqual(['database.pool_wait', 'database.query_saturation', 'traffic.spike']);
    expect(verdicts('wrong')).toHaveLength(ids.length - 4);
  });

  it('answers every problem in full', () => {
    for (const r of second) {
      expect(r.headline.length, r.diagnosisId).toBeGreaterThan(10);
      expect(r.summary, r.diagnosisId).not.toContain('not written yet');
      expect(r.sections.length, r.diagnosisId).toBeGreaterThan(1);
    }
  });

  it('does not give the answer away before it is found', () => {
    for (const r of second.filter((r) => r.verdict !== 'correct')) {
      // Where to look may be named by its panel; what is wrong there may not.
      const said = JSON.stringify([r.headline, r.summary, r.sections]);
      expect(said, r.diagnosisId).not.toMatch(/index|sequential|seq scan|composite|full reads?/i);
    }
  });
});

describe('Incident 1 grading', () => {
  it('accepts only the memory leak, and calls the two real symptoms close', () => {
    expect(withVerdict('correct')).toEqual(['application.memory_leak']);
    expect(withVerdict('close')).toEqual(['database.pool_wait', 'infrastructure.replica_churn']);
    expect(withVerdict('wrong')).toHaveLength(ids.length - 3);
  });

  it('answers every problem with a headline, a summary and sections', () => {
    for (const r of results) {
      expect(r.headline.length, r.diagnosisId).toBeGreaterThan(10);
      expect(r.summary.length, r.diagnosisId).toBeGreaterThan(20);
      expect(r.sections.length, r.diagnosisId).toBeGreaterThan(1);
    }
  });

  it('does not give the answer away before it is found', () => {
    for (const r of results.filter((r) => r.verdict !== 'correct')) {
      expect(JSON.stringify([r.headline, r.summary, r.sections]), r.diagnosisId).not.toMatch(/leak|retain|never released/i);
    }
  });

  it('rejects unknown nodes, nodes without feedback, and unknown problems', () => {
    expect(grade('n-ZZ', 'application.memory_leak')).toBeNull();
    expect(grade('n-B', 'application.memory_leak')).toBeNull();
    expect(grade('n-root', 'toString')).toBeNull();
    expect(grade('constructor', 'application.memory_leak')).toBeNull();
  });
});
