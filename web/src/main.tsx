import { createRoot } from 'react-dom/client'
import { useEffect, useMemo, useState } from 'react'
import {
  ChevronRight,
  ChevronDown,
  ChevronUp,
  Search as Lens,
  PanelLeft,
  RotateCcw,
  SlidersHorizontal,
  Terminal,
  Database,
} from 'lucide-react'
import type { Catalog } from './database'
import { Brand } from './Chrome'
import { route } from './routes'
import { Landing } from './Landing'
import { blank, parsePackages, presets, type Search, number } from './model'
import { buildSearch } from './query'
import { Results } from './Results'
import { Filters } from './Filters'
import { Console } from './Drawers'
import { Dialog, message } from './widgets'
import {
  isDoNotTrackEnabled,
  isTelemetryOptedOut,
  setTelemetryOptOut,
  telemetry,
} from './telemetry'
import { initPostHog, setPostHogOptOut } from './posthog'

initPostHog()

import '@fontsource/ibm-plex-sans/latin-400.css'
import '@fontsource/ibm-plex-sans/latin-500.css'
import '@fontsource/ibm-plex-sans/latin-600.css'
import '@fontsource/ibm-plex-mono/latin-400.css'
import '@fontsource/ibm-plex-mono/latin-500.css'
import './style.css'
import './landing.css'
import './instrument.css'

function AnalyticsToggle() {
  const dnt = isDoNotTrackEnabled()
  const [optedOut, setOptedOut] = useState(() => isTelemetryOptedOut())
  return (
    <button
      type="button"
      className="parent"
      style={{ marginTop: 6, fontSize: 11 }}
      disabled={dnt}
      title={
        dnt
          ? 'Browser Do Not Track is enabled — anonymous search analytics are off.'
          : 'Toggle anonymous, cookieless search analytics'
      }
      onClick={() => {
        if (dnt) return
        const next = !optedOut
        setOptedOut(next)
        setTelemetryOptOut(next)
        setPostHogOptOut(next)
        if (next) telemetry.cancel()
      }}
    >
      Analytics: {dnt ? 'Off (DNT)' : optedOut ? 'Off' : 'On'}
    </button>
  )
}

function Tree({ db, s, pick }: { db: Catalog; s: Search; pick: (s: Search) => void }) {
  const { manifest: m, subs } = db
  const [filter, set] = useState(''),
    [expanded, expand] = useState(s.category)
  useEffect(() => {
    expand(s.category)
    set('')
  }, [s.category, s.sub])
  const q = filter.toLowerCase().trim()
  const groups = m.categories
    .map((c) => {
      const matches = c.category.toLowerCase().includes(q)
      return {
        ...c,
        matches,
        children: subs.filter(
          (a) => a.category === c.category && (matches || a.subcategory.toLowerCase().includes(q)),
        ),
      }
    })
    .filter((c) => c.matches || c.children.length)
    .sort((a, b) => a.category.localeCompare(b.category))
  return (
    <div className="tree">
      <div className="totals">
        <h2>
          <Database />
          LCSC catalog
        </h2>
        <p>{number(m.totals.components)} parts</p>
        <small>
          {number(m.totals.in_stock)} in stock / {number(m.totals.basic_in_stock)} Basic
        </small>
      </div>
      <div className="find">
        <Lens />
        <input
          aria-label="Find categories"
          type="search"
          placeholder="Find categories"
          value={filter}
          onChange={(e) => set(e.target.value)}
        />
      </div>
      <div className="treehead">
        <span>Category</span>
        <span>In stock</span>
        <span>Basic</span>
      </div>
      <nav aria-label="Categories">
        <button className="all" aria-current={!s.category} onClick={() => pick(blank)}>
          All in-stock parts
        </button>
        {groups.map((c) => {
          const open = expanded === c.category || !!q
          return (
            <div key={c.category}>
              <div className="branch" data-active={s.category === c.category}>
                <button
                  className="expander"
                  aria-label={'Expand ' + c.category}
                  aria-expanded={open}
                  onClick={() => {
                    expand(open ? '' : c.category)
                    if (q) set('')
                  }}
                >
                  {open ? <ChevronDown /> : <ChevronRight />}
                </button>
                <button
                  className="node"
                  disabled={!c.in_stock}
                  aria-current={s.category === c.category && !s.sub}
                  onClick={() => {
                    expand(c.category)
                    pick({ ...blank, category: c.category })
                  }}
                >
                  <span>{c.category}</span>
                  <code>{number(c.in_stock_parts)}</code>
                  <code>{number(c.basic_parts)}</code>
                </button>
              </div>
              {open &&
                c.children.map((a) => (
                  <button
                    key={a.subcategory}
                    disabled={!a.in_stock_parts}
                    className="node sub"
                    aria-current={s.category === a.category && s.sub === a.subcategory}
                    onClick={() => pick({ ...blank, category: a.category, sub: a.subcategory })}
                  >
                    <span>{a.subcategory}</span>
                    <code>{number(a.in_stock_parts)}</code>
                    <code>{number(a.basic_parts)}</code>
                  </button>
                ))}
            </div>
          )
        })}
        {!groups.length && <p>No categories found. Try fewer words.</p>}
      </nav>
      <footer>
        {(m.catalog_built_at || m.generated_at).slice(0, 10)} / Loaded in {db.ms} ms
        <AnalyticsToggle />
      </footer>
    </div>
  )
}
function Bench({ db, initial }: { db: Catalog; initial?: Search }) {
  const [s, set] = useState<Search>(
    () =>
      initial ??
      (db.subs.some((a) => a.subcategory === presets[1].search.sub && a.in_stock_parts)
        ? presets[1].search
        : blank),
  )
  const [page, go] = useState(0),
    [drawer, open] = useState(''),
    [term, type] = useState(s.query),
    [filtersOpen, setFiltersOpen] = useState(true)
  function select(next: Search) {
    document.querySelector('.results')?.scrollTo(0, 0)
    set(next)
    type(next.query)
    go(0)
    open('')
  }
  function change(patch: Partial<Search>) {
    document.querySelector('.results')?.scrollTo(0, 0)
    set({ ...s, ...patch })
    go(0)
  }
  const activeFilterCount =
    s.rules.length +
    (parsePackages(s.pkg).length > 0 ? 1 : 0) +
    (s.library !== 'all' ? 1 : 0) +
    (s.stock.trim() ? 1 : 0) +
    (s.price.trim() ? 1 : 0)
  const specs = useMemo(() => db.specs(s.category, s.sub), [db, s.category, s.sub])
  const compiled = useMemo(() => {
    try {
      return { plan: buildSearch(db.base, db.manifest, s, specs, page) }
    } catch (e) {
      return { error: message(e) }
    }
  }, [db, s, specs, page])
  const { plan } = compiled
  const tree = <Tree db={db} s={s} pick={select} />
  const close = () => open('')
  return (
    <div className="bench">
      <header>
        <Brand />
        <button className="mobile" onClick={() => open('tree')} aria-label="Open categories">
          <PanelLeft />
        </button>
        <form
          role="search"
          onSubmit={(e) => {
            e.preventDefault()
            select({ ...blank, query: term.trim() })
          }}
        >
          <Lens />
          <input
            type="search"
            aria-label="Search all parts"
            placeholder="MPN, LCSC code or keywords"
            value={term}
            onChange={(e) => type(e.target.value)}
          />
          <button>Search</button>
        </form>
        <button className="sql" onClick={() => open('sql')}>
          <Terminal />
          SQL<span> Workbench</span>
        </button>
      </header>
      <div className="bench-body">
        <aside>{tree}</aside>
        <main>
          <div className={`controls${filtersOpen ? '' : ' collapsed'}`}>
            <div className="bar heading">
              <div>
                {s.sub && (
                  <button
                    className="parent"
                    onClick={() => select({ ...blank, category: s.category })}
                  >
                    {s.category}
                    <ChevronRight />
                  </button>
                )}
                <h1>
                  {s.sub ||
                    s.category ||
                    (s.query ? 'Results for “' + s.query + '”' : 'All in-stock parts')}
                </h1>
              </div>
              <div className="inline heading-actions">
                <button
                  type="button"
                  aria-expanded={filtersOpen}
                  onClick={() => setFiltersOpen((v) => !v)}
                >
                  <SlidersHorizontal />
                  {filtersOpen
                    ? 'Hide filters'
                    : activeFilterCount
                      ? `Filters (${activeFilterCount})`
                      : 'Show filters'}
                  {filtersOpen ? <ChevronUp /> : <ChevronDown />}
                </button>
                <button onClick={() => select(blank)}>
                  <RotateCcw />
                  Reset
                </button>
              </div>
            </div>
            {filtersOpen && (
              <Filters key={s.category + s.sub} db={db} s={s} change={change} specs={specs} />
            )}
          </div>
          {plan ? (
            <Results
              db={db}
              plan={plan}
              search={s}
              sort={s.sort}
              onSort={(sort) => change({ sort })}
              page={page}
              qty={s.qty}
              clear={() => select({ ...blank, category: s.category, sub: s.sub })}
              go={(p) => {
                go(p)
                document.querySelector('.results')?.scrollTo(0, 0)
              }}
            />
          ) : (
            <p className="notice" role="alert">
              {compiled.error}
            </p>
          )}
        </main>
      </div>
      {drawer === 'tree' && (
        <Dialog title="Categories" kind="categories" close={close}>
          {tree}
        </Dialog>
      )}
      {drawer === 'sql' && (
        <Console
          db={db}
          category={s.category}
          sql={plan?.sql ?? 'SELECT * FROM category_stats LIMIT 20'}
          close={close}
        />
      )}
    </div>
  )
}
function App() {
  const [url, setUrl] = useState(() => new URL(location.href))
  useEffect(() => {
    const sync = () => setUrl(new URL(location.href))
    window.addEventListener('popstate', sync)
    return () => window.removeEventListener('popstate', sync)
  }, [])
  const workbench = route(url)
  const [db, set] = useState<Catalog>(),
    [error, warn] = useState('')
  useEffect(() => {
    import('./database')
      .then(({ boot }) => boot())
      .then(set)
      .catch((e) => warn(message(e)))
  }, [])
  if (!workbench) return <Landing db={db} />
  if (db) return <Bench key={url.href} db={db} initial={workbench.search} />
  return (
    <>
      <header>
        <Brand />
      </header>
      <div className="startup">
        {error ? (
          <>
            <h1>Catalog unavailable</h1>
            <p role="alert">{error}</p>
            <p>
              Export from the repository root, then reload. For a hosted catalog, check{' '}
              <code>VITE_DATA_BASE_URL</code> and HTTP range access.
            </p>
            <pre>lcsc-db export-web web/public/data</pre>
            <button className="primary" onClick={() => location.reload()}>
              Reload catalog
            </button>
          </>
        ) : (
          <>
            <h1 role="status">Loading the LCSC catalog…</h1>
            <div className="loading" />
          </>
        )}
      </div>
    </>
  )
}
createRoot(document.getElementById('root')!).render(<App />)
