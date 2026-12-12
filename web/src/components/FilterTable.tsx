import { useState } from "react";
import type { AttrStat, CompiledFilter, Op, ParamFilter } from "../lib/query";
import { OP_LABEL, exampleFor } from "../lib/query";
import type { Scale } from "../lib/scale";
import { baseSymbol, formatSiRange, formatSiShared, formatSiValue, isNumericUnitType, splitRange, toInputString } from "../lib/units";
import { SpecBarInteractive } from "./SpecBar";

const NUMERIC_OPS: Op[] = ["covers", "min", "max", "eq", "in"];
const TEXT_OPS: Op[] = ["in", "eq"];

function Readout({ c }: { c: CompiledFilter }) {
  const f = c.filter;
  if (c.error) return <p className="readout readout--error">{c.error}</p>;
  if (!c.ok) return null;
  const t = c.target;
  if (!t) {
    if (f.op === "in") return <p className="readout">{f.values.length === 1 ? "1 value selected" : `${f.values.length} values selected`}</p>;
    return <p className="readout">Matches the text exactly</p>;
  }
  let txt = "";
  if (t.op === "covers") txt = `Rated range must span all of ${formatSiRange(t.lo, t.hi, f.unitType)}`;
  else if (t.op === "min") txt = `Highest rated value is ${formatSiValue(t.v, f.unitType)} or more`;
  else if (t.op === "max") txt = `Lowest rated value is ${formatSiValue(t.v, f.unitType)} or less`;
  else if (t.op === "eq") txt = `Value or rated range includes ${formatSiValue(t.v, f.unitType)}`;
  return <p className="readout">{txt}</p>;
}

function ValueChips({ f, stat, onChange }: { f: ParamFilter; stat: AttrStat | null; onChange: (values: string[]) => void }) {
  const [custom, setCustom] = useState("");
  const samples = Array.from(new Set([...(stat?.samples ?? []), ...f.values]));
  const toggle = (v: string) => onChange(f.values.includes(v) ? f.values.filter((x) => x !== v) : [...f.values, v]);
  return (
    <div className="chips" role="group" aria-label={`${f.attrName} values`}>
      {samples.map((v) => (
        <button key={v} type="button" className="chip" aria-pressed={f.values.includes(v)} onClick={() => toggle(v)} title={v}>
          {v}
        </button>
      ))}
      <form
        className="chip-add"
        onSubmit={(e) => {
          e.preventDefault();
          const v = custom.trim();
          if (v && !f.values.includes(v)) onChange([...f.values, v]);
          setCustom("");
        }}
      >
        <label className="sr-only" htmlFor={`${f.id}-custom`}>
          Add another {f.attrName} value
        </label>
        <input id={`${f.id}-custom`} value={custom} onChange={(e) => setCustom(e.target.value)} placeholder="Other value, Enter to add" />
      </form>
    </div>
  );
}

function FilterRow({
  c,
  stat,
  scale,
  onPatch,
  onRemove,
}: {
  c: CompiledFilter;
  stat: AttrStat | null;
  scale: Scale;
  onPatch: (patch: Partial<ParamFilter>) => void;
  onRemove: () => void;
}) {
  const f = c.filter;
  const numeric = isNumericUnitType(f.unitType) && (stat ? stat.numeric_count > 0 : true);
  const ops = numeric ? NUMERIC_OPS : TEXT_OPS;
  const obs = formatSiShared([stat?.p05_val, stat?.p50_val, stat?.p95_val], f.unitType, { sig: 3, basis: stat?.p50_val });
  const sym = baseSymbol(f.unitType);
  const placeholder = numeric ? exampleFor(f.unitType).split(" or ")[0] : "";

  const onLowChange = (text: string) => {
    if (f.op === "covers") {
      const r = splitRange(text);
      if (r && /\d/.test(r[0]) && /\d/.test(r[1])) {
        onPatch({ a: r[0], b: r[1] });
        return;
      }
    }
    onPatch({ a: text });
  };

  return (
    <tr className={`frow${c.error ? " has-error" : ""}`}>
      <th scope="row" className="frow-name">
        <span className="frow-label">{f.attrName}</span>
        <code className="frow-slug">{f.attr}</code>
      </th>
      <td className="num frow-obs" title="5th percentile of listed parts">
        {numeric ? obs.nums[0] : ""}
      </td>
      <td className="num frow-obs" title="Median of listed parts">
        {numeric ? obs.nums[1] : ""}
      </td>
      <td className="num frow-obs" title="95th percentile of listed parts">
        {numeric ? obs.nums[2] : ""}
      </td>
      <td className="frow-unit">{numeric ? obs.unit || sym : ""}</td>
      <td className="frow-constraint">
        <div className="constraint">
          <label className="sr-only" htmlFor={`${f.id}-op`}>
            {f.attrName} condition
          </label>
          <select id={`${f.id}-op`} value={f.op} onChange={(e) => onPatch({ op: e.target.value as Op })}>
            {ops.map((o) => (
              <option key={o} value={o}>
                {OP_LABEL[o]}
              </option>
            ))}
          </select>
          {f.op === "covers" && (
            <span className="range-inputs">
              <label className="sr-only" htmlFor={`${f.id}-a`}>
                {f.attrName} low end
              </label>
              <input id={`${f.id}-a`} className="si-input" value={f.a} onChange={(e) => onLowChange(e.target.value)} placeholder={numeric ? `low, e.g. -1${sym}` : ""} spellCheck={false} autoComplete="off" />
              <span className="range-sep" aria-hidden="true">
                to
              </span>
              <label className="sr-only" htmlFor={`${f.id}-b`}>
                {f.attrName} high end
              </label>
              <input id={`${f.id}-b`} className="si-input" value={f.b} onChange={(e) => onPatch({ b: e.target.value })} placeholder={`high, e.g. 12${sym}`} spellCheck={false} autoComplete="off" />
            </span>
          )}
          {(f.op === "min" || f.op === "max" || f.op === "eq") && (
            <>
              <label className="sr-only" htmlFor={`${f.id}-a`}>
                {f.attrName} value
              </label>
              <input id={`${f.id}-a`} className="si-input" value={f.a} onChange={(e) => onLowChange(e.target.value)} placeholder={placeholder} spellCheck={false} autoComplete="off" />
            </>
          )}
          <button type="button" className="btn btn--quiet frow-remove" onClick={onRemove} aria-label={`Remove ${f.attrName} filter`}>
            Remove
          </button>
        </div>
        {f.op === "in" && <ValueChips f={f} stat={stat} onChange={(values) => onPatch({ values })} />}
        <Readout c={c} />
      </td>
      <td className="frow-bar">
        {numeric && f.op !== "in" ? (
          <SpecBarInteractive
            scale={scale}
            stat={stat}
            target={c.target}
            op={f.op}
            unitType={f.unitType}
            label={f.attrName}
            onChange={(handle, value) => {
              const s = toInputString(value, f.unitType);
              if (handle === "hi") onPatch({ b: s });
              else onPatch({ a: s });
            }}
          />
        ) : (
          <p className="frow-bar-note">{stat ? `${stat.samples.length} common values listed` : ""}</p>
        )}
      </td>
    </tr>
  );
}

export function FilterTable({
  compiled,
  stats,
  scales,
  loadingStats,
  onPatch,
  onRemove,
  onAdd,
  onClear,
}: {
  compiled: CompiledFilter[];
  stats: AttrStat[];
  scales: Record<string, Scale>;
  loadingStats: boolean;
  onPatch: (id: string, patch: Partial<ParamFilter>) => void;
  onRemove: (id: string) => void;
  onAdd: (stat: AttrStat) => void;
  onClear: () => void;
}) {
  const used = new Set(compiled.map((c) => c.filter.attr));
  const unused = stats.filter((s) => !used.has(s.attr_slug));
  const quick = unused.slice(0, 6);
  const statBySlug = new Map(stats.map((s) => [s.attr_slug, s]));

  return (
    <section className="ec" aria-labelledby="ec-title">
      <div className="ec-head">
        <h2 id="ec-title">Electrical characteristics</h2>
        <p className="ec-note">Observed columns show the 5th percentile, median and 95th percentile of parts that list the parameter.</p>
        {compiled.length > 0 && (
          <button type="button" className="btn btn--quiet" onClick={onClear}>
            Clear filters
          </button>
        )}
      </div>
      <div className="ec-scroll">
        <table className="ec-table">
          <colgroup>
            <col className="c-name" />
            <col className="c-obs" />
            <col className="c-obs" />
            <col className="c-obs" />
            <col className="c-unit" />
            <col className="c-constraint" />
            <col className="c-bar" />
          </colgroup>
          <thead>
            <tr>
              <th scope="col">Parameter</th>
              <th scope="col" className="num">
                p5
              </th>
              <th scope="col" className="num">
                Median
              </th>
              <th scope="col" className="num">
                p95
              </th>
              <th scope="col">Unit</th>
              <th scope="col">Condition</th>
              <th scope="col">Scale</th>
            </tr>
          </thead>
          <tbody>
            {compiled.map((c) => (
              <FilterRow
                key={c.filter.id}
                c={c}
                stat={statBySlug.get(c.filter.attr) ?? null}
                scale={scales[c.filter.id]}
                onPatch={(p) => onPatch(c.filter.id, p)}
                onRemove={() => onRemove(c.filter.id)}
              />
            ))}
            {compiled.length === 0 && (
              <tr>
                <td colSpan={7} className="ec-empty">
                  {loadingStats ? "Reading parameter statistics…" : stats.length ? "No conditions yet. Add a parameter below, or start from a preset." : "This selection lists no parsed parameters. Use package, stock and price below."}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
      {unused.length > 0 && (
        <div className="ec-add">
          <span className="ec-add-label" id="ec-add-label">
            Add parameter
          </span>
          <div className="ec-add-quick" role="group" aria-labelledby="ec-add-label">
            {quick.map((s) => (
              <button key={s.attr_slug} type="button" className="btn btn--line" onClick={() => onAdd(s)} title={`${s.attr_slug}, ${s.unit_type}, listed by ${s.part_count.toLocaleString("en-US")} parts`}>
                {s.attr_name}
              </button>
            ))}
          </div>
          {unused.length > quick.length && (
            <select
              aria-label="More parameters"
              value=""
              onChange={(e) => {
                const s = statBySlug.get(e.target.value);
                if (s) onAdd(s);
              }}
            >
              <option value="">More parameters ({unused.length - quick.length})</option>
              {unused.slice(quick.length).map((s) => (
                <option key={s.attr_slug} value={s.attr_slug}>
                  {s.attr_name} ({s.unit_type}, {s.part_count.toLocaleString("en-US")})
                </option>
              ))}
            </select>
          )}
        </div>
      )}
    </section>
  );
}
