import { defineConfig, loadEnv, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import { gzipSync } from "node:zlib";
import { createReadStream, existsSync, readdirSync, readFileSync, rmSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { join, normalize, resolve } from "node:path";

/**
 * duckdb-eh.wasm is ~36 MB, above the 25 MiB per-file limit of Cloudflare Workers
 * Static Assets. After the build, gzip it to `*.wasm.gz` (~8 MB), drop the raw file
 * and point the JS chunks at the compressed name. src/lib/duckdb.ts inflates it in the
 * browser with DecompressionStream, so the WASM still ships with the app and no CDN
 * or COOP/COEP headers are needed.
 */
function gzipDuckdbWasm(): Plugin {
  let outDir = "dist";
  return {
    name: "lcsc:gzip-duckdb-wasm",
    apply: "build",
    configResolved(cfg) {
      outDir = cfg.build.outDir;
    },
    closeBundle() {
      const assetsDir = join(outDir, "assets");
      const files = readdirSync(assetsDir);
      const renames: [string, string][] = [];
      for (const f of files) {
        if (!/^duckdb-.*\.wasm$/.test(f)) continue;
        const raw = readFileSync(join(assetsDir, f));
        writeFileSync(join(assetsDir, `${f}.gz`), gzipSync(raw, { level: 9 }));
        unlinkSync(join(assetsDir, f));
        renames.push([f, `${f}.gz`]);
      }
      if (!renames.length) return;
      for (const f of readdirSync(assetsDir)) {
        if (!f.endsWith(".js")) continue;
        const p = join(assetsDir, f);
        let code = readFileSync(p, "utf8");
        let changed = false;
        for (const [from, to] of renames) {
          if (code.includes(from)) {
            code = code.split(from).join(to);
            changed = true;
          }
        }
        if (changed) writeFileSync(p, code);
      }
    },
  };
}

/**
 * Strict HTTP Range handling for /data in `vite` and `vite preview`, matching R2.
 * Vite's static server answers "Range: bytes=0-0" with the whole file, which makes
 * DuckDB-Wasm fall back to full downloads. Requests without a Range header pass through.
 */
function rangeAwareData(): Plugin {
  const makeHandler = (root: string) => (req: IncomingMessage, res: ServerResponse, next: () => void) => {
    const range = req.headers.range;
    const url = (req.url ?? "").split("?")[0];
    if (!range || !url.startsWith("/data/") || (req.method !== "GET" && req.method !== "HEAD")) return next();
    const file = normalize(join(root, decodeURIComponent(url)));
    if (!file.startsWith(root) || !existsSync(file) || !statSync(file).isFile()) return next();
    const size = statSync(file).size;
    const m = /^bytes=(\d*)-(\d*)$/.exec(range.trim());
    if (!m || (m[1] === "" && m[2] === "")) return next();
    let start: number;
    let end: number;
    if (m[1] === "") {
      start = Math.max(0, size - Number(m[2]));
      end = size - 1;
    } else {
      start = Number(m[1]);
      end = m[2] === "" ? size - 1 : Math.min(Number(m[2]), size - 1);
    }
    if (start > end || start >= size) {
      res.statusCode = 416;
      res.setHeader("Content-Range", `bytes */${size}`);
      res.end();
      return;
    }
    res.statusCode = 206;
    res.setHeader("Accept-Ranges", "bytes");
    res.setHeader("Content-Range", `bytes ${start}-${end}/${size}`);
    res.setHeader("Content-Length", String(end - start + 1));
    res.setHeader("Content-Type", file.endsWith(".json") ? "application/json" : "application/octet-stream");
    res.setHeader("Cache-Control", "no-cache");
    if (req.method === "HEAD") {
      res.end();
      return;
    }
    createReadStream(file, { start, end }).pipe(res);
  };
  return {
    name: "lcsc:range-aware-data",
    configureServer(server) {
      server.middlewares.use(makeHandler(resolve(server.config.publicDir)));
    },
    configurePreviewServer(server) {
      server.middlewares.use(makeHandler(resolve(server.config.build.outDir)));
    },
  };
}

/**
 * web/public/data holds the local export (~106 MB) for `npm run dev` and `vite preview`.
 * When the build points at a remote catalog (VITE_DATA_BASE_URL=https://data.lcsc-db.dev),
 * drop the copied data from dist so `wrangler deploy` ships only the app.
 */
function dropLocalData(dataBase: string): Plugin {
  let outDir = "dist";
  return {
    name: "lcsc:drop-local-data",
    apply: "build",
    configResolved(cfg) {
      outDir = cfg.build.outDir;
    },
    closeBundle() {
      if (!/^https?:\/\//i.test(dataBase)) return;
      const dir = join(outDir, "data");
      if (existsSync(dir)) rmSync(dir, { recursive: true, force: true });
    },
  };
}

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), "VITE_");
  const dataBase = process.env.VITE_DATA_BASE_URL ?? env.VITE_DATA_BASE_URL ?? "/data";
  return {
  plugins: [react(), rangeAwareData(), gzipDuckdbWasm(), dropLocalData(dataBase)],
  optimizeDeps: { exclude: ["@duckdb/duckdb-wasm"] },
  build: {
    target: "es2022",
    chunkSizeWarningLimit: 1500,
    assetsInlineLimit: 0,
  },
  worker: { format: "es" as const },
  };
});
