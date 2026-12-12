import { useState } from 'react'
import { Github, Search, Database, Files, Network, Cpu, Check, X } from 'lucide-react'
import { Brand, Presets } from './Chrome'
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
        <button className="primary" onClick={() => navigate(example)}>
          Run this search
        </button>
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
        <h2>One catalog, every interface</h2>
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
        </div>
      </div>
    </section>
  )
}

function Limits() {
  return (
    <section className="sheet split" id="coverage">
      <div>
        <h2>Check both ends of the swing</h2>
        <p>
          A phase node swings from −1 V to 12 V. Picking one exact range in an LCSC dropdown can
          hide wider spans. Checking only the upper limit lets a 0V~120V part through. It misses the
          negative swing.
        </p>
        <p>
          <code>covers [lo..hi]</code> tests both limits of the same attribute in SI base units.
        </p>
      </div>
      <div className="comparison">
        <div className="compare-row">
          <strong>Input range</strong>
          <div>
            <b>−1 V</b>
            <b>12 V</b>
          </div>
          <strong>Result</strong>
        </div>
        <div className="compare-row">
          <code>0V~120V</code>
          <div>
            <i />
          </div>
          <span>
            <X />
            Misses −1 V
          </span>
        </div>
        <div className="compare-row">
          <code>-4V~80V</code>
          <div>
            <i />
          </div>
          <span>
            <Check />
            Covers
          </span>
        </div>
        <Snippet value="val_min <= -1 AND val_max >= 12" />
      </div>
    </section>
  )
}

function Pipeline() {
  return (
    <section className="sheet split">
      <div>
        <h2>Query static Parquet files</h2>
        <p>
          The query runs on your machine. The host only serves files. These sizes come from a full
          jlcparts export and vary by snapshot.
        </p>
      </div>
      <ol className="pipeline">
        <li>
          <Database />
          <div>
            <h3>Catalog source</h3>
            <p>
              lcsc-duckdb reads Jan Mrázek’s <a href={upstream}>yaqwsx/jlcparts</a> archive without
              scraping. The parser extracted 30,035,344 SI attributes from 5,906,372 parts.
            </p>
          </div>
        </li>
        <li>
          <Files />
          <div>
            <h3>Partitioned ZSTD Parquet</h3>
            <p>
              The exporter groups parts by stock and category. In-stock files total 82 MB. The full
              catalog takes 416 MB, with 69 MB in the largest file.
            </p>
          </div>
        </li>
        <li>
          <Network />
          <div>
            <h3>Cloudflare R2 and CDN</h3>
            <p>
              HTTP Range requests select byte intervals. The CDN returns{' '}
              <code>206 Partial Content</code>.
            </p>
          </div>
        </li>
        <li>
          <Cpu />
          <div>
            <h3>Local execution</h3>
            <p>
              DuckDB-Wasm reads the ranges in a browser worker. Native DuckDB can read the same
              files with <code>httpfs</code>.
            </p>
          </div>
        </li>
      </ol>
    </section>
  )
}

export function Landing() {
  const [range, set] = useState(initial)
  return (
    <div className="overview">
      <header>
        <div className="sheet">
          <Brand />
          <a href="#coverage">Range filters</a>
          <a href="#interfaces">Interfaces</a>
          <a href={repo} aria-label="GitHub">
            <Github />
            <span>GitHub</span>
          </a>
          <button onClick={() => navigate(rangePath(...range))}>Open workbench</button>
        </div>
      </header>
      <main>
        <div className="sheet split hero">
          <div>
            <h1>Find parts that cover your range.</h1>
            <p>Search LCSC and JLCPCB components by operating limits, package and price.</p>
            <form
              role="search"
              onSubmit={(e) => {
                e.preventDefault()
                const q = String(new FormData(e.currentTarget).get('q')).trim()
                if (q) navigate('/app?' + new URLSearchParams({ q }))
              }}
            >
              <Search />
              <input
                name="q"
                type="search"
                aria-label="Search all parts"
                required
                placeholder="MPN or LCSC code"
              />
              <button className="primary">Search</button>
            </form>
            <div className="try">
              Try{' '}
              {['INA240', 'C2060769'].map((q) => (
                <button key={q} onClick={() => navigate('/app?q=' + q)}>
                  {q}
                </button>
              ))}
            </div>
          </div>
          <Instrument range={range} set={set} />
        </div>
        <div className="switch-bank">
          <div className="sheet">
            <h2>Open a preset</h2>
            <Presets choose={(_, key) => navigate('/app?preset=' + key)} />
          </div>
        </div>
        <Limits />
        <Interfaces />
        <Pipeline />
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
