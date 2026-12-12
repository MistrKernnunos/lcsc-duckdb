import type { Library, Qty, SortBy, Workbench } from "../lib/query";

function Segmented<T extends string | number>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: T;
  options: { value: T; label: string }[];
  onChange: (v: T) => void;
}) {
  return (
    <fieldset className="seg">
      <legend>{label}</legend>
      <div className="seg-row">
        {options.map((o) => (
          <label key={String(o.value)} className={`seg-opt${o.value === value ? " is-on" : ""}`}>
            <input type="radio" name={label} checked={o.value === value} onChange={() => onChange(o.value)} />
            <span>{o.label}</span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}

export function SourcingStrip({ wb, onChange }: { wb: Workbench; onChange: (patch: Partial<Workbench>) => void }) {
  return (
    <section className="sourcing" aria-label="Sourcing">
      <Segmented<Library>
        label="Library"
        value={wb.library}
        onChange={(library) => onChange({ library })}
        options={[
          { value: "all", label: "All" },
          { value: "basic", label: "Basic" },
          { value: "basic_or_preferred", label: "Basic + Preferred" },
          { value: "extended", label: "Extended" },
        ]}
      />
      <label className="field">
        <span>Package</span>
        <input value={wb.pkg} onChange={(e) => onChange({ pkg: e.target.value })} placeholder="0402, SOT-23…" spellCheck={false} autoComplete="off" />
      </label>
      <label className="field field--narrow">
        <span>Stock at least</span>
        <input
          type="number"
          inputMode="numeric"
          min={0}
          step={1}
          value={wb.minStock}
          onChange={(e) => onChange({ minStock: Math.max(0, Math.floor(Number(e.target.value) || 0)) })}
        />
      </label>
      <Segmented<Qty>
        label="Price at qty"
        value={wb.qty}
        onChange={(qty) => onChange({ qty })}
        options={[
          { value: 1, label: "@1" },
          { value: 10, label: "@10" },
          { value: 100, label: "@100" },
          { value: 1000, label: "@1000" },
        ]}
      />
      <label className="field field--narrow">
        <span>Max unit price, USD</span>
        <input inputMode="decimal" value={wb.maxPrice} onChange={(e) => onChange({ maxPrice: e.target.value })} placeholder="any" autoComplete="off" />
      </label>
      <Segmented<SortBy>
        label="Sort"
        value={wb.sort}
        onChange={(sort) => onChange({ sort })}
        options={[
          { value: "price_asc", label: "Price" },
          { value: "stock_desc", label: "Stock" },
          { value: "basic_first", label: "Basic first" },
        ]}
      />
    </section>
  );
}
