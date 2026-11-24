// Spoiler scan of the built lab (dist/). The browser must only ever receive player-safe data, so the bundle must hold
// none of the design's texts (every node's symptoms, scenario, evidence, rootCause, secondary, notes and outcome, every
// choice's immediate, later and notes, every event's trigger and objective), none of the design's structure, none of the
// answer-key code, and no word that says the data is made up. Runs after `vite build` (npm run build) and in the tests.
// Usage: node server/scripts/scan-bundle.mjs [distDir]   (exit code 1 on any finding)
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join, extname } from 'node:path';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const TEXT_EXT = new Set(['.js', '.mjs', '.css', '.html', '.json', '.map', '.txt', '.svg']);
const WINDOW = 8;

/** Words in the order they appear: lower-case letters and digits only, so quoting, escaping and punctuation never hide a copy. */
function words(text) {
  const decoded = text
    .replace(/\\u([0-9a-fA-F]{4})/g, (_, h) => String.fromCharCode(parseInt(h, 16)))
    .replace(/\\x([0-9a-fA-F]{2})/g, (_, h) => String.fromCharCode(parseInt(h, 16)));
  return decoded.toLowerCase().match(/[a-z0-9]+/g) ?? [];
}

export function designTexts(tree) {
  const out = [];
  for (const e of tree.events ?? []) out.push(e.name, e.trigger, e.objective);
  for (const n of Object.values(tree.nodes ?? {})) {
    out.push(n.symptoms, n.scenario, n.evidence, n.rootCause, n.secondary, n.notes, n.outcome);
    for (const c of n.choices ?? []) out.push(c.immediate, c.later, c.notes);
  }
  return out.filter((t) => typeof t === 'string' && words(t).length >= WINDOW);
}

/** Structure and code that must never be in the browser, whatever it says. */
const FORBIDDEN_MARKERS = [
  'designMeta', 'diagnosisCatalog', 'diagnosisKinds', 'initialHiddenDefects', 'scoringEngine', 'mergeHistory',
  'new-leaky', 'new-safe', 'memoryLeak', 'buildAnswerKey', 'checkDiagnosis', 'recordDiagnosis', 'applyAction', 'ACTION_IDS', 'RECOGNIZERS', 'grafana_incident_tree',
];
const NODE_ID = /\bn-(?:root|[A-D]{1,3})\b/;
/** Words that say the data is made up. */
const MADE_UP = /telemetry-sim|simulat|\bsynthetic (?:data|telemetry|traffic|metrics|load|requests|users)|\b(?:load|traffic|telemetry|data) generator\b|\bpretend|\bartificial (?:traffic|load|data)/i;

function listFiles(dir) {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    return statSync(p).isDirectory() ? listFiles(p) : [p];
  });
}

/** Returns the findings (empty when the bundle is clean). */
export function scanBundle(distDir, tree) {
  const findings = [];
  const files = listFiles(distDir);
  if (files.length === 0) return [`${distDir} has no files: build first (npm run build)`];

  const secretWindows = new Map(); // window -> a snippet of the text it came from
  for (const text of designTexts(tree)) {
    const w = words(text);
    for (let i = 0; i + WINDOW <= w.length; i++) secretWindows.set(w.slice(i, i + WINDOW).join(' '), text.slice(0, 70));
  }

  for (const file of files) {
    const rel = file.slice(distDir.length + 1).replace(/\\/g, '/');
    if (/grafana_incident_tree/i.test(rel)) findings.push(`${rel}: the design file itself is in the bundle`);
    if (!TEXT_EXT.has(extname(file).toLowerCase())) continue;
    const text = readFileSync(file, 'utf8');

    for (const marker of FORBIDDEN_MARKERS) if (text.includes(marker)) findings.push(`${rel}: contains "${marker}"`);
    const node = NODE_ID.exec(text);
    if (node) findings.push(`${rel}: contains the node id "${node[0]}"`);
    const madeUp = MADE_UP.exec(text);
    if (madeUp) findings.push(`${rel}: contains "${madeUp[0]}" (${text.slice(Math.max(0, madeUp.index - 30), madeUp.index + 40).replace(/\s+/g, ' ')})`);

    const w = words(text);
    for (let i = 0; i + WINDOW <= w.length; i++) {
      const hit = secretWindows.get(w.slice(i, i + WINDOW).join(' '));
      if (hit) {
        findings.push(`${rel}: contains design text "${hit}…"`);
        break;
      }
    }
  }
  return findings;
}

// CLI
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const dist = process.argv[2] ?? join(root, 'dist');
  const tree = JSON.parse(readFileSync(join(root, 'grafana_incident_tree_v2.json'), 'utf8'));
  const findings = scanBundle(dist, tree);
  const texts = designTexts(tree).length;
  if (findings.length) {
    console.error(`Bundle spoiler scan FAILED (${findings.length} finding(s)):`);
    for (const f of findings) console.error(`  - ${f}`);
    process.exit(1);
  }
  console.log(`Bundle spoiler scan passed: ${listFiles(dist).length} files in ${dist.replace(root, '.')} checked against ${texts} design texts, ${FORBIDDEN_MARKERS.length} forbidden markers and node ids.`);
}
