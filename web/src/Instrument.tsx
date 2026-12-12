import { useRef, type PointerEvent } from 'react'
import { Check, X, RotateCcw, GripVertical, MoveHorizontal } from 'lucide-react'
import { adjust, covers, end, initial, samples, start, type WindowV } from './coverage'
import { navigate, rangePath } from './routes'

const span = (v: number) => (v * 100) / (end - start) + '%'
const position = (v: number) => span(v - start)
const volts = (v: number) => String(v).replace('-', '−')
const ticks = Array.from({ length: 51 }, (_, i) => start + i * 2)

export function Instrument({ range, set }: { range: WindowV; set: (range: WindowV) => void }) {
  const [lo, hi] = range
  const hits = samples.filter((part) => covers(part, range)).length
  const plot = useRef<HTMLDivElement>(null)
  type Grip = 'low' | 'high' | 'both'
  const drag = useRef<{ grip: Grip; x: number; original: WindowV; id: number } | null>(null)

  function begin(e: PointerEvent, grip: Grip) {
    if (!e.isPrimary || e.button !== 0) return
    e.currentTarget.setPointerCapture(e.pointerId)
    drag.current = { grip, x: e.clientX, original: range, id: e.pointerId }
  }
  function move(e: PointerEvent) {
    const d = drag.current
    if (!d || d.id !== e.pointerId) return
    const delta = Math.round(((e.clientX - d.x) * (end - start)) / plot.current!.clientWidth)
    set(adjust(d.original, d.grip, delta))
  }
  function slider(grip: 'low' | 'high') {
    const low = grip === 'low'
    const value = low ? lo : hi
    const min = low ? start : lo + 1,
      max = low ? hi - 1 : end
    return (
      <div
        role="slider"
        tabIndex={0}
        aria-label={low ? 'Lower voltage' : 'Upper voltage'}
        aria-valuenow={value}
        aria-valuetext={value + ' V'}
        aria-valuemin={min}
        aria-valuemax={max}
        className={'cursor ' + grip}
        style={{ left: position(value) }}
        onPointerDown={(e) => begin(e, grip)}
        onKeyDown={(e) => {
          const steps: Record<string, number> = {
            ArrowLeft: -1,
            ArrowDown: -1,
            ArrowRight: 1,
            ArrowUp: 1,
            PageUp: 10,
            PageDown: -10,
            Home: min - value,
            End: max - value,
          }
          if (Object.hasOwn(steps, e.key)) {
            e.preventDefault()
            set(adjust(range, grip, steps[e.key]))
          }
        }}
      >
        <GripVertical />
      </div>
    )
  }
  return (
    <section className="instrument" aria-label="Common-mode voltage range instrument">
      <div className="bar meter-head">
        <h2>Current sense amplifiers</h2>
        <span>
          <span className="bandwidth">Bandwidth </span>≥400 kHz
        </span>
      </div>
      <div className="bar readout">
        <div>
          Common-mode voltage
          <small>Drag the brass cursors or window.</small>
        </div>
        <output>
          {volts(lo)} V <MoveHorizontal /> {volts(hi)} V
        </output>
        <button aria-label="Reset voltage" title="Reset voltage" onClick={() => set(initial)}>
          <RotateCcw />
        </button>
      </div>
      <div className="meter-body">
        <div className="part-names">
          {samples.map((part) => {
            const match = covers(part, range)
            return (
              <button
                key={part.code}
                data-match={match}
                onClick={() => navigate('/app?q=' + part.code)}
                title={'Look up ' + part.code}
                aria-label={
                  part.mpn +
                  ', ' +
                  part.min +
                  ' to ' +
                  part.max +
                  ' volts, ' +
                  (match ? 'covers range' : 'outside range')
                }
              >
                {match ? <Check /> : <X />}
                <span>
                  {part.mpn}
                  <small>
                    {volts(part.min)} to {part.max} V
                  </small>
                </span>
              </button>
            )
          })}
        </div>
        <div
          className="graticule"
          ref={plot}
          onPointerMove={move}
          onLostPointerCapture={() => {
            drag.current = null
          }}
        >
          <div className="graduations" aria-hidden="true">
            {ticks.map((v, i) => (
              <i key={v} style={{ left: position(v) }}>
                {i % 10 === 0 && <span>{volts(v)}</span>}
              </i>
            ))}
          </div>
          {samples.map((part) => (
            <div key={part.code} className="lane" aria-hidden="true">
              <div
                className="span-line"
                data-match={covers(part, range)}
                style={{ left: position(part.min), right: span(end - part.max) }}
              />
            </div>
          ))}
          <div
            className="target"
            style={{ left: position(lo), width: span(hi - lo) }}
            onPointerDown={(e) => begin(e, 'both')}
            title="Move voltage window"
          />
          {slider('low')}
          {slider('high')}
        </div>
      </div>
      <div className="bar meter-foot">
        <span aria-live="polite">
          {hits} of {samples.length} samples fit
        </span>
        <button onClick={() => navigate(rangePath(lo, hi))}>Find all matches</button>
      </div>
    </section>
  )
}
