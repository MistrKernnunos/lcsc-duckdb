import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent as RPointerEvent, type RefObject } from "react";
import type { AttrStat, Target } from "../lib/query";
import type { Scale } from "../lib/scale";
import { formatSiShared, formatSiValue } from "../lib/units";

/**
 * The signature element. An instrument scale with three layers:
 *   - the category's observed spread (p05..p95 band, min..max whisker, p50 tick)
 *   - the user's target window, Pad gold with a 45° hatch (the exposed pad)
 *   - a part's guaranteed [val_min..val_max] span in Soldermask
 * "Covers −1 V..12 V" reads at a glance: the green span must enclose the gold pad.
 */

const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));

function Hatch({ id }: { id: string }) {
  return (
    <defs>
      <pattern id={id} patternUnits="userSpaceOnUse" width={4} height={4} patternTransform="rotate(45)">
        <rect width={4} height={4} fill="var(--pad-tint)" />
        <line x1={0} y1={0} x2={0} y2={4} stroke="var(--pad)" strokeWidth={1.3} />
      </pattern>
    </defs>
  );
}

function TargetShape({ target, scale, w, y, h, hatch }: { target?: Target; scale: Scale; w: number; y: number; h: number; hatch: string }) {
  if (!target) return null;
  const X = (v: number) => clamp(scale.toUnit(v), -0.01, 1.01) * w;
  if (target.op === "covers" && target.lo !== undefined && target.hi !== undefined) {
    const x0 = X(target.lo);
    const x1 = X(target.hi);
    return (
      <g>
        <rect x={x0} y={y} width={Math.max(1, x1 - x0)} height={h} fill={`url(#${hatch})`} />
        <line x1={x0} x2={x0} y1={y} y2={y + h} stroke="var(--pad)" strokeWidth={1.5} />
        <line x1={x1} x2={x1} y1={y} y2={y + h} stroke="var(--pad)" strokeWidth={1.5} />
      </g>
    );
  }
  if ((target.op === "min" || target.op === "max") && target.v !== undefined) {
    const xv = X(target.v);
    const x0 = target.op === "min" ? xv : 0;
    const x1 = target.op === "min" ? w : xv;
    const arrowX = target.op === "min" ? w - 1 : 1;
    const dir = target.op === "min" ? -1 : 1;
    return (
      <g>
        <rect x={x0} y={y} width={Math.max(1, x1 - x0)} height={h} fill={`url(#${hatch})`} opacity={0.9} />
        <line x1={xv} x2={xv} y1={y} y2={y + h} stroke="var(--pad)" strokeWidth={1.5} />
        <path d={`M${arrowX} ${y + h / 2} l${dir * 4} -3 v6 z`} fill="var(--pad)" />
      </g>
    );
  }
  if (target.op === "eq" && target.v !== undefined) {
    const xv = X(target.v);
    return (
      <g>
        <line x1={xv} x2={xv} y1={y} y2={y + h} stroke="var(--pad)" strokeWidth={2} />
        <path d={`M${xv - 3.5} ${y} h7 l-3.5 3.5 z`} fill="var(--pad)" />
        <path d={`M${xv - 3.5} ${y + h} h7 l-3.5 -3.5 z`} fill="var(--pad)" />
      </g>
    );
  }
  return null;
}

function PartSpan({ lo, hi, scale, w, cy, thick }: { lo: number; hi: number; scale: Scale; w: number; cy: number; thick: number }) {
  const u0 = scale.toUnit(lo);
  const u1 = scale.toUnit(hi);
  const x0 = clamp(u0, 0, 1) * w;
  const x1 = clamp(u1, 0, 1) * w;
  const point = Math.abs(x1 - x0) < 2.5;
  return (
    <g>
      {point ? (
        <path d={`M${x0} ${cy - thick} l${thick} ${thick} l-${thick} ${thick} l-${thick} -${thick} z`} fill="var(--mask)" />
      ) : (
        <rect x={x0} y={cy - thick / 2} width={x1 - x0} height={thick} fill="var(--mask)" rx={0.5} />
      )}
      {u0 < 0 && <path d={`M1 ${cy} l4 -3.5 v7 z`} fill="var(--mask)" />}
      {u1 > 1 && <path d={`M${w - 1} ${cy} l-4 -3.5 v7 z`} fill="var(--mask)" />}
    </g>
  );
}

/** Compact bar for result rows. */
export function SpecBarCompact({ scale, target, lo, hi, unitType, width = 148, label }: { scale: Scale; target?: Target; lo: number | null; hi: number | null; unitType: string; width?: number; label: string }) {
  const hatch = useId().replace(/:/g, "");
  const h = 18;
  const has = lo !== null && hi !== null && Number.isFinite(lo) && Number.isFinite(hi);
  const desc = has ? `${label}: part spans ${formatSiValue(lo!, unitType)} to ${formatSiValue(hi!, unitType)}` : `${label}: no value`;
  return (
    <svg className="specbar specbar--compact" width={width} height={h} viewBox={`0 0 ${width} ${h}`} role="img" aria-label={desc}>
      <Hatch id={hatch} />
      <line x1={0} x2={width} y1={15.5} y2={15.5} stroke="var(--rule)" strokeWidth={1} />
      {scale.ticks().map((t, i) => {
        const x = scale.toUnit(t.v) * width;
        return x >= 0 && x <= width ? <line key={i} x1={x} x2={x} y1={t.major ? 12.5 : 14} y2={15.5} stroke="var(--rule-strong)" strokeWidth={1} /> : null;
      })}
      <TargetShape target={target} scale={scale} w={width} y={2} h={11} hatch={hatch} />
      {has && <PartSpan lo={lo!} hi={hi!} scale={scale} w={width} cy={7.5} thick={4} />}
    </svg>
  );
}

function useWidth<T extends HTMLElement>(): [RefObject<T | null>, number] {
  const ref = useRef<T | null>(null);
  const [w, setW] = useState(0);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    setW(el.clientWidth);
    const ro = new ResizeObserver(() => setW(el.clientWidth));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [ref, w];
}

type Handle = "lo" | "hi" | "v";

/**
 * Full-width interactive bar for a filter row. Drag the gold edges, click the track to move the
 * nearest edge, or focus a handle and use arrow keys (Shift for coarse steps).
 */
export function SpecBarInteractive({
  scale,
  stat,
  target,
  op,
  unitType,
  label,
  onChange,
}: {
  scale: Scale;
  stat: AttrStat | null;
  target?: Target;
  op: Target["op"];
  unitType: string;
  label: string;
  onChange: (handle: Handle, value: number, done: boolean) => void;
}) {
  const [wrapRef, w] = useWidth<HTMLDivElement>();
  const hatch = useId().replace(/:/g, "");
  const frozen = useRef<Scale | null>(null);
  const [drag, setDrag] = useState<Handle | null>(null);
  const s = frozen.current ?? scale;
  const H = 46;
  const trackY = 5;
  const trackH = 22;
  const axisY = 31;

  useEffect(() => {
    if (!drag) frozen.current = null;
  }, [drag]);

  const valueAt = (clientX: number, sc: Scale) => {
    const rect = wrapRef.current!.getBoundingClientRect();
    const u = clamp((clientX - rect.left) / rect.width, 0, 1);
    return sc.snap(sc.fromUnit(u));
  };

  const handles: { key: Handle; v: number }[] = [];
  if (target?.op === "covers" && target.lo !== undefined && target.hi !== undefined) {
    handles.push({ key: "lo", v: target.lo }, { key: "hi", v: target.hi });
  } else if (target?.v !== undefined) {
    handles.push({ key: "v", v: target.v });
  }

  const startDrag = (e: RPointerEvent, key: Handle) => {
    e.preventDefault();
    e.stopPropagation();
    frozen.current = scale;
    setDrag(key);
    (e.currentTarget as Element).setPointerCapture(e.pointerId);
  };

  const onMove = (e: RPointerEvent) => {
    if (!drag || !frozen.current) return;
    onChange(drag, valueAt(e.clientX, frozen.current), false);
  };

  const endDrag = (e: RPointerEvent) => {
    if (!drag) return;
    if (frozen.current) onChange(drag, valueAt(e.clientX, frozen.current), true);
    setDrag(null);
  };

  const onTrackDown = (e: RPointerEvent) => {
    if (e.button !== 0) return;
    const v = valueAt(e.clientX, scale);
    if (op === "covers") {
      if (handles.length === 2) {
        const near = Math.abs(scale.toUnit(v) - scale.toUnit(handles[0].v)) <= Math.abs(scale.toUnit(v) - scale.toUnit(handles[1].v)) ? "lo" : "hi";
        onChange(near, v, true);
      } else {
        onChange("lo", v, false);
        onChange("hi", scale.snap(scale.nudge(v, 0.12)), true);
      }
    } else if (op !== "in") {
      onChange("v", v, true);
    }
  };

  const onKey = (e: KeyboardEvent, key: Handle, v: number) => {
    const big = e.shiftKey ? 0.1 : 0.01;
    let next: number | null = null;
    if (e.key === "ArrowRight" || e.key === "ArrowUp") next = scale.nudge(v, big);
    else if (e.key === "ArrowLeft" || e.key === "ArrowDown") next = scale.nudge(v, -big);
    else if (e.key === "Home") next = scale.snap(scale.d0);
    else if (e.key === "End") next = scale.snap(scale.d1);
    if (next !== null) {
      e.preventDefault();
      onChange(key, next, true);
    }
  };

  const ticks = w > 0 ? s.ticks() : [];
  const tickLabels = formatSiShared(
    ticks.filter((t) => t.major).map((t) => t.v),
    unitType,
  );
  let majorIdx = 0;
  const minLabelGap = 34;
  let lastLabelX = -Infinity;

  return (
    <div className="specbar-wrap" ref={wrapRef}>
      {w > 0 && (
        <svg
          className={`specbar specbar--full${drag ? " is-dragging" : ""}`}
          width={w}
          height={H}
          viewBox={`0 0 ${w} ${H}`}
          onPointerMove={onMove}
          onPointerUp={endDrag}
          onPointerCancel={endDrag}
        >
          <title>{`${label} scale (${s.kind === "log" ? "logarithmic" : "linear"})`}</title>
          <Hatch id={hatch} />
          <rect x={0} y={trackY} width={w} height={trackH} fill="var(--track)" onPointerDown={onTrackDown} className="specbar-track" />
          {stat && stat.p05_val !== null && stat.p95_val !== null && (
            <g pointerEvents="none">
              {stat.min_val !== null && stat.max_val !== null && (
                <line
                  x1={clamp(s.toUnit(stat.min_val), 0, 1) * w}
                  x2={clamp(s.toUnit(stat.max_val), 0, 1) * w}
                  y1={trackY + trackH / 2}
                  y2={trackY + trackH / 2}
                  stroke="var(--dist-line)"
                  strokeWidth={1}
                />
              )}
              <rect
                x={clamp(s.toUnit(stat.p05_val), 0, 1) * w}
                y={trackY + trackH / 2 - 3}
                width={Math.max(2, (clamp(s.toUnit(stat.p95_val), 0, 1) - clamp(s.toUnit(stat.p05_val), 0, 1)) * w)}
                height={6}
                fill="var(--dist-band)"
              />
              {stat.p50_val !== null && (
                <line x1={s.toUnit(stat.p50_val) * w} x2={s.toUnit(stat.p50_val) * w} y1={trackY + trackH / 2 - 6} y2={trackY + trackH / 2 + 6} stroke="var(--ink-muted)" strokeWidth={1.25} />
              )}
            </g>
          )}
          <g pointerEvents="none">
            <TargetShape target={target} scale={s} w={w} y={trackY} h={trackH} hatch={hatch} />
          </g>
          <line x1={0} x2={w} y1={axisY + 0.5} y2={axisY + 0.5} stroke="var(--rule-strong)" />
          {ticks.map((t, i) => {
            const x = s.toUnit(t.v) * w;
            if (x < 0 || x > w) return null;
            let lbl: string | null = null;
            if (t.major) {
              const txt = tickLabels.nums[majorIdx++];
              if (x - lastLabelX >= minLabelGap && x > 8 && x < w - 8) {
                lbl = txt;
                lastLabelX = x;
              }
            }
            return (
              <g key={i} pointerEvents="none">
                <line x1={x} x2={x} y1={axisY} y2={axisY + (t.major ? 5 : 3)} stroke="var(--rule-strong)" />
                {lbl !== null && (
                  <text x={x} y={axisY + 14} textAnchor="middle" className="specbar-tick">
                    {lbl}
                  </text>
                )}
              </g>
            );
          })}
          <text x={w - 1} y={axisY + 14} textAnchor="end" className="specbar-tick specbar-unit">
            {tickLabels.unit}
          </text>
          {handles.map((h) => {
            const x = clamp(s.toUnit(h.v), 0, 1) * w;
            return (
              <g
                key={h.key}
                className="specbar-handle"
                transform={`translate(${x},0)`}
                role="slider"
                tabIndex={0}
                aria-label={`${label} ${h.key === "lo" ? "low end" : h.key === "hi" ? "high end" : "value"}`}
                aria-valuemin={s.d0}
                aria-valuemax={s.d1}
                aria-valuenow={h.v}
                aria-valuetext={formatSiValue(h.v, unitType)}
                onPointerDown={(e) => startDrag(e, h.key)}
                onKeyDown={(e) => onKey(e, h.key, h.v)}
              >
                <rect x={-7} y={trackY - 3} width={14} height={trackH + 6} fill="transparent" />
                <rect className="specbar-handle-grip" x={-3} y={trackY - 2} width={6} height={trackH + 4} rx={1.5} />
                <line x1={-0.75} x2={-0.75} y1={trackY + 6} y2={trackY + trackH - 6} stroke="var(--sheet)" strokeWidth={0.8} />
                <line x1={0.85} x2={0.85} y1={trackY + 6} y2={trackY + trackH - 6} stroke="var(--sheet)" strokeWidth={0.8} />
              </g>
            );
          })}
        </svg>
      )}
    </div>
  );
}
