// Copies the DuckDB-Wasm parquet extension into public/duckdb-extensions so the app loads it
// from its own origin at runtime instead of extensions.duckdb.org. Runs before dev and build.
// The extension is signed by DuckDB; it must match the DuckDB version inside the pinned
// @duckdb/duckdb-wasm package (1.29.0 ships DuckDB v1.1.1).
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const pkg = JSON.parse(readFileSync(join(root, "node_modules/@duckdb/duckdb-wasm/package.json"), "utf8"));
const DUCKDB_FOR_WASM = { "1.29.0": "v1.1.1" };
const duckdbVersion = DUCKDB_FOR_WASM[pkg.version];
if (!duckdbVersion) {
  console.warn(`[duckdb-extensions] No DuckDB version mapping for @duckdb/duckdb-wasm ${pkg.version}; update scripts/fetch-duckdb-extensions.mjs.`);
  process.exit(0);
}
const MAX_BYTES = 25 * 1024 * 1024; // Cloudflare Workers Static Assets per-file limit

for (const name of ["parquet"]) {
  const rel = `${duckdbVersion}/wasm_eh/${name}.duckdb_extension.wasm`;
  const dst = join(root, "public/duckdb-extensions", rel);
  if (existsSync(dst)) continue;
  const url = `https://extensions.duckdb.org/${rel}`;
  try {
    const res = await fetch(url);
    if (!res.ok) throw new Error(`${res.status} ${res.statusText}`);
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.subarray(0, 4).toString("hex") !== "0061736d") throw new Error("response is not a WebAssembly module");
    if (buf.length > MAX_BYTES) throw new Error(`${buf.length} bytes exceeds the 25 MiB asset limit`);
    mkdirSync(dirname(dst), { recursive: true });
    writeFileSync(dst, buf);
    console.log(`[duckdb-extensions] ${rel} (${(buf.length / 1e6).toFixed(1)} MB)`);
  } catch (e) {
    console.warn(`[duckdb-extensions] Could not fetch ${url}: ${e.message}. The app will fall back to extensions.duckdb.org at runtime.`);
  }
}
