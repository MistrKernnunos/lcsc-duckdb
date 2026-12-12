import type { Row } from "../lib/duckdb";
import type { CompiledFilter, Qty } from "../lib/query";
import type { Scale } from "../lib/scale";
import { formatInt, formatPrice, formatSiRange } from "../lib/units";
import { PackageGlyph, packageLabel } from "./PackageGlyph";
import { SpecBarCompact } from "./SpecBar";

export interface PartRef {
  lcsc: string;
  category: string;
  subcategory: string | null;
}

const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const str = (v: unknown): string => (v === null || v === undefined ? "" : String(v));

export function LibraryTag({ lib }: { lib: string }) {
  if (lib === "Basic") return <span className="tag tag--basic">Basic</span>;
  if (lib === "Preferred") return <span className="tag tag--pref">Preferred</span>;
  return <span className="tag tag--ext">Ext</span>;
}

export function ResultsTable({
  rows,
  qty,
  specs,
  scales,
  category,
  showCategory = false,
  onOpen,
  selected,
  caption,
}: {
  rows: Row[];
  qty: Qty;
  specs: CompiledFilter[];
  scales: Record<string, Scale>;
  category?: string;
  showCategory?: boolean;
  onOpen: (p: PartRef) => void;
  selected: string | null;
  caption: string;
}) {
  const priceKey = `price_${qty}`;
  const numericSpecs = specs.filter((c) => c.ok);
  return (
    <div className="results-scroll">
      <table className="results">
        <caption className="sr-only">{caption}</caption>
        <thead>
          <tr>
            <th scope="col" className="r-glyph">
              <span className="sr-only">Package outline</span>
            </th>
            <th scope="col" className="r-mpn">
              Part
            </th>
            <th scope="col" className="r-mfr">
              Manufacturer
            </th>
            <th scope="col" className="r-pkg">
              Package
            </th>
            {showCategory && (
              <th scope="col" className="r-cat">
                Category
              </th>
            )}
            {numericSpecs.map((c) => (
              <th scope="col" key={c.filter.id} className="r-spec">
                {c.filter.attrName}
              </th>
            ))}
            <th scope="col" className="num r-stock">
              Stock
            </th>
            <th scope="col" className="num r-price">
              Unit @{qty}
            </th>
            <th scope="col" className="r-lib">
              Library
            </th>
            <th scope="col" className="r-desc">
              Description
            </th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => {
            const lcsc = str(r.lcsc);
            const cat = str(r.category) || category || "";
            const sub = r.subcategory === null || r.subcategory === undefined ? null : String(r.subcategory);
            const open = () => onOpen({ lcsc, category: cat, subcategory: sub });
            return (
              <tr
                key={lcsc}
                className={selected === lcsc ? "is-selected" : undefined}
                tabIndex={0}
                onClick={open}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    open();
                  }
                }}
                aria-label={`${str(r.mfr_part)}, ${lcsc}. Open details`}
              >
                <td className="r-glyph">
                  <PackageGlyph pkg={str(r.package)} category={cat} />
                </td>
                <td className="r-mpn">
                  <span className="mpn">{str(r.mfr_part)}</span>
                  <span className="lcsc">{lcsc}</span>
                </td>
                <td className="r-mfr" title={str(r.manufacturer)}>
                  {str(r.manufacturer)}
                </td>
                <td className="r-pkg" title={str(r.package)}>
                  {packageLabel(str(r.package))}
                </td>
                {showCategory && (
                  <td className="r-cat" title={`${cat}${sub ? ` / ${sub}` : ""}`}>
                    {sub ?? cat}
                  </td>
                )}
                {numericSpecs.map((c) => {
                  const lo = num(r[`f${c.index}_lo`]);
                  const hi = num(r[`f${c.index}_hi`]);
                  const raw = str(r[`f${c.index}_raw`]);
                  const sc = scales[c.filter.id];
                  return (
                    <td key={c.filter.id} className="r-spec">
                      <span className="r-spec-val" title={raw}>
                        {c.numeric && lo !== null ? formatSiRange(lo, hi, c.filter.unitType) : raw}
                      </span>
                      {c.numeric && sc && c.target && <SpecBarCompact scale={sc} target={c.target} lo={lo} hi={hi} unitType={c.filter.unitType} label={c.filter.attrName} />}
                    </td>
                  );
                })}
                <td className="num r-stock">{formatInt(num(r.stock))}</td>
                <td className="num r-price">{formatPrice(num(r[priceKey]))}</td>
                <td className="r-lib">
                  <LibraryTag lib={str(r.library_type)} />
                </td>
                <td className="r-desc" title={str(r.description)}>
                  {str(r.description)}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
