import fs from "fs";
import path from "path";
import { Pool } from "pg";

/**
 * Tiny versioned key/value store with compare-and-swap, so two overlapping
 * requests (a tick and a reply, say) can never overwrite each other.
 * put(key, data, expected): expected=null means "must not exist yet".
 */
export interface Store {
  readonly kind: string;
  get<T>(key: string): Promise<{ version: number; data: T } | null>;
  put<T>(key: string, data: T, expectedVersion: number | null): Promise<boolean>;
  keys(prefix: string): Promise<string[]>;
}

export class MemoryStore implements Store {
  readonly kind = "memory";
  private m = new Map<string, { version: number; json: string }>();
  async get<T>(key: string) {
    const r = this.m.get(key);
    return r ? { version: r.version, data: JSON.parse(r.json) as T } : null;
  }
  async put<T>(key: string, data: T, expected: number | null) {
    const cur = this.m.get(key);
    if ((cur?.version ?? null) !== expected) return false;
    this.m.set(key, { version: (cur?.version ?? 0) + 1, json: JSON.stringify(data) });
    return true;
  }
  async keys(prefix: string) {
    return [...this.m.keys()].filter((k) => k.startsWith(prefix));
  }
}

export class FileStore implements Store {
  readonly kind = "file";
  constructor(private dir: string) {
    fs.mkdirSync(dir, { recursive: true });
  }
  private f(key: string) {
    return path.join(this.dir, encodeURIComponent(key) + ".json");
  }
  private read(key: string): { version: number; data: any } | null {
    try {
      return JSON.parse(fs.readFileSync(this.f(key), "utf8"));
    } catch {
      return null;
    }
  }
  async get<T>(key: string) {
    return this.read(key) as { version: number; data: T } | null;
  }
  async put<T>(key: string, data: T, expected: number | null) {
    // fully synchronous section: atomic within one Node process
    const cur = this.read(key);
    if ((cur?.version ?? null) !== expected) return false;
    fs.mkdirSync(this.dir, { recursive: true });
    const tmp = this.f(key) + ".tmp";
    fs.writeFileSync(tmp, JSON.stringify({ version: (cur?.version ?? 0) + 1, data }));
    fs.renameSync(tmp, this.f(key));
    return true;
  }
  async keys(prefix: string) {
    fs.mkdirSync(this.dir, { recursive: true });
    return fs
      .readdirSync(this.dir)
      .filter((n) => n.endsWith(".json"))
      .map((n) => decodeURIComponent(n.slice(0, -5)))
      .filter((k) => k.startsWith(prefix));
  }
}

export class PgStore implements Store {
  readonly kind = "postgres";
  private pool: Pool;
  private ready: Promise<void> | null = null;
  constructor(url: string, pool?: Pool) {
    this.pool = pool ?? new Pool({ connectionString: url, max: 3, idleTimeoutMillis: 10_000 });
  }
  private init() {
    this.ready ??= this.pool
      .query("create table if not exists kv (key text primary key, version int not null, data jsonb not null, updated_at timestamptz not null default now())")
      .then(() => undefined);
    return this.ready;
  }
  async get<T>(key: string) {
    await this.init();
    const r = await this.pool.query("select version, data from kv where key=$1", [key]);
    return r.rowCount ? { version: r.rows[0].version as number, data: r.rows[0].data as T } : null;
  }
  async put<T>(key: string, data: T, expected: number | null) {
    await this.init();
    if (expected === null) {
      const r = await this.pool.query("insert into kv(key, version, data) values ($1, 1, $2) on conflict do nothing", [key, JSON.stringify(data)]);
      return (r.rowCount ?? 0) === 1;
    }
    const r = await this.pool.query("update kv set data=$3, version=version+1, updated_at=now() where key=$1 and version=$2", [key, expected, JSON.stringify(data)]);
    return (r.rowCount ?? 0) === 1;
  }
  async keys(prefix: string) {
    await this.init();
    const r = await this.pool.query("select key from kv where key like $1", [prefix.replace(/[%_\\]/g, "\\$&") + "%"]);
    return r.rows.map((x) => x.key as string);
  }
}

const g = globalThis as unknown as { __store?: Store };

export function getStore(): Store {
  if (g.__store) return g.__store;
  const url = process.env.DATABASE_URL || process.env.POSTGRES_URL;
  if (url) g.__store = new PgStore(url);
  else if (process.env.VERCEL) g.__store = new MemoryStore(); // not durable: set DATABASE_URL in production
  else g.__store = new FileStore(path.join(process.cwd(), ".data"));
  return g.__store;
}

export function setStore(s: Store) {
  g.__store = s;
}
