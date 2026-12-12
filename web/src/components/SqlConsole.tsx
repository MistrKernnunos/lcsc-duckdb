import { useState } from "react";
import { runQuery, validateReadonlySql, type QueryResult } from "../lib/duckdb";
import { CopyButton } from "./CopyButton";

const MAX_SHOWN = 500;

function cell(v: unknown): string {
  if (v === null || v === undefined) return "NULL";
  if (typeof v === "object") return JSON.stringify(v);
  return String(v);
}

export function SqlConsole({
  open,
  onToggle,
  sql,
  setSql,
  currentSearchSql,
  activeSlug,
}: {
  open: boolean;
  onToggle: () => void;
  sql: string;
  setSql: (s: string) => void;
  currentSearchSql: string;
  activeSlug: string | null;
}) {
  const [res, setRes] = useState<QueryResult | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [running, setRunning] = useState(false);

  const run = async () => {
    setErr(null);
    let cleaned: string;
    try {
      cleaned = validateReadonlySql(sql);
    } catch (e) {
      setRes(null);
      setErr((e as Error).message);
      return;
    }
    setRunning(true);
    try {
      setRes(await runQuery(cleaned));
    } catch (e) {
      setRes(null);
      setErr((e as Error).message);
    } finally {
      setRunning(false);
    }
  };

  return (
    <section className={`console${open ? " is-open" : ""}`} aria-label="SQL workbench">
      <div className="console-bar">
        <button type="button" className="console-toggle" aria-expanded={open} aria-controls="console-body" onClick={onToggle}>
          <svg width="9" height="9" viewBox="0 0 8 8" aria-hidden="true">
            <path d={open ? "M0 2 L8 2 L4 7 Z" : "M0 6 L8 6 L4 1 Z"} fill="currentColor" />
          </svg>
          SQL workbench
        </button>
        <span className="console-hint">
          Read-only DuckDB in this tab. Views: <code>components</code>, <code>attrs</code>
          {activeSlug ? ` (${activeSlug})` : ""}, <code>lookup</code>, <code>category_stats</code>, <code>category_attr_stats</code>, <code>meta</code>.
        </span>
        {res && !running && (
          <span className="meter console-meter">
            {res.rows.length.toLocaleString("en-US")} rows in {res.ms.toFixed(0)} ms
          </span>
        )}
      </div>
      {open && (
        <div className="console-body" id="console-body">
          <div className="console-editor">
            <label className="sr-only" htmlFor="sql-input">
              SQL query
            </label>
            <textarea
              id="sql-input"
              spellCheck={false}
              value={sql}
              onChange={(e) => setSql(e.target.value)}
              onKeyDown={(e) => {
                if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
                  e.preventDefault();
                  void run();
                }
              }}
            />
            <div className="console-actions">
              <button type="button" className="btn btn--primary" onClick={run} disabled={running}>
                {running ? "Running…" : "Run"}
              </button>
              <span className="kbd-hint">Ctrl+Enter</span>
              <button type="button" className="btn" onClick={() => setSql(currentSearchSql)} disabled={!currentSearchSql}>
                Load current search
              </button>
              <CopyButton label="Copy" text={sql} />
            </div>
          </div>
          <div className="console-out" aria-live="polite">
            {err && (
              <p className="notice notice--error" role="alert">
                {err}
              </p>
            )}
            {res && (
              <>
                {res.rows.length > MAX_SHOWN && (
                  <p className="muted">
                    Showing the first {MAX_SHOWN} of {res.rows.length.toLocaleString("en-US")} rows. Add a LIMIT to fetch less.
                  </p>
                )}
                {res.rows.length === 0 ? (
                  <p className="muted">The query ran and returned no rows.</p>
                ) : (
                  <div className="grid-scroll">
                    <table className="grid">
                      <thead>
                        <tr>
                          {res.columns.map((c) => (
                            <th key={c} scope="col">
                              {c}
                            </th>
                          ))}
                        </tr>
                      </thead>
                      <tbody>
                        {res.rows.slice(0, MAX_SHOWN).map((r, i) => (
                          <tr key={i}>
                            {res.columns.map((c) => {
                              const v = r[c];
                              return (
                                <td key={c} className={typeof v === "number" ? "num" : v === null ? "null" : undefined} title={cell(v)}>
                                  {cell(v)}
                                </td>
                              );
                            })}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </>
            )}
            {!res && !err && <p className="muted">Results appear here. The current parametric search is preloaded; edit it or write your own.</p>}
          </div>
        </div>
      )}
    </section>
  );
}
