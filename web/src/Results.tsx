import { useState, useEffect } from 'react'
import { ChevronLeft, ChevronRight, Clock3 } from 'lucide-react'
import { money, number, type Part } from './model'
import { type Plan, pageSize } from './query'
import type { Catalog } from './database'
import { CopyButton, message } from './widgets'
import { Package } from './Package'
import { formatSiValue, interval } from './units'
import { PartDrawer } from './Drawers'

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
      return (
        <>
          <div className="trace" aria-hidden="true">
            <i style={span(a, b)} />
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
  page,
  go,
  qty,
  clear,
}: {
  db: Catalog
  plan: Plan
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
        if (active) show({ plan, rows, ms: Math.round(performance.now() - start) })
      } catch (e) {
        if (active) warn(message(e))
      }
    }, 230)
    return () => {
      active = false
      clearTimeout(timer)
    }
  }, [db, plan, retry])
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
          <CopyButton label="Copy SQL" value={plan.sql} />
          <CopyButton label="Copy CLI" value={plan.cli} />
          <CopyButton label="Copy filter JSON" value={plan.json} />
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
                  <tr key={p.lcsc} onClick={() => inspect(p)}>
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
