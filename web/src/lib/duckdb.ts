import * as duckdb from "@duckdb/duckdb-wasm";
// Single-threaded exception-handling bundle, served from our own origin.
// No CDN, and no COOP/COEP headers: the eh build does not need SharedArrayBuffer.
import ehWasmUrl from "@duckdb/duckdb-wasm/dist/duckdb-eh.wasm?url";
import ehWorkerUrl from "@duckdb/duckdb-wasm/dist/duckdb-browser-eh.worker.js?url";

export type Row = Record<string, unknown>;

export interface QueryResult {
  columns: string[];
  rows: Row[];
  ms: number;
}

export interface DuckHandle {
  db: duckdb.AsyncDuckDB;
  conn: duckdb.AsyncDuckDBConnection;
  version: string;
  /** Where the parquet extension came from: our own origin, or DuckDB's CDN as a fallback. */
  extensionSource: "local" | "extensions.duckdb.org";
}

let dbPromise: Promise<DuckHandle> | null = null;

/**
 * DuckDB-Wasm loads the parquet extension on first use. scripts/fetch-duckdb-extensions.mjs
 * copies the signed extension into public/duckdb-extensions, and we point DuckDB at it so the
 * app needs no third-party CDN at runtime. If the copy is missing, DuckDB's default repository
 * is used and the boot log says so.
 */
async function useLocalExtensionRepo(conn: duckdb.AsyncDuckDBConnection, version: string): Promise<DuckHandle["extensionSource"]> {
  const repo = new URL(`${import.meta.env.BASE_URL}duckdb-extensions`, window.location.origin).toString();
  const probe = `${repo}/${version}/wasm_eh/parquet.duckdb_extension.wasm`;
  try {
    const res = await fetch(probe, { method: "HEAD" });
    const type = res.headers.get("content-type") ?? "";
    if (!res.ok || type.includes("text/html")) return "extensions.duckdb.org";
    await conn.query(`SET custom_extension_repository = '${repo.replace(/'/g, "''")}'`);
    return "local";
  } catch {
    return "extensions.duckdb.org";
  }
}

/**
 * Production builds ship the WASM gzipped (`*.wasm.gz`, see vite.config.ts) to stay under
 * the 25 MiB Cloudflare asset limit. Inflate it here into a same-origin blob URL.
 */
async function resolveWasmModule(url: string): Promise<string> {
  if (!url.endsWith(".gz")) return url;
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Could not fetch DuckDB WASM (${res.status} ${res.statusText}) from ${url}`);
  const buf = new Uint8Array(await res.arrayBuffer());
  let wasmBytes: BlobPart = buf;
  if (buf[0] === 0x1f && buf[1] === 0x8b) {
    const stream = new Blob([buf]).stream().pipeThrough(new DecompressionStream("gzip"));
    wasmBytes = await new Response(stream).arrayBuffer();
  }
  return URL.createObjectURL(new Blob([wasmBytes], { type: "application/wasm" }));
}

export function initDuckDB() {
  if (!dbPromise) {
    dbPromise = (async () => {
      const worker = new Worker(ehWorkerUrl);
      const db = new duckdb.AsyncDuckDB(new duckdb.VoidLogger(), worker);
      await db.instantiate(await resolveWasmModule(ehWasmUrl));
      await db.open({
        path: ":memory:",
        query: { castBigIntToDouble: true, castDecimalToDouble: true },
        // Probe each file with GET "Range: bytes=0-0", then read only the byte ranges the
        // query needs (Parquet footer, then the pruned row groups and projected columns).
        // Verified against a strict Range server: the first LDO search reads ~4 MB, not 32 MB.
        filesystem: { reliableHeadRequests: false, allowFullHTTPReads: true },
      });
      const conn = await db.connect();
      await conn.query("SET memory_limit = '1GB'");
      for (const s of ["SET enable_http_metadata_cache = true", "SET enable_object_cache = true"]) {
        try {
          await conn.query(s);
        } catch {
          /* setting not available in this DuckDB build */
        }
      }
      const version = await db.getVersion();
      const extensionSource = await useLocalExtensionRepo(conn, version);
      await conn.query("LOAD parquet");
      return { db, conn, version, extensionSource };
    })();
    dbPromise.catch(() => {
      dbPromise = null;
    });
  }
  return dbPromise;
}

/**
 * Arrow hands INT64 back as BigInt (lcsc_id 9900027061, stock, COUNT(*)). BigInt breaks
 * JSON.stringify and React text nodes, so every cell goes through here.
 */
export function toPlain(v: unknown): unknown {
  if (v === null || v === undefined) return null;
  switch (typeof v) {
    case "bigint": {
      const n = Number(v);
      return Number.isSafeInteger(n) ? n : v.toString();
    }
    case "number":
    case "string":
    case "boolean":
      return v;
    case "object": {
      if (v instanceof Date) return v.toISOString();
      if (v instanceof Uint8Array) return `<${v.byteLength} bytes>`;
      if (ArrayBuffer.isView(v)) return Array.from(v as unknown as ArrayLike<number | bigint>, toPlain);
      if (Array.isArray(v)) return v.map(toPlain);
      // Arrow List vectors and StructRow proxies both expose toJSON().
      const anyV = v as { toJSON?: () => unknown };
      if (typeof anyV.toJSON === "function") {
        const j = anyV.toJSON();
        if (j !== v) return toPlain(j);
      }
      const out: Record<string, unknown> = {};
      for (const [k, val] of Object.entries(v as Record<string, unknown>)) out[k] = toPlain(val);
      return out;
    }
    default:
      return String(v);
  }
}

export async function runQuery(sql: string): Promise<QueryResult> {
  const { conn } = await initDuckDB();
  const t0 = performance.now();
  const table = await conn.query(sql);
  const ms = performance.now() - t0;
  const columns = table.schema.fields.map((f) => f.name);
  const rows: Row[] = [];
  const n = table.numRows;
  const vectors = columns.map((_, i) => table.getChildAt(i));
  for (let r = 0; r < n; r++) {
    const row: Row = {};
    for (let c = 0; c < columns.length; c++) row[columns[c]] = toPlain(vectors[c]?.get(r));
    rows.push(row);
  }
  return { columns, rows, ms };
}

/** Run a statement whose result we do not need (CREATE VIEW, CREATE TABLE AS ...). */
export async function exec(sql: string): Promise<number> {
  const { conn } = await initDuckDB();
  const t0 = performance.now();
  await conn.query(sql);
  return performance.now() - t0;
}

/**
 * Register each remote Parquet file under its own absolute URL. read_parquet('<url>') then
 * resolves to a registered HTTP file that DuckDB-Wasm reads with Range requests, and the SQL
 * stays portable: the same text runs in the DuckDB CLI against the same URLs.
 */
export async function registerRemoteFiles(urls: string[]): Promise<void> {
  const { db } = await initDuckDB();
  await Promise.all(urls.map((u) => db.registerFileURL(u, u, duckdb.DuckDBDataProtocol.HTTP, false)));
}

export async function cancelRunning(): Promise<void> {
  if (!dbPromise) return;
  try {
    const { conn } = await dbPromise;
    await conn.cancelSent();
  } catch {
    /* nothing running */
  }
}

// ------------------------------------------------------------- SQL literals

export function sqlStr(s: string): string {
  return `'${s.replace(/'/g, "''")}'`;
}

export function sqlNum(n: number): string {
  if (!Number.isFinite(n)) throw new Error(`Not a finite number: ${n}`);
  return String(n);
}

// ---------------------------------------------- read-only guard (port of search.py)

const ALLOWED_PREFIXES = new Set(["select", "with", "from", "show", "describe", "desc", "explain", "summarize", "pivot", "unpivot", "values"]);
const FORBIDDEN_RE =
  /\b(insert|update|delete|drop|alter|create|replace|truncate|copy|attach|detach|install|load|pragma|export|import|checkpoint|vacuum|call|set|reset)\b/i;

/** Mirror of `validate_readonly_sql` in src/lcsc_duckdb/search.py. Throws with a readable message. */
export function validateReadonlySql(sql: string): string {
  const stripped = sql.replace(/--[^\n]*/g, " ").replace(/\/\*[\s\S]*?\*\//g, " ").trim();
  const cleaned = stripped.replace(/;+\s*$/, "").trim();
  if (!cleaned) throw new Error("Write a query first, for example: SELECT * FROM components LIMIT 20");
  if (cleaned.includes(";")) throw new Error("Run one statement at a time. Remove the extra semicolon.");
  const first = cleaned.split(/\s+/, 1)[0].toLowerCase().replace(/\($/, "");
  if (!ALLOWED_PREFIXES.has(first)) {
    throw new Error(`Only read-only queries run here. Start with SELECT, WITH, FROM, DESCRIBE or SUMMARIZE (got "${first}").`);
  }
  const withoutStrings = cleaned.replace(/'(?:''|[^'])*'/g, "''");
  const m = FORBIDDEN_RE.exec(withoutStrings);
  if (m) throw new Error(`"${m[1]}" is not allowed in a read-only query.`);
  return cleaned;
}
