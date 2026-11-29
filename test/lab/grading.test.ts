// Incident 1 grading: verdicts follow the design, every problem has feedback, and nothing but a correct report names
// the answer.

import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { createGrader } from '../../server/game/grade.ts';
import { diagnosisCategories } from '../../src/data/diagnoses.ts';

const grade = createGrader(fileURLToPath(new URL('../../grafana_incident_tree_FINAL_ARCHITECTURE.json', import.meta.url)));
const ids = diagnosisCategories.flatMap((c) => c.entries.map((e) => e.id));
const results = ids.map((id) => grade('incident-01', id)!);
const withVerdict = (verdict: string) => results.filter((r) => r.verdict === verdict).map((r) => r.diagnosisId).sort();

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

  it('rejects unknown incidents and problems', () => {
    expect(grade('incident-02', 'application.memory_leak')).toBeNull();
    expect(grade('incident-01', 'toString')).toBeNull();
    expect(grade('constructor', 'application.memory_leak')).toBeNull();
  });
});
