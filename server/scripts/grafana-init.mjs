// One-shot Grafana setup that provisioning files cannot express: restrict the "Internal" folder (author dashboards) to
// Admin, so anonymous Viewers never see it. Idempotent. Run by `obs:up`, or by hand: node server/scripts/grafana-init.mjs
// Uses the admin API (credentials from server/.env) and checks the result as an anonymous player.
import { loadEnv } from './lib.mjs';

const env = loadEnv();
const base = `http://127.0.0.1:${env.GRAFANA_PORT}`;
const auth = 'Basic ' + Buffer.from(`${env.GRAFANA_ADMIN_USER}:${env.GRAFANA_ADMIN_PASSWORD}`).toString('base64');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function api(method, path, { body, admin = true } = {}) {
  const res = await fetch(base + path, {
    method,
    headers: { 'content-type': 'application/json', ...(admin ? { authorization: auth } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(10_000),
  });
  const text = await res.text();
  let json;
  try {
    json = text ? JSON.parse(text) : {};
  } catch {
    json = { raw: text };
  }
  return { status: res.status, json };
}

/** Provisioning creates the folders shortly after Grafana is healthy. */
async function findFolder(title, { wait = true } = {}) {
  const deadline = Date.now() + (wait ? 60_000 : 0);
  for (;;) {
    const r = await api('GET', '/api/folders');
    if (r.status !== 200) throw new Error(`GET /api/folders failed with HTTP ${r.status}: ${JSON.stringify(r.json)}. Check GRAFANA_ADMIN_PASSWORD in server/.env`);
    const folder = r.json.find((f) => f.title === title);
    if (folder || Date.now() > deadline) return folder;
    await sleep(2000);
  }
}

const internal = await findFolder('Internal');
if (!internal) {
  console.error('grafana-init: the Internal folder does not exist yet (provisioning has not run). Is Grafana healthy?');
  process.exit(1);
}

// Replace the default permissions (Viewer and Editor can view/edit) with Admin only.
const set = await api('POST', `/api/folders/${internal.uid}/permissions`, { body: { items: [{ role: 'Admin', permission: 4 }] } });
if (set.status !== 200) {
  console.error(`grafana-init: could not restrict the Internal folder (HTTP ${set.status}): ${JSON.stringify(set.json)}`);
  process.exit(1);
}

// A folder left over from before the player dashboards existed (step 1 provisioned an empty "Incidents" folder).
const stale = await findFolder('Incidents', { wait: false });
if (stale) {
  const content = await api('GET', `/api/search?folderUIDs=${stale.uid}`);
  if (content.status === 200 && content.json.length === 0) {
    await api('DELETE', `/api/folders/${stale.uid}`);
    console.log('grafana-init: removed the empty "Incidents" folder');
  }
}

// Verify as an anonymous player.
const internalDash = await api('GET', `/api/search?type=dash-db&folderUIDs=${internal.uid}`);
async function seenByPlayer() {
  const visible = (await api('GET', '/api/search?type=dash-db', { admin: false })).json;
  const listed = Array.isArray(visible) ? visible.filter((d) => d.folderUid === internal.uid || d.folderTitle === 'Internal').length : 0;
  const folders = (await api('GET', '/api/folders', { admin: false })).json;
  const folderListed = Array.isArray(folders) && folders.some((f) => f.uid === internal.uid || f.title === 'Internal');
  const direct = await Promise.all((internalDash.json ?? []).map((d) => api('GET', `/api/dashboards/uid/${d.uid}`, { admin: false })));
  const open = direct.filter((r) => r.status === 200).length;
  return { listed, folderListed, open };
}

// On a new Grafana the search results can lag behind the permission change, so give them time to catch up.
const deadline = Date.now() + 60_000;
let seen = await seenByPlayer();
while ((seen.listed || seen.folderListed || seen.open) && Date.now() < deadline) {
  await sleep(2000);
  seen = await seenByPlayer();
}
if (seen.listed || seen.folderListed || seen.open) {
  console.error(`grafana-init: anonymous players can still see the Internal folder (dashboards listed: ${seen.listed}, folder listed: ${seen.folderListed}, openable by uid: ${seen.open})`);
  process.exit(1);
}
console.log(`grafana-init: Internal folder is Admin-only (${internalDash.json.length} dashboards hidden from anonymous players)`);
