import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { CategoryRail, type CatNode, type CatRow } from "./components/CategoryRail";
import { CopyButton } from "./components/CopyButton";
import { FilterTable } from "./components/FilterTable";
import { PartDrawer } from "./components/PartDrawer";
import { ResultsTable, type PartRef } from "./components/ResultsTable";
import { SourcingStrip } from "./components/SourcingStrip";
import { SqlConsole } from "./components/SqlConsole";
import { exec, initDuckDB, registerRemoteFiles, runQuery, sqlStr, type Row } from "./lib/duckdb";
import { categoryByName, categoryBySlug, dataBaseUrl, dataUrl, fetchManifest, formatBytes, ManifestMissingError, type Manifest } from "./lib/manifest";
import { PRESETS, presetFilters, type Preset } from "./lib/presets";
import {
  attrStatsSql,
  buildCli,
  buildFilterJson,
  buildSearchSql,
  compileFilter,
  emptyFilterFor,
  partitionUrls,
  quickSearchPlan,
  type AttrStat,
  type CompiledFilter,
  type ParamFilter,
  type QuickKind,
  type Workbench,
} from "./lib/query";
import { makeScale, type Scale } from "./lib/scale";
import { formatInt } from "./lib/units";

const PAGE = 100;

interface BootStep {
  label: string;
  detail: string;
  ms: number;
}

type Boot =
  | { status: "loading"; steps: BootStep[] }
  | { status: "ready"; steps: BootStep[]; manifest: Manifest; tree: CatNode[]; totalMs: number; duckdbVersion: string }
  | { status: "error"; steps: BootStep[]; error: string; missing: boolean; url?: string };

interface Results {
  rows: Row[];
  total: number;
  ms: number;
  sql: string;
  compiled: CompiledFilter[];
  key: string;
}

interface QuickBlock {
  kind: QuickKind;
  rows: Row[];
  total: number;
  ms: number;
}

const QUICK_LABEL: Record<QuickKind, string> = {
  lcsc: "LCSC code",
  prefix: "Part number starts with",
  keyword: "Keyword match",
};

function quickCount(b: QuickBlock): string {
  if (b.total === 0) return "no matches";
  if (b.rows.length === 0) return `${formatInt(b.total)} found, top results already listed above`;
  if (b.rows.length < b.total) return `showing ${formatInt(b.rows.length)} of ${formatInt(b.total)}`;
  return b.total === 1 ? "1 match" : `${formatInt(b.total)} matches`;
}

function defaultWorkbench(manifest: Manifest): Workbench {
  return fromPreset(PRESETS[0], manifest) ?? {
    slug: manifest.categories[0].slug,
    category: manifest.categories[0].category,
    subcategory: null,
    filters: [],
    library: "all",
    pkg: "",
    minStock: 1,
    qty: 1,
    maxPrice: "",
    sort: "stock_desc",
  };
}

function fromPreset(p: Preset, manifest: Manifest): Workbench | null {
  const cat = categoryByName(manifest, p.category);
  if (!cat) return null;
  return {
    slug: cat.slug,
    category: cat.category,
    subcategory: p.subcategory,
    filters: presetFilters(p),
    library: p.library ?? "all",
    pkg: p.pkg ?? "",
    minStock: 1,
    qty: p.qty ?? 1,
    maxPrice: "",
    sort: p.sort ?? "price_asc",
  };
}

// --------------------------------------------------------------- URL hash state

interface HashState {
  wb?: Workbench;
  q?: string;
}

function readHash(manifest: Manifest): HashState {
  const h = window.location.hash.slice(1);
  if (!h) return {};
  try {
    const params = new URLSearchParams(h);
    const out: HashState = {};
    const w = params.get("w");
    if (w) {
      const parsed = JSON.parse(w) as Workbench;
      const cat = categoryBySlug(manifest, parsed.slug);
      if (cat) out.wb = { ...parsed, category: cat.category, filters: (parsed.filters ?? []).map((f, i) => ({ ...f, id: `h${i}${Date.now()}` })) };
    }
    const q = params.get("q");
    if (q) out.q = q;
    return out;
  } catch {
    return {};
  }
}

function writeHash(wb: Workbench | null, q: string) {
  const params = new URLSearchParams();
  if (wb) {
    const { filters, ...rest } = wb;
    params.set("w", JSON.stringify({ ...rest, filters: filters.map(({ id: _id, ...f }) => f) }));
  }
  if (q.trim()) params.set("q", q.trim());
  const next = `#${params.toString()}`;
  if (next !== window.location.hash) history.replaceState(null, "", next);
}

// --------------------------------------------------------------- boot

async function boot(onStep: (s: BootStep) => void): Promise<{ manifest: Manifest; tree: CatNode[]; version: string }> {
  const [mf, duck] = await Promise.all([
    fetchManifest().then((r) => {
      onStep({ label: "manifest.json", detail: `${r.manifest.categories.length} categories, ${formatBytes(r.manifest.totals.parquet_bytes)} of Parquet`, ms: r.ms });
      return r;
    }),
    (async () => {
      const t0 = performance.now();
      const d = await initDuckDB();
      onStep({
        label: "DuckDB-Wasm",
        detail: `${d.version}, single-threaded eh bundle, memory_limit 1GB, parquet extension from ${d.extensionSource === "local" ? "this site" : "extensions.duckdb.org (run npm run fetch-extensions to self-host)"}`,
        ms: performance.now() - t0,
      });
      return d;
    })(),
  ]);
  const m = mf.manifest;
  const files = [m.meta.meta, m.meta.category_stats, m.meta.category_attr_stats, ...Object.values(m.index)];
  for (const c of m.categories) if (c.in_stock) files.push(c.in_stock.components, c.in_stock.attrs);
  await registerRemoteFiles(files.map(dataUrl));
  for (const [name, path] of [
    ["category_stats", m.meta.category_stats],
    ["category_attr_stats", m.meta.category_attr_stats],
    ["meta", m.meta.meta],
  ] as const) {
    const ms = await exec(`CREATE OR REPLACE TABLE ${name} AS SELECT * FROM read_parquet(${sqlStr(dataUrl(path))})`);
    const c = await runQuery(`SELECT count(*) AS n FROM ${name}`);
    onStep({ label: `${name}.parquet`, detail: `${formatInt(Number(c.rows[0].n))} rows loaded into memory`, ms });
  }
  await exec(`CREATE OR REPLACE VIEW lookup AS SELECT * FROM read_parquet(${sqlStr(dataUrl(m.index.lookup_in_stock))})`);

  const stats = await runQuery(
    `SELECT category, subcategory, in_stock_parts, basic_parts, preferred_parts
     FROM category_stats WHERE in_stock_parts > 0
     ORDER BY category, in_stock_parts DESC`,
  );
  const byCat = new Map<string, CatRow[]>();
  for (const r of stats.rows as unknown as CatRow[]) {
    if (!byCat.has(r.category)) byCat.set(r.category, []);
    byCat.get(r.category)!.push(r);
  }
  const tree: CatNode[] = m.categories
    .filter((c) => c.in_stock)
    .map((c) => ({ category: c.category, slug: c.slug, inStock: c.in_stock_parts, basic: c.basic_parts, subs: byCat.get(c.category) ?? [] }))
    .sort((a, b) => b.inStock - a.inStock);
  return { manifest: m, tree, version: duck.version };
}

function BootScreen({ boot }: { boot: Boot }) {
  return (
    <main className="boot" aria-busy={boot.status === "loading"}>
      <h1>lcsc-duckdb</h1>
      {boot.status === "error" ? (
        <div className="boot-error" role="alert">
          {boot.missing ? (
            <>
              <h2>No catalog export found</h2>
              <p>
                The page looked for <code>{boot.url}</code> and did not get a manifest. Build the Parquet export into <code>web/public/data</code>, then reload:
              </p>
              <pre className="cmd">
                lcsc-db sync{"\n"}lcsc-db export-web web/public/data
              </pre>
              <p>
                To read a deployed export instead, set <code>VITE_DATA_BASE_URL</code> (for example <code>https://data.lcsc-db.dev</code>) and restart the dev server.
              </p>
              <p className="muted">{boot.error}</p>
            </>
          ) : (
            <>
              <h2>Startup failed</h2>
              <p>{boot.error}</p>
              <p>Reload the page. If it fails again, check the browser console and that the data URL serves HTTP Range requests.</p>
            </>
          )}
        </div>
      ) : (
        <p className="boot-wait">Starting DuckDB-Wasm and reading the catalog index from {dataBaseUrl()}</p>
      )}
      <ol className="boot-log" aria-label="Startup steps">
        {boot.steps.map((s) => (
          <li key={s.label}>
            <span className="boot-label">{s.label}</span>
            <span className="boot-detail">{s.detail}</span>
            <span className="num boot-ms">{s.ms.toFixed(0)} ms</span>
          </li>
        ))}
      </ol>
    </main>
  );
}

// --------------------------------------------------------------- app

export default function App() {
  const [bootState, setBoot] = useState<Boot>({ status: "loading", steps: [] });
  const [wb, setWb] = useState<Workbench | null>(null);
  const [stats, setStats] = useState<AttrStat[]>([]);
  const [statsLoading, setStatsLoading] = useState(false);
  const [results, setResults] = useState<Results | null>(null);
  const [searching, setSearching] = useState(false);
  const [searchErr, setSearchErr] = useState<string | null>(null);
  const [quickQ, setQuickQ] = useState("");
  const [quickInput, setQuickInput] = useState("");
  const [quick, setQuick] = useState<{ blocks: QuickBlock[]; loading: boolean; error: string | null }>({ blocks: [], loading: false, error: null });
  const [drawer, setDrawer] = useState<PartRef | null>(null);
  const [consoleOpen, setConsoleOpen] = useState(false);
  const [consoleSql, setConsoleSql] = useState("");
  const [railOpen, setRailOpen] = useState(false);
  const searchSeq = useRef(0);
  const quickSeq = useRef(0);
  const consoleTouched = useRef(false);

  // ---- boot
  useEffect(() => {
    let live = true;
    const steps: BootStep[] = [];
    const t0 = performance.now();
    boot((s) => {
      steps.push(s);
      if (live) setBoot({ status: "loading", steps: [...steps] });
    })
      .then(({ manifest, tree, version }) => {
        if (!live) return;
        setBoot({ status: "ready", steps, manifest, tree, totalMs: performance.now() - t0, duckdbVersion: version });
        const h = readHash(manifest);
        setWb(h.wb ?? defaultWorkbench(manifest));
        if (h.q) {
          setQuickInput(h.q);
          setQuickQ(h.q);
        }
      })
      .catch((e: unknown) => {
        if (!live) return;
        const missing = e instanceof ManifestMissingError;
        setBoot({ status: "error", steps, error: (e as Error).message, missing, url: missing ? (e as ManifestMissingError).url : undefined });
      });
    return () => {
      live = false;
    };
  }, []);

  const manifest = bootState.status === "ready" ? bootState.manifest : null;
  const activeCat = manifest && wb ? categoryBySlug(manifest, wb.slug) ?? null : null;

  // ---- hash
  useEffect(() => {
    if (manifest) writeHash(wb, quickQ);
  }, [manifest, wb, quickQ]);

  // ---- console views follow the active category
  useEffect(() => {
    if (!activeCat) return;
    const urls = partitionUrls(activeCat);
    if (!urls) return;
    void exec(`CREATE OR REPLACE VIEW components AS SELECT * FROM read_parquet(${sqlStr(urls.components)})`);
    void exec(`CREATE OR REPLACE VIEW attrs AS SELECT * FROM read_parquet(${sqlStr(urls.attrs)})`);
  }, [activeCat]);

  // ---- attribute stats for the selection
  const selCategory = wb?.category ?? null;
  const selSub = wb?.subcategory ?? null;
  useEffect(() => {
    if (!manifest || !selCategory) return;
    let live = true;
    setStatsLoading(true);
    runQuery(attrStatsSql(selCategory, selSub))
      .then((r) => {
        if (!live) return;
        setStats(
          r.rows.map((x) => {
            let samples: string[] = [];
            try {
              samples = x.sample_values_json ? (JSON.parse(String(x.sample_values_json)) as string[]) : [];
            } catch {
              samples = [];
            }
            return {
              attr_slug: String(x.attr_slug),
              attr_name: String(x.attr_name),
              unit_type: String(x.unit_type),
              part_count: Number(x.part_count),
              numeric_count: Number(x.numeric_count),
              min_val: x.min_val as number | null,
              max_val: x.max_val as number | null,
              p05_val: x.p05_val as number | null,
              p50_val: x.p50_val as number | null,
              p95_val: x.p95_val as number | null,
              samples: samples.map(String),
            };
          }),
        );
      })
      .catch(() => live && setStats([]))
      .finally(() => live && setStatsLoading(false));
    return () => {
      live = false;
    };
  }, [manifest, selCategory, selSub]);

  // ---- compiled filters + one shared scale per parameter
  const compiled = useMemo(() => (wb ? wb.filters.map(compileFilter) : []), [wb]);
  const statBySlug = useMemo(() => new Map(stats.map((s) => [s.attr_slug, s])), [stats]);
  const scales = useMemo(() => {
    const out: Record<string, Scale> = {};
    for (const c of compiled) out[c.filter.id] = makeScale(statBySlug.get(c.filter.attr) ?? null, c.target);
    return out;
  }, [compiled, statBySlug]);

  const built = useMemo(() => (wb && activeCat ? buildSearchSql(wb, activeCat, { limit: PAGE, offset: 0 }) : null), [wb, activeCat]);

  // ---- run the parametric search (debounced)
  useEffect(() => {
    if (!built || !built.sql) return;
    const seq = ++searchSeq.current;
    const timer = window.setTimeout(async () => {
      setSearching(true);
      setSearchErr(null);
      try {
        const r = await runQuery(built.sql);
        if (seq !== searchSeq.current) return;
        setResults({
          rows: r.rows,
          total: r.rows.length ? Number(r.rows[0].total_matches) : 0,
          ms: r.ms,
          sql: built.sql,
          compiled: built.compiled,
          key: built.sql,
        });
      } catch (e) {
        if (seq === searchSeq.current) setSearchErr((e as Error).message);
      } finally {
        if (seq === searchSeq.current) setSearching(false);
      }
    }, 280);
    return () => window.clearTimeout(timer);
  }, [built]);

  // Preload the console with the current search until the user edits it.
  useEffect(() => {
    if (built?.sql && !consoleTouched.current) setConsoleSql(built.sql);
  }, [built]);

  const loadMore = async () => {
    if (!wb || !activeCat || !results) return;
    const more = buildSearchSql(wb, activeCat, { limit: PAGE, offset: results.rows.length });
    setSearching(true);
    try {
      const r = await runQuery(more.sql);
      setResults((prev) => (prev && prev.key === results.key ? { ...prev, rows: [...prev.rows, ...r.rows], ms: r.ms } : prev));
    } catch (e) {
      setSearchErr((e as Error).message);
    } finally {
      setSearching(false);
    }
  };

  // ---- quick search
  useEffect(() => {
    if (!manifest) return;
    const q = quickQ.trim();
    const seq = ++quickSeq.current;
    if (!q) {
      setQuick({ blocks: [], loading: false, error: null });
      return;
    }
    const plan = quickSearchPlan(q, dataUrl(manifest.index.lookup_in_stock));
    setQuick({ blocks: [], loading: true, error: null });
    (async () => {
      const blocks: QuickBlock[] = [];
      try {
        for (const step of plan) {
          const r = await runQuery(step.sql);
          if (seq !== quickSeq.current) return;
          const seen = new Set(blocks.flatMap((b) => b.rows.map((x) => x.lcsc)));
          blocks.push({ kind: step.kind, rows: r.rows.filter((x) => !seen.has(x.lcsc)), total: r.rows.length ? Number(r.rows[0].total_matches) : 0, ms: r.ms });
          setQuick({ blocks: [...blocks], loading: blocks.length < plan.length, error: null });
        }
      } catch (e) {
        if (seq === quickSeq.current) setQuick({ blocks, loading: false, error: (e as Error).message });
      }
    })();
  }, [quickQ, manifest]);

  useEffect(() => {
    const t = window.setTimeout(() => setQuickQ(quickInput), 300);
    return () => window.clearTimeout(t);
  }, [quickInput]);

  // ---- mutations
  const patchWb = useCallback((patch: Partial<Workbench>) => setWb((w) => (w ? { ...w, ...patch } : w)), []);
  const patchFilter = useCallback(
    (id: string, patch: Partial<ParamFilter>) => setWb((w) => (w ? { ...w, filters: w.filters.map((f) => (f.id === id ? { ...f, ...patch } : f)) } : w)),
    [],
  );
  const removeFilter = useCallback((id: string) => setWb((w) => (w ? { ...w, filters: w.filters.filter((f) => f.id !== id) } : w)), []);
  const addFilter = useCallback((s: AttrStat) => setWb((w) => (w ? { ...w, filters: [...w.filters, emptyFilterFor(s)] } : w)), []);

  const selectCategory = (category: string, subcategory: string | null) => {
    if (!manifest) return;
    const cat = categoryByName(manifest, category);
    if (!cat) return;
    setWb((w) => {
      const sameCat = w?.category === category;
      return {
        slug: cat.slug,
        category,
        subcategory,
        filters: sameCat ? w!.filters : [],
        library: w?.library ?? "all",
        pkg: sameCat ? w!.pkg : "",
        minStock: w?.minStock ?? 1,
        qty: w?.qty ?? 1,
        maxPrice: w?.maxPrice ?? "",
        sort: w?.sort ?? "stock_desc",
      };
    });
    setResults(null);
    setQuickInput("");
    setQuickQ("");
    setRailOpen(false);
  };

  const applyPreset = (p: Preset) => {
    if (!manifest) return;
    const next = fromPreset(p, manifest);
    if (!next) return;
    setWb(next);
    setResults(null);
    setQuickInput("");
    setQuickQ("");
  };

  if (bootState.status !== "ready" || !wb || !manifest) return <BootScreen boot={bootState} />;

  const quickMode = quickQ.trim().length > 0;
  const subRow = bootState.tree.find((n) => n.category === wb.category)?.subs.find((s) => s.subcategory === wb.subcategory);
  const inStockHere = wb.subcategory !== null ? subRow?.in_stock_parts ?? 0 : activeCat?.in_stock_parts ?? 0;
  const shown = results?.rows ?? [];
  const resultSpecs = results?.compiled ?? [];
  const errors = built?.errors ?? [];

  return (
    <div className={`app${consoleOpen ? " console-open" : ""}`}>
      <header className="topbar">
        <button type="button" className="btn btn--quiet rail-open" onClick={() => setRailOpen(true)}>
          Categories
        </button>
        <a className="wordmark" href="#" onClick={(e) => (e.preventDefault(), setQuickInput(""), setQuickQ(""))}>
          lcsc-duckdb
        </a>
        <form
          className="quick"
          role="search"
          onSubmit={(e) => {
            e.preventDefault();
            setQuickQ(quickInput);
          }}
        >
          <label htmlFor="quick-input" className="sr-only">
            Search all in-stock parts
          </label>
          <input
            id="quick-input"
            type="search"
            value={quickInput}
            onChange={(e) => setQuickInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                setQuickInput("");
                setQuickQ("");
              }
            }}
            placeholder={`Search all ${formatInt(manifest.totals.in_stock)} in-stock parts: MPN prefix, C-code or keywords`}
            spellCheck={false}
            autoComplete="off"
          />
        </form>
        <p className="status" title={bootState.steps.map((s) => `${s.label}: ${s.detail} (${s.ms.toFixed(0)} ms)`).join("\n")}>
          {formatInt(manifest.totals.in_stock)} in stock in {bootState.tree.length} categories, ready in {bootState.totalMs.toFixed(0)} ms
        </p>
        <button type="button" className="btn btn--quiet" aria-expanded={consoleOpen} onClick={() => setConsoleOpen((o) => !o)}>
          SQL
        </button>
      </header>

      <CategoryRail
        tree={bootState.tree}
        selected={quickMode ? null : { category: wb.category, subcategory: wb.subcategory }}
        onSelect={selectCategory}
        open={railOpen}
        onClose={() => setRailOpen(false)}
      />
      {railOpen && <div className="scrim" onClick={() => setRailOpen(false)} aria-hidden="true" />}

      <main className="main" id="main">
        {quickMode ? (
          <section className="quick-results" aria-labelledby="quick-title">
            <div className="pane-head">
              <h1 id="quick-title">Results for “{quickQ.trim()}”</h1>
              <button
                type="button"
                className="btn"
                onClick={() => {
                  setQuickInput("");
                  setQuickQ("");
                }}
              >
                Back to {wb.subcategory ?? wb.category}
              </button>
            </div>
            {quick.error && (
              <p className="notice notice--error" role="alert">
                Search failed: {quick.error}
              </p>
            )}
            {quick.blocks.map((b) => (
              <div key={b.kind} className="quick-block">
                <h2>
                  {QUICK_LABEL[b.kind]} <span className="meter">{quickCount(b)}, {b.ms.toFixed(0)} ms</span>
                </h2>
                {b.rows.length ? (
                  <ResultsTable rows={b.rows} qty={wb.qty} specs={[]} scales={{}} showCategory onOpen={setDrawer} selected={drawer?.lcsc ?? null} caption={`${QUICK_LABEL[b.kind]} results`} />
                ) : (
                  <p className="muted">{b.total > 0
                      ? "Every keyword match is already in the list above."
                      : b.kind === "prefix"
                        ? "No part number starts with this text."
                        : b.kind === "lcsc"
                          ? "No in-stock part has this LCSC code. It may be out of stock or not stocked by LCSC."
                          : "No description, manufacturer or package contains all of these words."}</p>
                )}
              </div>
            ))}
            {quick.loading && <p className="muted">{quick.blocks.length ? "Scanning descriptions…" : "Searching the in-stock index…"}</p>}
            {!quick.loading && !quick.error && quick.blocks.every((b) => b.rows.length === 0) && (
              <p className="notice">Nothing matched. Try fewer words, a shorter part number prefix, or pick a category on the left and filter by parameters.</p>
            )}
          </section>
        ) : (
          <>
            <div className="pane-head">
              <h1>
                {wb.category}
                {wb.subcategory && <span className="crumb"> / {wb.subcategory}</span>}
              </h1>
              <p className="pane-count">
                <span className="num">{formatInt(inStockHere)}</span> in stock
              </p>
            </div>

            <div className="presets" role="group" aria-label="Presets">
              <span className="presets-label">Presets</span>
              {PRESETS.map((p) => (
                <button key={p.key} type="button" className="btn btn--line" onClick={() => applyPreset(p)} title={p.hint}>
                  {p.label}
                </button>
              ))}
            </div>

            <FilterTable
              compiled={compiled}
              stats={stats}
              scales={scales}
              loadingStats={statsLoading}
              onPatch={patchFilter}
              onRemove={removeFilter}
              onAdd={addFilter}
              onClear={() => patchWb({ filters: [] })}
            />

            <SourcingStrip wb={wb} onChange={patchWb} />

            <div className="results-head">
              <p className="meter" aria-live="polite">
                {searching ? "Running query…" : results ? `${formatInt(results.total)} ${results.total === 1 ? "part matches" : "parts match"}, ${results.ms.toFixed(0)} ms` : ""}
              </p>
              <div className="interop">
                <CopyButton label="Copy SQL" text={built?.sql ?? ""} title="DuckDB SQL that ran, with absolute Parquet URLs" />
                <CopyButton label="Copy CLI" text={() => buildCli(wb, PAGE)} title="Equivalent lcsc-db search command" />
                <CopyButton label="Copy filter JSON" text={() => buildFilterJson(wb, PAGE)} title="Arguments for the MCP search_parts tool" />
              </div>
            </div>

            {errors.length > 0 && (
              <ul className="notice notice--warn">
                {errors.map((e) => (
                  <li key={e}>{e} This condition is skipped until it is fixed.</li>
                ))}
              </ul>
            )}
            {searchErr && (
              <p className="notice notice--error" role="alert">
                Query failed: {searchErr}
              </p>
            )}

            {results && shown.length > 0 && (
              <ResultsTable
                rows={shown}
                qty={wb.qty}
                specs={resultSpecs}
                scales={scales}
                category={wb.category}
                onOpen={setDrawer}
                selected={drawer?.lcsc ?? null}
                caption={`${formatInt(results.total)} matching parts`}
              />
            )}
            {results && shown.length === 0 && !searching && (
              <div className="notice">
                <p>No in-stock part meets every condition.</p>
                <p>Loosen the condition with the narrowest window, switch Library to All, or clear the package and price limits.</p>
              </div>
            )}
            {results && shown.length < results.total && (
              <div className="more">
                <button type="button" className="btn" onClick={loadMore} disabled={searching}>
                  Show {Math.min(PAGE, results.total - shown.length)} more
                </button>
                <span className="meter">
                  {formatInt(shown.length)} of {formatInt(results.total)} shown
                </span>
              </div>
            )}
          </>
        )}
      </main>

      <SqlConsole
        open={consoleOpen}
        onToggle={() => setConsoleOpen((o) => !o)}
        sql={consoleSql}
        setSql={(s) => {
          consoleTouched.current = true;
          setConsoleSql(s);
        }}
        currentSearchSql={built?.sql ?? ""}
        activeSlug={activeCat?.slug ?? null}
      />

      {drawer && <PartDrawer part={drawer} manifest={manifest} qty={wb.qty} onClose={() => setDrawer(null)} />}
    </div>
  );
}
