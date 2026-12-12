import { useState, useEffect } from 'react'
import { ChevronLeft, ChevronRight, Clock3 } from 'lucide-react'
import { money, number, type Part, type Search } from './model'
import { type Plan, pageSize } from './query'
import type { Catalog } from './database'
import { CopyButton, message } from './widgets'
import { Package } from './Package'
import { formatSiValue, interval } from './units'
import { PartDrawer } from './Drawers'
import { summarizeFilters, telemetry } from './telemetry'

function axis(range: Plan['ranges'][number], rows: Part[]) {
  const { id, lo, hi, unit } = range
  const min = Math.min(lo, ...rows.map((p) => p[`lo${id}`])),
    max = Math.max(hi, ...rows.map((p) => p[`hi${id}`]))
  const pos = (n: number) => (max === min ? 50 : (100 * (n - min)) / (max - min))
  function span(a: number, b: number) {
    return { left: pos(a) + '%', width: pos(b) - pos(a) + '%' }
  }
  return {
    id,
    head: (
      <>
        <div title={range.name}>{range.name}</div>
        <div className="scale">
          <span>{formatSiValue(min, unit)}</span>
          <strong>{interval(lo, hi, unit)}</strong>
          <span>{formatSiValue(max, unit)}</span>
        </div>
      </>
    ),
    cell: (p: Part) => {
      const a = p[`lo${id}`],
        b = p[`hi${id}`]
      const scalar = a === b
      return (
        <>
          <div className="trace" aria-hidden="true">
            <i className={scalar ? 'pip' : undefined} style={span(a, b)} />
            <b style={span(lo, hi)} />
          </div>
          <code>{interval(a, b, unit)}</code>
        </>
      )
    },
  }
}
type Hit = Part & { matches: number }
export function Results({
  db,
  plan,
  search,
  page,
  go,
  qty,
  clear,
}: {
  db: Catalog
  plan: Plan
  search: Search
  page: number
  go: (p: number) => void
  qty: number
  clear: () => void
}) {
  const [result, show] = useState<{ plan: Plan; rows: Hit[]; ms: number }>()
  const [error, warn] = useState(''),
    [part, inspect] = useState<Part>()
  const [retry, again] = useState(0)
  useEffect(() => {
    let active = true
    warn('')
    const timer = setTimeout(async () => {
      const start = performance.now()
      try {
        const rows = await db.query<Hit>(plan.sql)
        if (!active) return
        const ms = Math.round(performance.now() - start)
        show({ plan, rows, ms })
        if (page === 0) {
          const totalMatches = rows[0]?.matches ?? 0
          if (search.query.trim()) {
            telemetry.track({
              event_type: 'quick_search',
              query_text: search.query.trim(),
              category: search.category || undefined,
              result_count: totalMatches,
              duration_ms: ms,
            })
          } else if (search.category || search.rules.length > 0) {
            telemetry.track({
              event_type: 'parametric_search',
              category: search.category || undefined,
              filters: summarizeFilters(
                search.rules.map((r) => ({
                  attr: r.attr,
                  op: r.op,
                  a: r.values[0] ?? '',
                  b: r.values[1] ?? '',
                  values: r.values,
                })),
                {
                  subcategory: search.sub || null,
                  library: search.library,
                  pkg: search.pkg,
                  maxPrice: search.price,
                },
              ),
              result_count: totalMatches,
              duration_ms: ms,
            })
          }
        }
      } catch (e) {
        if (active) warn(message(e))
      }
    }, 230)
    return () => {
      active = false
      clearTimeout(timer)
    }
  }, [db, plan, retry, page, search])
  const current = result?.plan === plan
  const rows = current ? result.rows : []
  const total = rows[0]?.matches ?? 0
  const axes = plan.ranges.map((r) => axis(r, rows))
  return (
    <>
      <div className="bar toolbar">
        <div role="status" className="inline">
          {error ? (
            'Search failed'
          ) : !current ? (
            'Querying catalog…'
          ) : (
            <>
              <strong>
                {number(total)} {total === 1 ? 'match' : 'matches'}
              </strong>
              <span>
                <Clock3 />
                {result.ms} ms
              </span>
            </>
          )}
        </div>
        <div className="wrap">
          <CopyButton
            label="Copy SQL"
            value={plan.sql}
            onCopy={() =>
              telemetry.track(
                { event_type: 'copy_export', query_text: 'sql', category: search.category || undefined },
                { immediate: true },
              )
            }
          />
          <CopyButton
            label="Copy CLI"
            value={plan.cli}
            onCopy={() =>
              telemetry.track(
                { event_type: 'copy_export', query_text: 'cli', category: search.category || undefined },
                { immediate: true },
              )
            }
          />
          <CopyButton
            label="Copy filter JSON"
            value={plan.json}
            onCopy={() =>
              telemetry.track(
                { event_type: 'copy_export', query_text: 'filter_json', category: search.category || undefined },
                { immediate: true },
              )
            }
          />
        </div>
      </div>
      {error ? (
        <div className="notice" role="alert">
          <p>{error}</p>
          <button onClick={() => again(retry + 1)}>Retry search</button>
        </div>
      ) : !current ? (
        <div className="loading" aria-hidden="true" />
      ) : !rows.length ? (
        <div className="notice">
          <h3>No matching parts</h3>
          <p>Remove a parameter, lower minimum stock or clear the search.</p>
          <button onClick={clear}>Clear filters</button>
        </div>
      ) : (
        <>
          <div className="scroll results" role="region" tabIndex={0} aria-label="Matching parts">
            <table>
              <thead>
                <tr>
                  <th>Part / Manufacturer</th>
                  <th>Package</th>
                  {axes.length ? (
                    axes.map((a) => (
                      <th className="scope" key={a.id}>
                        {a.head}
                      </th>
                    ))
                  ) : (
                    <th>Description</th>
                  )}
                  <th>Library</th>
                  <th className="num">Stock</th>
                  <th className="num">USD @{qty}</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((p) => (
                  <tr
                    key={p.lcsc}
                    onClick={() => {
                      inspect(p)
                      telemetry.track(
                        {
                          event_type: 'part_view',
                          lcsc_code: p.lcsc,
                          category: p.category || search.category || undefined,
                        },
                        { immediate: true },
                      )
                    }}
                  >
                    <td>
                      <button className="mpn" title={p.mfr_part}>
                        {p.mfr_part || p.lcsc}
                      </button>
                      <small title={p.manufacturer}>{p.manufacturer}</small>
                    </td>
                    <td>
                      <div className="inline footprint">
                        <Package name={p.package} />
                        <div>
                          <code title={p.package}>{p.package || '—'}</code>
                          <small>{p.lcsc}</small>
                        </div>
                      </div>
                    </td>
                    {axes.length ? (
                      axes.map((a) => (
                        <td className="plot" key={a.id}>
                          {a.cell(p)}
                        </td>
                      ))
                    ) : (
                      <td className="desc" title={p.description}>
                        {p.description || p.subcategory}
                      </td>
                    )}
                    <td className={p.library_type === 'Basic' ? 'basic' : ''}>{p.library_type}</td>
                    <td className="num">{number(p.stock)}</td>
                    <td className="num">{money(p.unit_price)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="pager inline">
            <button aria-label="Previous page" disabled={page === 0} onClick={() => go(page - 1)}>
              <ChevronLeft />
            </button>
            {number(page * pageSize + 1)}–{number(page * pageSize + rows.length)} of {number(total)}
            <button
              aria-label="Next page"
              disabled={(page + 1) * pageSize >= total}
              onClick={() => go(page + 1)}
            >
              <ChevronRight />
            </button>
          </div>
        </>
      )}
      {part && <PartDrawer db={db} part={part} close={() => inspect(undefined)} />}
    </>
  )
}
