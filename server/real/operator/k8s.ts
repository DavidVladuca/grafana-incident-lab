// A small Kubernetes API client for lab-operator: node:https with the pod's service account. No dependencies.
import { readFileSync } from 'node:fs';
import { request } from 'node:https';

const SA = '/var/run/secrets/kubernetes.io/serviceaccount';

export class KubeError extends Error {
  readonly status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

export class Kube {
  private readonly host = process.env.KUBERNETES_SERVICE_HOST ?? 'kubernetes.default.svc';
  private readonly port = Number(process.env.KUBERNETES_SERVICE_PORT ?? 443);
  private readonly ca = readFileSync(`${SA}/ca.crt`);

  private token(): string {
    return readFileSync(`${SA}/token`, 'utf8').trim(); // re-read: the token rotates
  }

  call(method: string, path: string, body?: unknown, contentType = 'application/json'): Promise<any> {
    return new Promise((resolve, reject) => {
      const payload = body === undefined ? undefined : JSON.stringify(body);
      const req = request(
        { host: this.host, port: this.port, ca: this.ca, method, path, headers: { authorization: `Bearer ${this.token()}`, accept: 'application/json', ...(payload ? { 'content-type': contentType, 'content-length': Buffer.byteLength(payload) } : {}) } },
        (res) => {
          let raw = '';
          res.on('data', (d) => (raw += d));
          res.on('end', () => {
            const status = res.statusCode ?? 0;
            if (status >= 300) return reject(new KubeError(`${method} ${path} -> HTTP ${status}: ${raw.slice(0, 300)}`, status));
            resolve(raw ? JSON.parse(raw) : {});
          });
        },
      );
      req.on('error', reject);
      req.setTimeout(30000, () => req.destroy(new Error(`${method} ${path} timed out`)));
      if (payload) req.write(payload);
      req.end();
    });
  }

  getDeployment(ns: string, name: string): Promise<any> {
    return this.call('GET', `/apis/apps/v1/namespaces/${ns}/deployments/${name}`);
  }
  patchDeployment(ns: string, name: string, patch: unknown): Promise<any> {
    return this.call('PATCH', `/apis/apps/v1/namespaces/${ns}/deployments/${name}`, patch, 'application/strategic-merge-patch+json');
  }
  scaleDeployment(ns: string, name: string, replicas: number): Promise<any> {
    return this.call('PATCH', `/apis/apps/v1/namespaces/${ns}/deployments/${name}/scale`, { spec: { replicas } }, 'application/merge-patch+json');
  }
  listPods(ns: string, selector: string): Promise<any> {
    return this.call('GET', `/api/v1/namespaces/${ns}/pods?labelSelector=${encodeURIComponent(selector)}`);
  }

  /** True when the deployment has finished rolling out: every replica updated, ready, and nothing terminating. */
  async deploymentSettled(ns: string, name: string): Promise<boolean> {
    const d = await this.getDeployment(ns, name);
    const want = d.spec.replicas ?? 0;
    const s = d.status ?? {};
    if ((s.observedGeneration ?? 0) < d.metadata.generation) return false;
    if (want === 0) return (s.replicas ?? 0) === 0;
    return (s.updatedReplicas ?? 0) === want && (s.readyReplicas ?? 0) === want && (s.replicas ?? 0) === want;
  }
}
