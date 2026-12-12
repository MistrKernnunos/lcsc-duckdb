# Partscope

Partscope searches the in-stock files from `lcsc-db export-web` in the browser.
It uses one local DuckDB-Wasm EH worker. It needs no Python server or cross-origin
isolation headers.

## Run locally

Use Node 24 and a populated catalog. From the repository root run

```sh
uv run lcsc-db export-web web/public/data
cd web
npm install
npm run dev
```

The install script fetches the official Parquet extension for DuckDB-Wasm
1.32.0, checks its SHA-256 and caches it in `public/duckdb`. If install
scripts are disabled, run `node extension.mjs` before development or build.
Update the extension version and digest alongside any engine upgrade. The
worker, engine, Parquet extension and IBM Plex fonts all ship with the app.

## Overview and deep links

The overview at `/` compares five current sense amplifiers from the 2026-12-12
CDFER snapshot while DuckDB-Wasm loads. Select a chip and drag the LO and HI
dials, or use the arrow keys to step by 1 V. **Find matches** applies the
displayed bounds and a 400 kHz bandwidth floor to the loaded in-stock catalog.
**Random part** samples the active catalog. The catalog notes also describe
a separate full jlcparts export.

Open `/search` or `/#/search` for the default bench. The existing `/app` and
`/#/workbench` links still work. Use `/search?q=C2060769` for a lookup or
`/search?preset=ldo`, `/search?preset=current-sense` and
`/search?preset=resistor` for the tickets. Append `&lo=-1&hi=12` to the
current-sense link to set the voltage window in volts and sort by unit price.
The Partscope wordmark returns to the overview. History routes need an
index fallback, enabled in the Workers static asset configuration.

## Using the workbench

The amplifier preset opens when its subcategory is available. The top search
always starts a new global lookup. Select a category to work with its
parameters. Select an existing parameter to change it. The brass segment is
the required interval and the teal trace is the part's range. Each axis spans
the current result page and target. The two endpoints below the bar are the
part's actual bounds.

As in `CatalogDB.search`, minimum tests the upper bound, maximum tests the
lower bound and exact tests inclusion of the point with a 0.001% tolerance.
Use **Covers range** to require both endpoints. The LDO preset uses a 9 V
supply ceiling check. Confirm the lower input limit in the datasheet.

The SQL drawer starts with the current page query. Copy a source to reuse
its `read_parquet(...)` expression. Run a single read-only statement.
The result grid shows at most 500 rows. List queries avoid raw JSON. The
details drawer reads one component and its attributes on demand.

Copy CLI produces `lcsc-db search` arguments quoted for PowerShell. Use
UTF-8 output when redirecting the CLI on Windows (`$env:PYTHONIOENCODING="utf-8"`).
The CLI uses substring matching for category and package and can also search
raw attributes, so it may return more results than the browser's exact category
and package filters. Use Copy SQL to reproduce the exact browser selection.
Copy filter JSON includes the search settings and SI values in base units.

## Build and host

Run `npx tsc --noEmit`, `npm test` and `npm run build`. To exercise the
production files with a local catalog containing the three presets and
C2060769, run `npx playwright install chromium` and `npm run smoke`. The
test can also use an installed Chromium executable via `CHROME_PATH`. It
serves the build on a temporary loopback port and checks real byte-range reads.

Wrangler serves `dist` as static assets. Vite gzip-compresses the EH binary
under a `.wasm.bin` name to stay under the [Workers per-file limit](https://developers.cloudflare.com/workers/platform/limits/).
The browser decompresses it before instantiation.

For a separate catalog host, build in a checkout without `public/data` and
set `VITE_DATA_BASE_URL` to the directory containing `manifest.json`. The
default is `/data`. Export paths already include any version prefix. Serve
Parquet without transfer compression, support HEAD and GET with byte ranges,
and expose Content-Length, Accept-Ranges and Content-Range to the app origin.
Allow Range in cross-origin requests. Publish the partitions before the
manifest. Check individual file sizes before hosting catalog files on Workers.
