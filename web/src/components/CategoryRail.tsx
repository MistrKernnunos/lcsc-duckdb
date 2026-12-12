import { useMemo, useState } from "react";
import { formatCompact, formatInt } from "../lib/units";

export interface CatRow {
  category: string;
  subcategory: string | null;
  in_stock_parts: number;
  basic_parts: number;
  preferred_parts: number;
}

export interface CatNode {
  category: string;
  slug: string;
  inStock: number;
  basic: number;
  subs: CatRow[];
}

export function CategoryRail({
  tree,
  selected,
  onSelect,
  open,
  onClose,
}: {
  tree: CatNode[];
  selected: { category: string; subcategory: string | null } | null;
  onSelect: (category: string, subcategory: string | null) => void;
  open: boolean;
  onClose: () => void;
}) {
  const [q, setQ] = useState("");
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});

  const filtered = useMemo(() => {
    const needle = q.trim().toLowerCase();
    if (!needle) return tree;
    return tree
      .map((n) => {
        const catHit = n.category.toLowerCase().includes(needle);
        const subs = catHit ? n.subs : n.subs.filter((s) => (s.subcategory ?? "").toLowerCase().includes(needle));
        return catHit || subs.length ? { ...n, subs } : null;
      })
      .filter((n): n is CatNode => n !== null);
  }, [tree, q]);

  const searching = q.trim().length > 0;

  return (
    <nav className={`rail${open ? " is-open" : ""}`} aria-label="Categories">
      <div className="rail-head">
        <label className="rail-search">
          <span className="sr-only">Filter categories</span>
          <input type="search" placeholder="Filter categories" value={q} onChange={(e) => setQ(e.target.value)} />
        </label>
        <button type="button" className="rail-close" onClick={onClose}>
          Close
        </button>
      </div>
      <div className="rail-cols" aria-hidden="true">
        <span>In stock</span>
        <span>Basic</span>
      </div>
      <ul className="rail-list">
        {filtered.map((n) => {
          const isSel = selected?.category === n.category;
          const isOpen = searching || expanded[n.category] || isSel;
          return (
            <li key={n.category}>
              <div className={`rail-cat${isSel && selected?.subcategory === null ? " is-selected" : ""}`}>
                <button
                  type="button"
                  className="rail-toggle"
                  aria-expanded={isOpen}
                  aria-label={`${isOpen ? "Collapse" : "Expand"} ${n.category}`}
                  onClick={() => setExpanded((e) => ({ ...e, [n.category]: !isOpen }))}
                >
                  <svg width="8" height="8" viewBox="0 0 8 8" aria-hidden="true">
                    <path d={isOpen ? "M0 2 L8 2 L4 7 Z" : "M2 0 L7 4 L2 8 Z"} fill="currentColor" />
                  </svg>
                </button>
                <button
                  type="button"
                  className="rail-name"
                  aria-current={isSel && selected?.subcategory === null ? "true" : undefined}
                  onClick={() => {
                    onSelect(n.category, null);
                    setExpanded((e) => ({ ...e, [n.category]: true }));
                  }}
                >
                  <span className="rail-label">{n.category}</span>
                  <span className="rail-num" title={`${formatInt(n.inStock)} in stock`}>
                    {formatCompact(n.inStock)}
                  </span>
                  <span className="rail-num rail-num--basic">{n.basic ? formatInt(n.basic) : ""}</span>
                </button>
              </div>
              {isOpen && n.subs.length > 0 && (
                <ul className="rail-subs">
                  {n.subs.map((s) => {
                    const sel = isSel && selected?.subcategory === s.subcategory;
                    return (
                      <li key={s.subcategory ?? "(none)"}>
                        <button
                          type="button"
                          className={`rail-sub${sel ? " is-selected" : ""}`}
                          aria-current={sel ? "true" : undefined}
                          onClick={() => onSelect(n.category, s.subcategory)}
                        >
                          <span className="rail-label">{s.subcategory ?? "Unspecified"}</span>
                          <span className="rail-num" title={`${formatInt(s.in_stock_parts)} in stock`}>
                            {formatCompact(s.in_stock_parts)}
                          </span>
                          <span className="rail-num rail-num--basic">{s.basic_parts ? formatInt(s.basic_parts) : ""}</span>
                        </button>
                      </li>
                    );
                  })}
                </ul>
              )}
            </li>
          );
        })}
        {filtered.length === 0 && <li className="rail-empty">No category or subcategory contains “{q}”.</li>}
      </ul>
    </nav>
  );
}
