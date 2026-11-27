import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { INITIAL_STATE, PRESET_NAMES, SCENARIO_PRESETS, STATE_FIELDS, presetScenario, validateScenario, validateState } from '../../../src/sim/contract.ts';

const design = JSON.parse(readFileSync(new URL('../../../grafana_incident_tree_FINAL_ARCHITECTURE.json', import.meta.url), 'utf8'));
const states: Record<string, unknown> = design.designMeta.states;

describe('SystemState contract', () => {
  it('validates all 85 design states', () => {
    const ids = Object.keys(states);
    expect(ids).toHaveLength(85);
    for (const id of ids) {
      const r = validateState(states[id]);
      expect(r.ok, `${id}: ${r.ok ? '' : r.errors.join('; ')}`).toBe(true);
    }
  });

  it('INITIAL_STATE equals n-root', () => {
    expect(INITIAL_STATE).toEqual(states['n-root']);
  });

  it('the plain-value states used by sim:smoke match the design (n-root and n-A)', () => {
    expect(states['n-A']).toEqual({ ...INITIAL_STATE, release: 'new-safe', memoryLeak: false });
  });

  it('covers exactly the fields of the design stateModel', () => {
    expect([...STATE_FIELDS].sort()).toEqual([...design.designMeta.stateModel.fields].sort());
  });

  it('rejects bad states with reasons', () => {
    const bad = validateState({ ...INITIAL_STATE, release: 'legacy', memoryLeak: true, replicas: 0, cache: 'redis', extra: 1 });
    expect(bad.ok).toBe(false);
    if (!bad.ok) {
      const text = bad.errors.join('\n');
      expect(text).toContain('unknown field "extra"');
    }
    const bad2 = validateState({ ...INITIAL_STATE, release: 'legacy', replicas: 0, cache: 'redis' });
    expect(bad2.ok).toBe(false);
    if (!bad2.ok) {
      const text = bad2.errors.join('\n');
      expect(text).toContain('replicas');
      expect(text).toContain('cache');
      expect(text).toContain('memoryLeak');
    }
    expect(validateState(null).ok).toBe(false);
    const { release: _release, ...partial } = INITIAL_STATE;
    expect(validateState(partial).ok).toBe(false);
  });
});

describe('Scenario contract', () => {
  it('presets validate and are copies', () => {
    for (const name of PRESET_NAMES) {
      const r = validateScenario(SCENARIO_PRESETS[name]);
      expect(r.ok, name).toBe(true);
    }
    const a = presetScenario('incident-3')!;
    a.trafficMultiplier = 99;
    expect(SCENARIO_PRESETS['incident-3'].trafficMultiplier).toBe(5);
    expect(presetScenario('nope')).toBeNull();
  });

  it('incident-3 has a 4-6 s primary tail', () => {
    expect(SCENARIO_PRESETS['incident-3'].providers.primary.tailLatencyMs).toEqual([4000, 6000]);
    expect(SCENARIO_PRESETS['incident-3'].providers.secondary.tailLatencyMs).toBeNull();
  });

  it('rejects malformed scenarios', () => {
    expect(validateScenario({ phase: 'x', trafficMultiplier: -1, providers: {} }).ok).toBe(false);
    expect(
      validateScenario({
        ...SCENARIO_PRESETS.baseline,
        providers: { primary: { tailLatencyMs: [9, 1], errorRate: 2 }, secondary: SCENARIO_PRESETS.baseline.providers.secondary },
      }).ok,
    ).toBe(false);
  });
});
