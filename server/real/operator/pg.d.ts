// Minimal types for the part of 'pg' the operator uses (the image installs the real package).
declare module 'pg' {
  export class Client {
    constructor(config: Record<string, unknown>);
    connect(): Promise<void>;
    query(text: string, values?: unknown[]): Promise<{ rowCount: number | null; rows: any[] }>;
    end(): Promise<void>;
  }
  const pg: { Client: typeof Client };
  export default pg;
}
