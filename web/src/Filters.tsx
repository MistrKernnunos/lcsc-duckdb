import { useState } from 'react'
import { ChevronDown, Plus, X } from 'lucide-react'
import {
  defaultOpForSpec,
  isRangeSpec,
  libraries,
  operators,
  sorts,
  type Rule,
  type Spec,
  type Search,
} from './model'
import { Dialog, Options, message } from './widgets'
import { interval } from './units'
import { compileRule } from './query'

function Editor({
  specs,
  initial,
  save,
  close,
}: {
  specs: Spec[]
  initial?: Rule
  save: (r: Rule) => void
  close: () => void
}) {
  const [text, search] = useState('')
  const [slug, choose] = useState(initial?.attr ?? specs[0].attr_slug)
  const [op, operator] = useState<Rule['op']>(
    initial?.op ?? defaultOpForSpec(specs[0]),
  )
  const [values, set] = useState<string[]>(initial?.values ?? [])
  const [extra, custom] = useState('')
  const [error, warn] = useState('')
  const list = specs.filter((a) =>
    (a.attr_name + ' ' + a.attr_slug).toLowerCase().includes(text.toLowerCase()),
  )
  const spec = specs.find((a) => a.attr_slug === slug) ?? specs[0]
  const samples: string[] = JSON.parse(spec.sample_values_json)
  function reset(o: Rule['op']) {
    operator(o)
    set([])
    warn('')
    custom('')
  }
  function toggle(v: string) {
    set(values.includes(v) ? values.filter((x) => x !== v) : [...values, v])
  }
  const input = (i: number, label: string) => (
    <label>
      {label}
      <input
        required
        value={values[i] ?? ''}
        placeholder="Value + unit"
        onChange={(e) => {
          const next = [...values]
          next[i] = e.target.value
          set(next)
        }}
      />
    </label>
  )
  return (
    <Dialog kind="editor" title={initial ? 'Edit parameter' : 'Add parameter'} close={close}>
      <form
        onSubmit={(e) => {
          e.preventDefault()
          const rule = {
            attr: spec.attr_slug,
            op,
            values:
              op === 'in'
                ? [...new Set([...values, ...(extra.trim() ? [extra.trim()] : [])])]
                : values,
          }
          try {
            compileRule(rule, spec)
            save(rule)
          } catch (e) {
            warn(message(e))
          }
        }}
      >
        <label>
          Find an attribute
          <input
            type="search"
            autoFocus
            placeholder="Voltage, pitch, tolerance…"
            value={text}
            onChange={(e) => {
              const v = e.target.value
              search(v)
              const first = specs.find((a) =>
                (a.attr_name + ' ' + a.attr_slug).toLowerCase().includes(v.toLowerCase()),
              )
              if (first && first.attr_slug !== slug) {
                choose(first.attr_slug)
                reset(defaultOpForSpec(first))
              }
            }}
          />
        </label>
        <select
          aria-label="Attribute"
          size={5}
          value={slug}
          onChange={(e) => {
            const nextSpec = specs.find((a) => a.attr_slug === e.target.value)
            choose(e.target.value)
            reset(defaultOpForSpec(nextSpec))
          }}
        >
          {list.map((a) => (
            <option key={a.attr_slug} value={a.attr_slug}>
              {a.attr_name} ({a.part_count.toLocaleString()})
            </option>
          ))}
        </select>
        {!list.length ? (
          <p>No attributes match. Try a shorter name.</p>
        ) : (
          <>
            <div>
              <h3>{spec.attr_name}</h3>
              {spec.numeric_count > 0 && (
                <p>
                  Observed <code>{interval(spec.min_val, spec.max_val, spec.unit_type)}</code>
                </p>
              )}
            </div>
            <div className="values">
              <label>
                Condition
                <select value={op} onChange={(e) => reset(e.target.value as Rule['op'])}>
                  <Options items={operators} />
                </select>
              </label>
              {op === 'in' ? (
                <label>
                  Another value
                  <input
                    value={extra}
                    onChange={(e) => custom(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && extra.trim()) {
                        e.preventDefault()
                        toggle(extra.trim())
                        custom('')
                      }
                    }}
                  />
                </label>
              ) : op === 'covers' || op === 'within' ? (
                <>
                  {input(0, 'Minimum')}
                  {input(1, 'Maximum')}
                </>
              ) : (
                input(0, 'Value')
              )}
            </div>
            {op === 'covers' && spec.numeric_count > 0 && !isRangeSpec(spec) && (
              <p className="examples" role="note">
                Samples for <strong>{spec.attr_name}</strong> are single values, not ranges —{' '}
                <em>Covers range</em> requires parts rated across a full <code>min~max</code> span.{' '}
                <button
                  type="button"
                  className="chip"
                  onClick={() => operator('within')}
                >
                  Use Between
                </button>{' '}
                <button
                  type="button"
                  className="chip"
                  onClick={() => {
                    operator('min')
                    set(values[1] ? [values[1]] : values[0] ? [values[0]] : [])
                  }}
                >
                  Use At least ≥
                </button>
              </p>
            )}
            {op === 'in' ? (
              <div className="wrap">
                {[...new Set([...samples, ...values])].map((v) => (
                  <button
                    type="button"
                    className="chip"
                    aria-pressed={values.includes(v)}
                    key={v}
                    onClick={() => toggle(v)}
                  >
                    {v}
                  </button>
                ))}
              </div>
            ) : (
              <p className="examples">
                Samples <code>{samples.slice(0, 6).join(', ')}</code>
              </p>
            )}
            {error && <p role="alert">{error}</p>}
            <button className="primary" type="submit">
              Apply filter
            </button>
          </>
        )}
      </form>
    </Dialog>
  )
}
export function Filters({
  s,
  specs,
  change,
}: {
  s: Search
  specs: Spec[]
  change: (patch: Partial<Search>) => void
}) {
  const [edit, setEdit] = useState<number | null>(null)
  const field = (k: keyof Search) => ({
    value: String(s[k]),
    onChange: (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) =>
      change({ [k]: k === 'qty' ? Number(e.target.value) : e.target.value }),
  })
  return (
    <>
      {s.category && (
        <div className="wrap rules">
          {s.rules.map((r, i) => {
            const name = specs.find((a) => a.attr_slug === r.attr)?.attr_name || r.attr
            return (
              <div key={i} className="rule">
                <button onClick={() => setEdit(i)}>
                  {name}
                  <code>
                    {{ within: 'between', covers: 'covers', min: '≥', max: '≤', eq: '=', in: 'in' }[r.op]}{' '}
                    {r.values.join(r.op === 'covers' || r.op === 'within' ? ' … ' : ', ')}
                  </code>
                  <ChevronDown />
                </button>
                <button
                  aria-label={'Remove ' + name}
                  onClick={() => change({ rules: s.rules.filter((_, j) => i !== j) })}
                >
                  <X />
                </button>
              </div>
            )
          })}
          {specs.length ? (
            <button className="add" onClick={() => setEdit(s.rules.length)}>
              <Plus />
              Parameter
            </button>
          ) : (
            <span>No recorded parameters</span>
          )}
          {edit !== null && (
            <Editor
              specs={specs}
              initial={s.rules[edit]}
              close={() => setEdit(null)}
              save={(rule) => {
                const rules = [...s.rules]
                rules[edit] = rule
                change({ rules })
                setEdit(null)
              }}
            />
          )}
        </div>
      )}
      <div className="source">
        <label>
          Library
          <select {...field('library')}>
            <Options items={libraries} />
          </select>
        </label>
        <label>
          Package
          <input {...field('pkg')} placeholder="Any" />
        </label>
        <label>
          Min. stock
          <input type="number" min="0" placeholder="1" {...field('stock')} />
        </label>
        <label>
          Price break
          <select {...field('qty')}>
            {[1, 10, 100, 1000].map((n) => (
              <option key={n} value={n}>
                @{n}
              </option>
            ))}
          </select>
        </label>
        <label>
          Max. USD
          <input type="number" step="any" min="0" placeholder="Any" {...field('price')} />
        </label>
        <label>
          Sort by
          <select {...field('sort')}>
            <Options items={sorts} />
          </select>
        </label>
      </div>
    </>
  )
}
