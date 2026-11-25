// Shared helpers for the real:* scripts (kind cluster, kubectl, pinned tools). Zero dependencies, Node only (no bash).
import { spawnSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { serverDir, loadEnv } from './lib.mjs';

export const realDir = join(serverDir, 'real');
export const toolsDir = join(realDir, '.tools');
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Run a command, return { code, out, err }. Never throws. */
export function run(cmd, args, opts = {}) {
  const r = spawnSync(cmd, args, { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, shell: false, ...opts });
  return { code: r.status ?? -1, out: (r.stdout ?? '').toString(), err: (r.stderr ?? '').toString() + (r.error ? String(r.error) : '') };
}
/** Run and stream output; resolves to the exit code. */
export function runLive(cmd, args, opts = {}) {
  return new Promise((resolve) => {
    const p = spawn(cmd, args, { stdio: 'inherit', ...opts });
    p.on('exit', (c) => resolve(c ?? -1));
    p.on('error', () => resolve(-1));
  });
}

export function fail(msg) {
  console.error(`\n${msg}\n`);
  process.exit(1);
}

export function checkDocker(minMemGiB = 0) {
  const r = run('docker', ['info', '--format', '{{.MemTotal}} {{.NCPU}} {{.ServerVersion}}']);
  if (r.code !== 0) fail('Docker is not running. Start Docker Desktop and try again.');
  const [mem, cpus, version] = r.out.trim().split(' ');
  const memGiB = Number(mem) / 2 ** 30;
  if (minMemGiB && memGiB < minMemGiB) {
    fail(`Docker Desktop has ${memGiB.toFixed(1)} GiB of memory, the real backend needs at least ${minMemGiB} GiB.\nRaise it (Settings → Resources, or memory= in %UserProfile%\\.wslconfig, then "wsl --shutdown") and restart Docker Desktop.`);
  }
  return { memGiB, cpus: Number(cpus), version };
}

/** Path of kind: the installed one if it has the pinned version, otherwise a checksum-verified copy in server/real/.tools. */
export async function ensureKind(env = loadEnv()) {
  const want = env.KIND_VERSION;
  const onPath = run('kind', ['version']);
  if (onPath.code === 0 && onPath.out.includes(want)) return 'kind';
  const exe = join(toolsDir, process.platform === 'win32' ? 'kind.exe' : 'kind');
  if (existsSync(exe) && run(exe, ['version']).out.includes(want)) return exe;
  if (process.platform !== 'win32' || !env.KIND_SHA256_WINDOWS) {
    fail(`kind ${want} is not installed. Install it from https://kind.sigs.k8s.io/ and try again.`);
  }
  console.log(`Downloading kind ${want} (windows-amd64) into server/real/.tools ...`);
  mkdirSync(toolsDir, { recursive: true });
  const res = await fetch(`https://github.com/kubernetes-sigs/kind/releases/download/${want}/kind-windows-amd64`);
  if (!res.ok) fail(`Could not download kind: HTTP ${res.status}`);
  const buf = Buffer.from(await res.arrayBuffer());
  const sum = createHash('sha256').update(buf).digest('hex');
  if (sum !== env.KIND_SHA256_WINDOWS) fail(`kind checksum mismatch (got ${sum}). Not using the download.`);
  writeFileSync(exe, buf);
  return exe;
}

export function checkKubectl(env = loadEnv()) {
  const r = run('kubectl', ['version', '--client', '-o', 'json']);
  if (r.code !== 0) fail('kubectl is not installed. Install kubectl ' + env.KUBECTL_VERSION + ' and try again.');
  const have = JSON.parse(r.out).clientVersion;
  const want = env.KUBECTL_VERSION.replace(/^v/, '').split('.').map(Number);
  if (Math.abs(Number(have.minor.replace(/\D/g, '')) - want[1]) > 1) {
    fail(`kubectl ${have.gitVersion} is more than one minor version from the pinned ${env.KUBECTL_VERSION}.`);
  }
  return have.gitVersion;
}

export class Cluster {
  constructor(kind, name) {
    this.kind = kind;
    this.name = name;
    this.context = `kind-${name}`;
  }
  exists() {
    return run(this.kind, ['get', 'clusters']).out.split(/\r?\n/).includes(this.name);
  }
  kubectl(args, opts = {}) {
    return run('kubectl', ['--context', this.context, ...args], opts);
  }
  kubectlOrThrow(args, opts = {}) {
    const r = this.kubectl(args, opts);
    if (r.code !== 0) throw new Error(`kubectl ${args.join(' ')}: ${r.err.trim() || r.out.trim()}`);
    return r.out;
  }
  apply(yaml) {
    const r = this.kubectl(['apply', '-f', '-'], { input: yaml });
    if (r.code !== 0) throw new Error(`kubectl apply: ${r.err.trim()}`);
    return r.out;
  }
  get nodeContainer() {
    return `${this.name}-control-plane`;
  }
  create(configYaml, nodeImage, network) {
    mkdirSync(join(toolsDir), { recursive: true });
    const cfg = join(toolsDir, `kind-${this.name}.yaml`);
    writeFileSync(cfg, configYaml);
    const r = run(this.kind, ['create', 'cluster', '--name', this.name, '--image', nodeImage, '--config', cfg, '--wait', '120s'], network ? { env: { ...process.env, KIND_EXPERIMENTAL_DOCKER_NETWORK: network } } : {});
    if (r.code !== 0) throw new Error(`kind create cluster failed:\n${r.err}${r.out}`);
  }
  delete() {
    run(this.kind, ['delete', 'cluster', '--name', this.name]);
  }
  loadImage(image) {
    const r = run(this.kind, ['load', 'docker-image', image, '--name', this.name]);
    if (r.code !== 0) throw new Error(`kind load ${image}: ${r.err}`);
  }
  /** Wait until the deployment has all replicas ready. */
  async waitDeployment(ns, name, timeoutSec = 180) {
    const r = this.kubectl(['-n', ns, 'rollout', 'status', `deployment/${name}`, `--timeout=${timeoutSec}s`]);
    if (r.code !== 0) throw new Error(`deployment ${ns}/${name} not ready: ${r.err || r.out}`);
  }
}

export function readText(p) {
  return readFileSync(p, 'utf8');
}
