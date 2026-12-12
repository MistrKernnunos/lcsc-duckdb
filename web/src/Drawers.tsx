import { useEffect, useState } from 'react'
import { ExternalLink, Play } from 'lucide-react'
import type { Catalog } from './database'
import { type Part, money, number } from './model'
import { interval } from './units'
import { parquet } from './query'
import { Dialog, CopyButton, message } from './widgets'
import { summarizeSqlQuery, telemetry } from './telemetry'
import { Package } from './Package'
type Props = { db: Catalog; close: () => void }
export function PartDrawer({ db, part, close }: Props & { part: Part }) {
  const [data, set] = useState<Awaited<ReturnType<Catalog['detail']>>>()
  const [error, warn] = useState('')
  useEffect(() => {
    db.detail(part)
      .then(set)
      .catch((e) => warn(message(e)))
  }, [db, part])
  const full = data?.full
  const tiers: { qFrom: number; qTo: number | null; price: number }[] = JSON.parse(
    full?.price_json || '[]',
  )
  return (
    <Dialog title={part.mfr_part || part.lcsc} close={close} kind="detail">
      <section>
        <div className="identity">
          <Package name={part.package} />
          <div>
            <h3>{part.manufacturer}</h3>
            <code>
              {part.lcsc} / {part.package} / {part.library_type}
            </code>
          </div>
        </div>
        <p>{part.description}</p>
        <div className="wrap">
          <CopyButton label="Copy MPN" value={part.mfr_part} />
          <CopyButton label="Copy LCSC" value={part.lcsc} />
          <a
            target="_blank"
            rel="noreferrer"
            href={`https://www.lcsc.com/product-detail/${part.lcsc}.html`}
          >
            LCSC <ExternalLink />
          </a>
          {full &&
            (/^https?:\/\//i.test(full.datasheet) ? (
              <a href={full.datasheet} target="_blank" rel="noreferrer">
                Datasheet <ExternalLink />
              </a>
            ) : (
              <span>No datasheet listed</span>
            ))}
        </div>
        {error ? (
          <p role="alert">{error}</p>
        ) : !full ? (
          <p role="status">Reading component and attributes…</p>
        ) : (
          <>
            <div className="bar sectionhead">
              <h3>Price breaks</h3>
              <span>
                {number(part.stock)} in stock / {number(full.joints)} joints
              </span>
            </div>
            {tiers.length ? (
              <table>
                <thead>
                  <tr>
                    <th>Quantity</th>
                    <th className="num">Unit price (USD)</th>
                  </tr>
                </thead>
                <tbody>
                  {tiers.map((t, i) => (
                    <tr key={i}>
                      <td>
                        <code>
                          {number(t.qFrom)}
                          {t.qTo ? '–' + number(t.qTo) : '+'}
                        </code>
                      </td>
                      <td className="num">{money(t.price)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : (
              <p>No prices listed.</p>
            )}
            <div className="bar sectionhead">
              <h3>Specifications</h3>
              <CopyButton label="Copy attributes" value={full.attrs_json} />
            </div>
            <table>
              <thead>
                <tr>
                  <th>Parameter</th>
                  <th>Listed value</th>
                  <th>Parsed SI</th>
                </tr>
              </thead>
              <tbody>
                {data.attrs.map((a, i) => (
                  <tr key={i}>
                    <td>{a.attr_name}</td>
                    <td>{a.raw_value}</td>
                    <td>
                      <code>{interval(a.val_min, a.val_max, a.unit_type)}</code>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            <details>
              <summary>Raw attributes</summary>
              <pre>{JSON.stringify(JSON.parse(full.attrs_json), null, 2)}</pre>
            </details>
          </>
        )}
      </section>
    </Dialog>
  )
}
export function Console({ db, sql, close, category }: { sql: string; category: string } & Props) {
  const files = db.manifest.categories.find((c) => c.category === category)?.in_stock
  const sources = files ? { components: files.components, attrs: files.attrs } : db.manifest.index
  const [draft, set] = useState(sql)
  const [result, display] = useState<Awaited<ReturnType<Catalog['run']>>>()
  const [busy, wait] = useState(false),
    [ms, time] = useState(0),
    [error, warn] = useState('')
  async function run() {
    if (busy) return
    const start = performance.now()
    wait(true)
    warn('')
    display(undefined)
    try {
      const out = await db.run(draft)
      display(out)
      telemetry.track(
        {
          event_type: 'sql_query',
          category: category || undefined,
          query_text: summarizeSqlQuery(draft),
          result_count: out.rows.length,
          duration_ms: Math.round(performance.now() - start),
        },
        { immediate: true },
      )
    } catch (e) {
      warn(message(e))
    } finally {
      time(Math.round(performance.now() - start))
      wait(false)
    }
  }
  return (
    <Dialog kind="console" title="SQL Workbench" close={close}>
      <section>
        <p>
          Run a read-only query on the catalog files, <code>category_stats</code> or{' '}
          <code>category_attr_stats</code>. Use Ctrl + Enter to run.
        </p>
        <div className="wrap">
          {Object.entries(sources).map(([name, path]) => (
            <CopyButton
              key={name}
              label={'Copy ' + name + ' source'}
              value={parquet(db.base, path)}
            />
          ))}
        </div>
        <textarea
          aria-label="SQL query"
          spellCheck={false}
          value={draft}
          onChange={(e) => set(e.target.value)}
          onKeyDown={(e) => {
            if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') run()
          }}
        />
        <div className="wrap">
          <button className="primary" disabled={busy} onClick={run}>
            <Play />
            {busy ? 'Running…' : 'Run query'}
          </button>
          <button onClick={() => set(sql)}>Restore search</button>
          <CopyButton label="Copy SQL" value={draft} />
          {result && (
            <span role="status">
              {result.more ? 'First 500' : result.rows.length} rows in {ms} ms
            </span>
          )}
        </div>
        {error && <pre role="alert">{error}</pre>}
        {result && (
          <div className="scroll">
            <table>
              <thead>
                <tr>
                  {result.columns.map((k, i) => (
                    <th key={i}>{k}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {result.rows.map((r, i) => (
                  <tr key={i}>
                    {result.columns.map((k, j) => (
                      <td key={j}>
                        {typeof r[k] === 'object' ? JSON.stringify(r[k]) : String(r[k])}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </Dialog>
  )
}
