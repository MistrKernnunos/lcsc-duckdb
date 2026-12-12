import { useState } from 'react'
import { Github, Search, ArrowUpRight, ArrowRight, Dices, Crosshair } from 'lucide-react'
import { Mark, Sketch } from './Artwork'
import type { Catalog } from './database'
import { presets, number } from './model'
import { parquet } from './query'
import '@fontsource-variable/space-grotesk'
import '@fontsource/anton/latin-400.css'
import '@fontsource/caveat/latin-700.css'
import '@fontsource/silkscreen/latin-400.css'
import { Instrument } from './Instrument'
import { CopyButton } from './widgets'
import { initial } from './coverage'
import { navigate, rangePath } from './routes'

const repo = 'https://github.com/MistrKernnunos/lcsc-duckdb'
const upstream = 'https://github.com/yaqwsx/jlcparts'
const example = rangePath(...initial)
const sql = `SELECT c.lcsc, c.mfr_part, c.price_1, v.val_min, v.val_max
FROM components c
JOIN component_attrs v USING (lcsc)
JOIN component_attrs b USING (lcsc)
WHERE c.stock >= 1 AND c.subcategory ILIKE '%Current Sense%'
  AND v.attr_slug = 'vcm_common_mode_voltage'
  AND v.val_min <= -1 AND v.val_max >= 12
  AND b.attr_slug = 'bandwidth' AND b.val_max >= 400000
QUALIFY row_number() OVER (
  PARTITION BY c.lcsc ORDER BY v.val_max - v.val_min DESC, v.val_min
) = 1
ORDER BY c.price_1 NULLS LAST, c.stock DESC, c.lcsc`
const cli =
  'lcsc-db search -s "Current Sense" -f "vcm_common_mode_voltage:covers:-1V..12V" -f "bandwidth>=400kHz" --sort price_asc'
const prompt =
  'Find in-stock current sense amplifiers with a common-mode range covering −1 V to 12 V and at least 400 kHz of bandwidth. Sort by unit price, lowest first.'
const calls = [
  { name: 'describe_attributes', arguments: { subcategory: 'Current Sense' } },
  {
    name: 'search_parts',
    arguments: {
      subcategory: 'Current Sense',
      filters: [
        { attr: 'vcm_common_mode_voltage', covers: ['-1V', '12V'] },
        { attr: 'bandwidth', min: '400kHz' },
      ],
      sort_by: 'price_asc',
    },
  },
  { name: 'query_sql', arguments: { sql } },
]

function Snippet({ value }: { value: string }) {
  return (
    <div className="snippet">
      <pre>{value}</pre>
      <CopyButton value={value} label="Copy" />
    </div>
  )
}

function Interfaces() {
  const [active, switchTo] = useState('Browser')
  const panels: Record<string, React.ReactNode> = {
    Browser: (
      <>
        <p>
          DuckDB-Wasm runs in your browser with no install. It reads Parquet files with HTTP Range
          requests.
        </p>
        <Snippet value={location.origin + example} />
      </>
    ),
    CLI: (
      <>
        <p>
          Run <code>lcsc-db</code> against a synced local catalog.
        </p>
        <Snippet value={cli} />
      </>
    ),
    'MCP server': (
      <>
        <p>
          Connect your agent to <code>lcsc-db-mcp</code>. Discover the attributes with{' '}
          <code>describe_attributes</code>, filter with <code>search_parts</code> and check the
          results with <code>query_sql</code>.
        </p>
        {calls.map((call) => (
          <Snippet key={call.name} value={JSON.stringify(call, null, 2)} />
        ))}
      </>
    ),
    'Agent skill': (
      <>
        <p>Install the skill, then give your agent access to the CLI or MCP server.</p>
        <Snippet value="npx skills add MistrKernnunos/lcsc-duckdb" />
        <Snippet value={prompt} />
      </>
    ),
    'DuckDB SQL': (
      <>
        <p>
          Run this against the local DuckDB catalog. Keep one qualifying voltage range per part.
        </p>
        <Snippet value={sql} />
      </>
    ),
  }
  return (
    <section className="sheet split" id="interfaces">
      <div>
        <div className="kicker">Interface guide</div>
        <h2>
          One search.
          <br />
          Five ways in.
        </h2>
        <p>{prompt}</p>
      </div>
      <div className="examples">
        <div role="group" aria-label="Search interface">
          {Object.keys(panels).map((name) => (
            <button key={name} onClick={() => switchTo(name)} aria-pressed={name === active}>
              {name}
            </button>
          ))}
        </div>
        <div className="example" key={active}>
          {panels[active]}
          <button className="run" onClick={() => navigate(example)}>
            Run this search <ArrowUpRight />
          </button>
        </div>
      </div>
    </section>
  )
}

function RandomPart({ db }: { db?: Catalog }) {
  const [busy, wait] = useState(false)
  const [error, warn] = useState(false)
  const [part, pick] = useState<{ lcsc: string; mfr_part: string }>()
  async function draw() {
    if (!db) return
    wait(true)
    warn(false)
    try {
      const [row] = await db.query<{ lcsc: string; mfr_part: string }>(
        'SELECT lcsc, mfr_part FROM ' +
          parquet(db.base, db.manifest.index.lookup_in_stock) +
          ' USING SAMPLE 1 ROWS',
      )
      if (!row) throw Error()
      pick(row)
    } catch {
      warn(true)
    } finally {
      wait(false)
    }
  }
  return (
    <>
      <button className="roulette" disabled={busy || !db} onClick={draw}>
        <Dices />
        {busy ? 'Rolling…' : 'Random part'}
      </button>
      <span aria-live="polite">
        {error
          ? 'Draw failed. Try again.'
          : part && (
              <button className="rolled" onClick={() => navigate('/search?q=' + part.lcsc)}>
                {part.lcsc} · {part.mfr_part} <ArrowUpRight />
              </button>
            )}
      </span>
    </>
  )
}

function Tickets() {
  return (
    <section className="sheet tickets" id="presets">
      <h2 className="kicker">
        <Crosshair /> Quick presets
      </h2>
      <div role="group" aria-label="Engineering presets">
        {presets.map((p, i) => (
          <button key={p.key} onClick={() => navigate('/search?preset=' + p.key)}>
            <Sketch kind={p.key} />
            <span>
              <b>{['3.3 V LDOs', 'Current-sense amps', '10 kΩ resistors'][i]}</b>
              <small>
                {['≥500 mA · VIN max ≥9 V', '−1 to 12 V · ≥400 kHz', '0402 · JLCPCB Basic'][i]}
              </small>
            </span>
            <ArrowUpRight />
          </button>
        ))}
      </div>
    </section>
  )
}

function Notes({ db }: { db?: Catalog }) {
  const manifest = db?.manifest
  return (
    <section className="sheet split notes" id="coverage">
      <div>
        <div className="kicker">Under the hood</div>
        <h2>Mind the minus sign.</h2>
        <p>
          A 0 to 120 V amp sounds generous. Then the signal dips to −1 V. DuckDB checks both ends of
          a single common-mode range in SI units, so a −4 to 80 V part makes the cut for −1 to 12 V.
        </p>
        <code>val_min &lt;= -1 AND val_max &gt;= 12</code>
      </div>
      <div className="logbook">
        <h3>Catalog notes</h3>
        <p>
          <b>Full jlcparts export</b> · 5.9M parts, about 661k in stock and 30M parsed SI
          attributes. The tester uses five fixed CDFER samples from 12 Dec 2026.
        </p>
        {manifest && (
          <p>
            <b>Loaded snapshot</b> · {manifest.source === 'cdfer' ? 'CDFER' : manifest.source} /{' '}
            {(manifest.catalog_built_at || manifest.generated_at).slice(0, 10)}
            <br />
            {number(manifest.totals.components)} parts · {number(manifest.totals.in_stock)} in stock
          </p>
        )}
        <p>
          Zero scraping. DuckDB-Wasm runs in a browser worker and reads slices of static Parquet
          files over HTTP.
        </p>
      </div>
    </section>
  )
}

export function Landing({ db }: { db?: Catalog }) {
  const [range, set] = useState(initial)
  return (
    <div className="overview">
      <header>
        <div className="sheet">
          <a className="logo" href="/">
            <Mark />
            Partscope
          </a>
          <a href="#presets">Presets</a>
          <a href="#interfaces">Interfaces</a>
          <a href={repo} aria-label="GitHub">
            <Github />
            GitHub
          </a>
          <button onClick={() => navigate(rangePath(...range))}>
            Open workbench <ArrowUpRight />
          </button>
        </div>
      </header>
      <main>
        <div className="sheet hero">
          <div className="intro">
            <div className="kicker">
              <i /> LCSC / JLCPCB part finder
            </div>
            <h1>
              Tiny parts.
              <br />
              <span>
                Big specs.
                <svg viewBox="0 0 74 72" aria-hidden="true">
                  <path d="M5 32L16 1l8 3-14 30zm15 10L63 9l5 8-44 30zm8 13l43-4v8l-42 2z" />
                </svg>
              </span>
            </h1>
            <p>Search parts by operating range, package and price with DuckDB in your browser.</p>
            <form
              role="search"
              onSubmit={(e) => {
                e.preventDefault()
                const q = String(new FormData(e.currentTarget).get('q')).trim()
                if (q) navigate('/search?' + new URLSearchParams({ q }))
              }}
            >
              <Search />
              <input
                name="q"
                type="search"
                aria-label="Search all parts"
                required
                placeholder="MPN, LCSC code or keyword"
              />
              <button>
                Search <ArrowRight />
              </button>
            </form>
            <div className="try">
              Try{' '}
              {['INA240', 'C2060769'].map((q) => (
                <button key={q} onClick={() => navigate('/search?q=' + q)}>
                  {q}
                </button>
              ))}
              <RandomPart db={db} />
            </div>
          </div>
          <Instrument range={range} set={set} />
        </div>
        <Tickets />
        <Interfaces />
        <Notes db={db} />
      </main>
      <footer>
        <div className="sheet">
          <a href={repo}>
            <Github />
            lcsc-duckdb
          </a>
          <span>
            Catalog by Jan Mrázek, <a href={upstream}>yaqwsx/jlcparts</a> (MIT)
          </span>
          <span>Partscope has no affiliation with LCSC or JLCPCB.</span>
        </div>
      </footer>
    </div>
  )
}
