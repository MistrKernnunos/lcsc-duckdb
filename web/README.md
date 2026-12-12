# lcsc-duckdb web workbench

A browser frontend for the `lcsc-db export-web` Parquet catalog. DuckDB-Wasm runs in the tab and
reads the ZSTD Parquet partitions over HTTP Range requests, so there is no backend server.
Design rationale: [DESIGN.md](./DESIGN.md).

## Run locally

```sh
lcsc-db export-web web/public/data   # once, from the repo root (needs a synced catalog)
cd web
npm install
npm run dev                          # http://localhost:5173
```

`npm run dev` and `npm run build` first run `scripts/fetch-duckdb-extensions.mjs`, which copies DuckDB's
signed `parquet` extension for the pinned DuckDB-Wasm version into `public/duckdb-extensions/`
(gitignored). At runtime the app loads it from its own origin, so the page needs no third-party CDN.
If that copy is missing, DuckDB falls back to `extensions.duckdb.org` and the startup log says so.

## Configuration

| Variable             | Default | Meaning |
|----------------------|---------|---------|
| `VITE_DATA_BASE_URL` | `/data` | Folder holding `manifest.json` and the Parquet partitions. Relative values resolve against `window.location.origin`. |

## Deploy (Cloudflare Workers Static Assets + R2)

```sh
VITE_DATA_BASE_URL=https://data.lcsc-db.dev npm run build   # drops dist/data automatically
npx wrangler deploy                                          # uses wrangler.jsonc, serves ./dist
```

- `duckdb-eh.wasm` is about 36 MB, above the 25 MiB per-file asset limit. The build gzips it to `*.wasm.gz`
  (about 8 MB) and the app inflates it in the browser with `DecompressionStream`. The single-threaded
  `eh` bundle needs no COOP/COEP headers.
- Upload the export folder to the R2 bucket behind `data.lcsc-db.dev`, and give the bucket a CORS rule that allows
  `GET` and `HEAD` from the app's origin with the `Range` request header, and exposes `Content-Length`,
  `Content-Range`, `Accept-Ranges` and `ETag`.

## Notes

- `@duckdb/duckdb-wasm` is pinned to `1.29.0`. In testing against a strict Range server, 1.30.0, 1.31.0, 1.32.0 and
  1.33.1-dev57 each downloaded every Parquet file in full (32 MB before the first result), while 1.29.0 reads only the
  footer, the pruned row groups and the projected columns (about 5.6 MB including startup metadata for the LDO preset).
  Revisit this when upgrading.
- `vite` and `vite preview` serve `/data` through a small Range-correct middleware (`vite.config.ts`), because
  Vite's static server answers `Range: bytes=0-0` with the whole file.
- List queries project only list columns. `price_json`, `attrs_json` and the part's attribute rows are read only when
  the detail drawer opens.
- Copy SQL gives the exact query that ran, with absolute Parquet URLs, so it also runs in the DuckDB CLI.
  Copy CLI and Copy filter JSON produce `lcsc-db search` and MCP `search_parts` arguments with the same filters.
