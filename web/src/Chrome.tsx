import mark from '../trace.svg'
import { presets, type Search } from './model'
import { navigate } from './routes'

export function Brand() {
  return (
    <a
      className="brand"
      href="/"
      onClick={(e) => {
        if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return
        e.preventDefault()
        navigate('/')
      }}
    >
      <img src={mark} width="36" alt="" />
      Partscope
    </a>
  )
}

export function Presets({
  selected,
  enabled,
  choose,
}: {
  selected?: Search
  enabled?: (search: Search) => boolean
  choose: (search: Search, key: string) => void
}) {
  return (
    <div className="presets" role="group" aria-label="Engineering presets">
      {presets.map((p) => (
        <button
          key={p.key}
          disabled={enabled && !enabled(p.search)}
          aria-pressed={selected && selected === p.search}
          onClick={() => choose(p.search, p.key)}
        >
          <svg viewBox="0 0 32 32" aria-hidden="true">
            <path d={p.path} />
          </svg>
          <span>
            {p.label}
            <small>{p.summary}</small>
          </span>
        </button>
      ))}
    </div>
  )
}
