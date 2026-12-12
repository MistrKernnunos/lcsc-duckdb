import { useEffect, useRef, useState } from "react";
import { runQuery, type Row } from "../lib/duckdb";
import type { Manifest } from "../lib/manifest";
import { categoryByName } from "../lib/manifest";
import { partAttrsSql, partRowSql, type Qty } from "../lib/query";
import { formatInt, formatPrice, formatSiShared } from "../lib/units";
import { CopyButton } from "./CopyButton";
import { PackageGlyph, packageLabel } from "./PackageGlyph";
import { LibraryTag, type PartRef } from "./ResultsTable";

interface PriceBreak {
  qFrom: number;
  qTo: number | null;
  price: number;
}

const str = (v: unknown) => (v === null || v === undefined ? "" : String(v));
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);

function parseJson<T>(s: unknown, fallback: T): T {
  if (typeof s !== "string" || !s) return fallback;
  try {
    return JSON.parse(s) as T;
  } catch {
    return fallback;
  }
}

function AttrRow({ a }: { a: Row }) {
  const lo = num(a.val_min);
  const hi = num(a.val_max);
  const typ = num(a.val_num);
  const ut = str(a.unit_type);
  const isRange = lo !== null && hi !== null && lo !== hi;
  const vals = isRange ? [lo, null, hi] : [null, typ ?? lo, null];
  const f = lo !== null || typ !== null ? formatSiShared(vals, ut) : null;
  return (
    <tr>
      <th scope="row">
        {str(a.attr_name)}
        <code>{str(a.attr_slug)}</code>
      </th>
      <td className="num">{f?.nums[0]}</td>
      <td className="num">{f?.nums[1]}</td>
      <td className="num">{f?.nums[2]}</td>
      <td className="unit">{f?.unit}</td>
      <td className="raw">{str(a.raw_value)}</td>
    </tr>
  );
}

export function PartDrawer({ part, manifest, qty, onClose }: { part: PartRef; manifest: Manifest; qty: Qty; onClose: () => void }) {
  const [row, setRow] = useState<Row | null>(null);
  const [attrs, setAttrs] = useState<Row[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [ms, setMs] = useState<{ row?: number; attrs?: number }>({});
  const closeRef = useRef<HTMLButtonElement>(null);
  const cat = categoryByName(manifest, part.category);

  useEffect(() => {
    let live = true;
    setRow(null);
    setAttrs(null);
    setErr(null);
    setMs({});
    (async () => {
      if (!cat?.in_stock) {
        setErr(`No in-stock partition for category “${part.category}” in this export.`);
        return;
      }
      try {
        const r = await runQuery(partRowSql(cat, part.lcsc, part.subcategory));
        if (!live) return;
        if (!r.rows.length) {
          setErr(`${part.lcsc} was not found in ${cat.in_stock.components}. The export may be older than the index.`);
          return;
        }
        setRow(r.rows[0]);
        setMs((m) => ({ ...m, row: r.ms }));
        const a = await runQuery(partAttrsSql(cat, part.lcsc));
        if (!live) return;
        setAttrs(a.rows);
        setMs((m) => ({ ...m, attrs: a.ms }));
      } catch (e) {
        if (live) setErr((e as Error).message);
      }
    })();
    return () => {
      live = false;
    };
  }, [part.lcsc, part.category, part.subcategory, cat]);

  useEffect(() => {
    closeRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const prices = parseJson<PriceBreak[]>(row?.price_json, []);
  const rawAttrs = parseJson<Record<string, string>>(row?.attrs_json, {});
  const maxPrice = prices.reduce((m, p) => Math.max(m, p.price), 0);
  const lcscUrl = `https://www.lcsc.com/product-detail/${part.lcsc}.html`;
  const datasheet = str(row?.datasheet);
  const activeBreak = prices.findIndex((p) => qty >= p.qFrom && (p.qTo === null || qty <= p.qTo));

  const partJson = () =>
    JSON.stringify(
      {
        ...row,
        price_json: undefined,
        attrs_json: undefined,
        prices,
        lcsc_url: lcscUrl,
        attributes: attrs ?? [],
      },
      null,
      2,
    );

  return (
    <aside className="drawer" role="dialog" aria-modal="false" aria-labelledby="drawer-title">
      <header className="drawer-head">
        <PackageGlyph pkg={str(row?.package) || null} category={part.category} size={72} />
        <div className="drawer-id">
          <h2 id="drawer-title" className="mpn">
            {str(row?.mfr_part) || part.lcsc}
          </h2>
          <p className="drawer-sub">
            {str(row?.manufacturer)}
            {row ? <LibraryTag lib={str(row.library_type)} /> : null}
          </p>
          <p className="drawer-sub lcsc">{part.lcsc}</p>
        </div>
        <button ref={closeRef} type="button" className="btn btn--quiet drawer-close" onClick={onClose}>
          Close
        </button>
      </header>

      {err && (
        <p className="notice notice--error" role="alert">
          {err}
        </p>
      )}
      {!row && !err && <p className="drawer-loading">Reading {part.lcsc} from the {part.category} partition…</p>}

      {row && (
        <div className="drawer-body">
          <div className="drawer-actions">
            {datasheet && (
              <a className="btn btn--primary" href={datasheet} target="_blank" rel="noreferrer noopener">
                Datasheet
              </a>
            )}
            <a className="btn" href={lcscUrl} target="_blank" rel="noreferrer noopener">
              LCSC page
            </a>
            <CopyButton label="Copy LCSC code" text={part.lcsc} />
            <CopyButton label="Copy MPN" text={str(row.mfr_part)} />
            <CopyButton label="Copy JSON" text={partJson} />
          </div>

          <dl className="facts">
            <div>
              <dt>Stock</dt>
              <dd className="num">{formatInt(num(row.stock))}</dd>
            </div>
            <div>
              <dt>Package</dt>
              <dd>{packageLabel(str(row.package))}</dd>
            </div>
            <div>
              <dt>Solder joints</dt>
              <dd className="num">{formatInt(num(row.joints))}</dd>
            </div>
            <div>
              <dt>Category</dt>
              <dd>
                {str(row.category)}
                {row.subcategory ? ` / ${str(row.subcategory)}` : ""}
              </dd>
            </div>
          </dl>
          {row.description ? <p className="drawer-desc">{str(row.description)}</p> : null}

          <h3>Price breaks</h3>
          {prices.length ? (
            <table className="ladder">
              <thead>
                <tr>
                  <th scope="col" className="num">
                    Quantity
                  </th>
                  <th scope="col" className="num">
                    Unit price
                  </th>
                  <th scope="col">
                    <span className="sr-only">Relative price</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {prices.map((p, i) => (
                  <tr key={i} className={i === activeBreak ? "is-active" : undefined}>
                    <td className="num">
                      {formatInt(p.qFrom)}
                      {p.qTo ? `–${formatInt(p.qTo)}` : "+"}
                    </td>
                    <td className="num">{formatPrice(p.price)}</td>
                    <td className="ladder-bar">
                      <span style={{ width: `${maxPrice ? (p.price / maxPrice) * 100 : 0}%` }} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            <p className="muted">No price ladder listed.</p>
          )}

          <h3>Characteristics</h3>
          {attrs === null ? (
            <p className="muted">Reading parsed attributes…</p>
          ) : attrs.length ? (
            <table className="chars">
              <thead>
                <tr>
                  <th scope="col">Parameter</th>
                  <th scope="col" className="num">
                    Min
                  </th>
                  <th scope="col" className="num">
                    Typ
                  </th>
                  <th scope="col" className="num">
                    Max
                  </th>
                  <th scope="col">Unit</th>
                  <th scope="col">As listed</th>
                </tr>
              </thead>
              <tbody>
                {attrs.map((a, i) => (
                  <AttrRow key={i} a={a} />
                ))}
              </tbody>
            </table>
          ) : Object.keys(rawAttrs).length ? (
            <table className="chars">
              <tbody>
                {Object.entries(rawAttrs).map(([k, v]) => (
                  <tr key={k}>
                    <th scope="row">{k}</th>
                    <td className="raw">{String(v)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            <p className="muted">No attributes listed for this part.</p>
          )}
          <p className="meter">
            Row {ms.row !== undefined ? `${ms.row.toFixed(0)} ms` : "…"}, attributes {ms.attrs !== undefined ? `${ms.attrs.toFixed(0)} ms` : "…"}
          </p>
        </div>
      )}
    </aside>
  );
}
