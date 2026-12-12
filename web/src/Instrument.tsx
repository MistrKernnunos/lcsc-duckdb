import { useRef, useState, type PointerEvent } from 'react'
import { ArrowUpRight, Check, X, RotateCcw, Minus, Plus, Activity } from 'lucide-react'
import { adjust, covers, end, initial, samples, start, type WindowV } from './coverage'
import { navigate, rangePath } from './routes'
import { Chip, PackageTop } from './Artwork'

const volts = (v: number) => String(v).replace('-', '−')
type Controls = { range: WindowV; set: (range: WindowV) => void }

function Dial({ range, set, grip }: Controls & { grip: 'low' | 'high' }) {
  const low = grip === 'low'
  const min = low ? start : range[0] + 1,
    max = low ? range[1] - 1 : end
  const value = range[low ? 0 : 1]
  const label = low ? 'Lower voltage' : 'Upper voltage'
  const drag = useRef<{ x: number; y: number; original: WindowV; id: number } | null>(null)
  const step = (delta: number) => set(adjust(range, grip, delta))
  function begin(e: PointerEvent) {
    if (!e.isPrimary || e.button !== 0) return
    e.currentTarget.setPointerCapture(e.pointerId)
    drag.current = { x: e.clientX, y: e.clientY, original: range, id: e.pointerId }
  }
  return (
    <div className="dial">
      <div className="scale-ring">
        <div
          role="slider"
          tabIndex={0}
          aria-label={label}
          aria-valuenow={value}
          aria-valuetext={value + ' V'}
          aria-valuemin={min}
          aria-valuemax={max}
          title="Drag up or right to increase. Use arrow keys for 1 V steps."
          className="knob"
          onPointerDown={begin}
          onPointerMove={(e) => {
            const d = drag.current
            if (d && d.id === e.pointerId) {
              const delta = Math.round((e.clientX - d.x + d.y - e.clientY) / 3)
              set(adjust(d.original, grip, delta))
            }
          }}
          onLostPointerCapture={() => (drag.current = null)}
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
              step(steps[e.key])
            }
          }}
        >
          <i
            style={{ transform: `rotate(${-140 + (280 * (value - start)) / (end - start)}deg)` }}
          />
        </div>
      </div>
      <div className="dial-step">
        <button disabled={value === min} aria-label={'Decrease ' + label} onClick={() => step(-1)}>
          <Minus />
        </button>
        <b>{low ? 'LO' : 'HI'}</b>
        <button disabled={value === max} aria-label={'Increase ' + label} onClick={() => step(1)}>
          <Plus />
        </button>
      </div>
    </div>
  )
}

export function Instrument({ range, set }: Controls) {
  const [index, select] = useState(0)
  const part = samples[index]
  const [lo, hi] = range
  const hits = samples.filter((p) => covers(p, range)).length
  const pass = covers(part, range)
  const diagnosis = pass
    ? 'Range covered'
    : lo < part.min && hi > part.max
      ? 'Misses both ends'
      : lo < part.min
        ? 'Blind below ' + volts(part.min) + ' V'
        : 'Tops out at ' + part.max + ' V'
  return (
    <section className="rig" aria-label="Common-mode voltage tester">
      <div className="instrument">
        <div className="faceplate">
          <i className="screw" />
          <h2>
            <Activity /> Spec-O-Matic
          </h2>
          <span>PS–05</span>
          <i className="vent" />
          <i className="screw" />
        </div>
        <div className="crt" data-pass={pass}>
          <div className="screen" aria-live="polite">
            <Chip key={String(pass)} pass={pass} />
            <div className="verdict">
              <strong>{pass ? 'PASS!' : 'FAIL!'}</strong>
              <span>{diagnosis}</span>
            </div>
            <div className="spec">
              <button
                onClick={() => navigate('/search?q=' + part.code)}
                title={'Look up ' + part.code}
              >
                {part.mpn} <ArrowUpRight />
              </button>
              <span>
                {volts(part.min)} to {part.max} V
              </span>
              <span>{part.pkg}</span>
            </div>
          </div>
          <div className="readout">
            <span>
              V<sub>CM</sub>
            </span>
            <b>{volts(lo)} V</b>
            <i />
            <b>{volts(hi)} V</b>
            <span>
              {hits} of {samples.length} fit
            </span>
          </div>
        </div>
        <div className="legend">
          <b>Pick a chip ↓</b>
          <span>Current sense amps · ≥400 kHz</span>
        </div>
        <div className="tape" role="group" aria-label="Five sample amplifiers">
          {samples.map((p, i) => {
            const fits = covers(p, range)
            return (
              <button
                key={p.code}
                aria-pressed={i === index}
                data-fit={fits}
                title={p.mpn + ' · ' + p.min + ' to ' + p.max + ' V'}
                aria-label={
                  p.mpn +
                  ', ' +
                  p.min +
                  ' to ' +
                  p.max +
                  ' volts, ' +
                  (fits ? 'covers range' : 'outside range')
                }
                onClick={() => select(i)}
              >
                <PackageTop pkg={p.pkg} />
                {fits ? <Check /> : <X />}
              </button>
            )
          })}
        </div>
        <div className="dial-bank">
          <Dial range={range} set={set} grip="low" />
          <Dial range={range} set={set} grip="high" />
          <div className="launch">
            <button className="reset" aria-label="Reset voltage" onClick={() => set(initial)}>
              <RotateCcw /> Reset
            </button>
            <button className="key" onClick={() => navigate(rangePath(lo, hi))}>
              Find matches <ArrowUpRight />
            </button>
          </div>
        </div>
      </div>
      <div className="pencil">
        <svg viewBox="0 0 60 41" fill="none" stroke="currentColor" aria-hidden="true">
          <path d="M56 34Q8 38 6 5M1 17L6 4l10 10" strokeLinecap="round" strokeWidth="3" />
        </svg>
        Drag the dials to test a range!
      </div>
    </section>
  )
}
