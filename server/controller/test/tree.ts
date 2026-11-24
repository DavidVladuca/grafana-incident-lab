import { readFileSync } from 'node:fs';
import type { DesignTree } from '../../../src/sim/tree.ts';

export const tree: DesignTree = JSON.parse(readFileSync(new URL('../../../grafana_incident_tree_v2.json', import.meta.url), 'utf8'));
