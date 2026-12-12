import { memo, type ReactElement } from "react";

/**
 * Procedural top-view package outlines, drawn the way the mechanical page of a datasheet
 * draws them: body in Ink, leads/pads in muted grey. No images are fetched.
 */

type Kind =
  | "chip"
  | "diode"
  | "sot23"
  | "sot89"
  | "sot223"
  | "soic"
  | "tssop"
  | "qfn"
  | "qfp"
  | "bga"
  | "tht"
  | "to220"
  | "connector"
  | "crystal"
  | "generic";

const CHIP_SIZES: Record<string, [number, number]> = {
  "01005": [6, 3.2],
  "0201": [8, 4],
  "0402": [11, 5.5],
  "0603": [14, 7],
  "0805": [16, 9],
  "1008": [17, 11],
  "1206": [19, 10],
  "1210": [19, 13],
  "1812": [21, 15],
  "2010": [22, 12],
  "2512": [24, 13],
};

export function classifyPackage(pkg: string | null | undefined, category?: string | null): { kind: Kind; pins: number; chip?: string } {
  const p = (pkg ?? "").toUpperCase();
  const pinMatch = /-(\d{1,3})(?:\b|[^0-9])/.exec(p) ?? /(\d{1,3})P\b/.exec(p);
  const pins = pinMatch ? Number(pinMatch[1]) : 0;
  const chip = Object.keys(CHIP_SIZES).find((k) => new RegExp(`(^|[^0-9])${k}([^0-9]|$)`).test(p));
  if (chip && !/SOT|SOD|QFN|DFN/.test(p)) return { kind: "chip", pins: 2, chip };
  if (/BGA|WLCSP|CSP/.test(p)) return { kind: "bga", pins };
  if (/LQFP|TQFP|QFP/.test(p)) return { kind: "qfp", pins: pins || 48 };
  if (/QFN|DFN|SON\b|LGA|VSON|WSON/.test(p)) return { kind: "qfn", pins: pins || 16 };
  if (/TSSOP|MSOP|SSOP|VSSOP|TSOP|QSOP/.test(p)) return { kind: "tssop", pins: pins || 8 };
  if (/SOIC|SOP|SO-\d/.test(p)) return { kind: "soic", pins: pins || 8 };
  if (/SOT-?223|TO-?252|DPAK|TO-?263|D2PAK/.test(p)) return { kind: "sot223", pins: 3 };
  if (/SOT-?89/.test(p)) return { kind: "sot89", pins: 3 };
  if (/SOT|SC-?70|SC-?59|TSOT/.test(p)) return { kind: "sot23", pins: pins || 3 };
  if (/SOD|SMA|SMB|SMC|DO-?214|MELF|SMF/.test(p)) return { kind: "diode", pins: 2 };
  if (/TO-?220|TO-?247|TO-?3P|TO-?126/.test(p)) return { kind: "to220", pins: 3 };
  if (/SMD\d{4}|HC-?49|CRYSTAL|OSC/.test(p) || /crystal|oscillat/i.test(category ?? "")) return { kind: "crystal", pins: 4 };
  if (/FPC|FFC|USB|HDR|HEADER|P=|弯插|卧贴|立贴|BOARD/.test(p) || /connector/i.test(category ?? "")) return { kind: "connector", pins: pins || 6 };
  if (/插件|DIP|TO-?92|THT|RADIAL|AXIAL|直插/.test(p)) return { kind: "tht", pins: pins || 2 };
  return { kind: "generic", pins };
}

/** Readable package label: translate the common Chinese mounting words in LCSC package strings. */
export function packageLabel(pkg: string | null | undefined): string {
  if (!pkg) return "";
  return pkg
    .replace(/弯插/g, "right-angle THT")
    .replace(/插件/g, "THT")
    .replace(/直插/g, "THT")
    .replace(/卧贴/g, "horizontal SMD")
    .replace(/立贴/g, "vertical SMD")
    .replace(/,/g, ", ");
}

const BODY = "var(--glyph-body)";
const LEAD = "var(--glyph-lead)";
const MARK = "var(--glyph-mark)";

function rowOfLeads(n: number, x0: number, x1: number, y: number, w: number, h: number): ReactElement[] {
  const out: ReactElement[] = [];
  const count = Math.max(1, Math.min(n, 12));
  const pitch = (x1 - x0) / count;
  for (let i = 0; i < count; i++) {
    out.push(<rect key={`${x0}-${y}-${i}`} x={x0 + pitch * i + (pitch - w) / 2} y={y} width={w} height={h} fill={LEAD} />);
  }
  return out;
}

function draw(kind: Kind, pins: number, chip?: string): ReactElement {
  switch (kind) {
    case "chip": {
      const [w, h] = CHIP_SIZES[chip ?? "0603"] ?? [14, 7];
      const x = 16 - w / 2;
      const y = 11 - h / 2;
      const cap = Math.max(1.6, w * 0.18);
      return (
        <>
          <rect x={x} y={y} width={w} height={h} rx={0.6} fill={BODY} />
          <rect x={x} y={y} width={cap} height={h} fill={LEAD} />
          <rect x={x + w - cap} y={y} width={cap} height={h} fill={LEAD} />
        </>
      );
    }
    case "diode":
      return (
        <>
          <rect x={5} y={9} width={4} height={4} fill={LEAD} />
          <rect x={23} y={9} width={4} height={4} fill={LEAD} />
          <rect x={8} y={6} width={16} height={10} rx={0.8} fill={BODY} />
          <rect x={10} y={6} width={2} height={10} fill={MARK} />
        </>
      );
    case "sot23": {
      const n = Math.max(3, Math.min(pins, 8));
      const top = n === 3 ? 1 : Math.floor(n / 2);
      const bottom = n - top;
      return (
        <>
          {rowOfLeads(bottom, 9, 23, 15, 2, 4)}
          {rowOfLeads(top, top === 1 ? 13 : 9, top === 1 ? 19 : 23, 3, 2, 4)}
          <rect x={9} y={6.5} width={14} height={9} rx={0.8} fill={BODY} />
          <circle cx={11.5} cy={13} r={0.9} fill={MARK} />
        </>
      );
    }
    case "sot89":
      return (
        <>
          {rowOfLeads(3, 8, 24, 15, 2.4, 4)}
          <rect x={13} y={2} width={6} height={5} fill={LEAD} />
          <rect x={8} y={5.5} width={16} height={10} rx={0.8} fill={BODY} />
        </>
      );
    case "sot223":
      return (
        <>
          <rect x={10} y={1.5} width={12} height={4.5} fill={LEAD} />
          {rowOfLeads(3, 6, 26, 16, 2.6, 4.5)}
          <rect x={6} y={5} width={20} height={11.5} rx={0.8} fill={BODY} />
        </>
      );
    case "soic":
    case "tssop": {
      const side = Math.max(2, Math.min(Math.ceil((pins || 8) / 2), 12));
      const narrow = kind === "tssop";
      const bx = narrow ? 8 : 6;
      const bw = narrow ? 16 : 20;
      const lw = side > 7 ? 1 : 1.6;
      return (
        <>
          {rowOfLeads(side, bx, bx + bw, 2, lw, 4)}
          {rowOfLeads(side, bx, bx + bw, 16, lw, 4)}
          <rect x={bx} y={5.5} width={bw} height={11} rx={0.6} fill={BODY} />
          <circle cx={bx + 2.2} cy={14} r={1} fill={MARK} />
        </>
      );
    }
    case "qfn": {
      const per = Math.max(2, Math.min(Math.ceil((pins || 16) / 4), 8));
      const els: ReactElement[] = [];
      const x0 = 8;
      const s = 16;
      const pitch = s / (per + 1);
      for (let i = 1; i <= per; i++) {
        els.push(<rect key={`t${i}`} x={x0 + pitch * i - 0.6} y={3} width={1.2} height={2} fill={LEAD} />);
        els.push(<rect key={`b${i}`} x={x0 + pitch * i - 0.6} y={17} width={1.2} height={2} fill={LEAD} />);
        els.push(<rect key={`l${i}`} x={x0 - 2} y={3 + pitch * i - 0.6} width={2} height={1.2} fill={LEAD} />);
        els.push(<rect key={`r${i}`} x={x0 + s} y={3 + pitch * i - 0.6} width={2} height={1.2} fill={LEAD} />);
      }
      return (
        <>
          <rect x={x0} y={3} width={s} height={s} rx={0.8} fill={BODY} />
          {els}
          <rect x={x0 + 4.5} y={7.5} width={s - 9} height={s - 9} fill="none" stroke={LEAD} strokeWidth={0.8} strokeDasharray="1 1" />
          <circle cx={x0 + 2.2} cy={5.2} r={0.9} fill={MARK} />
        </>
      );
    }
    case "qfp": {
      const per = Math.max(4, Math.min(Math.ceil((pins || 48) / 4), 10));
      const els: ReactElement[] = [];
      const x0 = 9;
      const s = 14;
      const y0 = 4;
      const pitch = s / (per + 1);
      for (let i = 1; i <= per; i++) {
        els.push(<rect key={`t${i}`} x={x0 + pitch * i - 0.4} y={y0 - 3} width={0.8} height={3} fill={LEAD} />);
        els.push(<rect key={`b${i}`} x={x0 + pitch * i - 0.4} y={y0 + s} width={0.8} height={3} fill={LEAD} />);
        els.push(<rect key={`l${i}`} x={x0 - 3} y={y0 + pitch * i - 0.4} width={3} height={0.8} fill={LEAD} />);
        els.push(<rect key={`r${i}`} x={x0 + s} y={y0 + pitch * i - 0.4} width={3} height={0.8} fill={LEAD} />);
      }
      return (
        <>
          {els}
          <rect x={x0} y={y0} width={s} height={s} rx={0.6} fill={BODY} />
          <circle cx={x0 + 2} cy={y0 + 2} r={0.9} fill={MARK} />
        </>
      );
    }
    case "bga": {
      const dots: ReactElement[] = [];
      for (let r = 0; r < 5; r++) for (let c = 0; c < 5; c++) dots.push(<circle key={`${r}${c}`} cx={10.5 + c * 2.75} cy={4.5 + r * 3.25} r={0.95} fill={LEAD} />);
      return (
        <>
          <rect x={8} y={2} width={16} height={18} rx={1} fill={BODY} />
          {dots}
          <path d="M8 6 L12 2 L8 2 Z" fill={MARK} />
        </>
      );
    }
    case "to220":
      return (
        <>
          <rect x={9} y={1} width={14} height={7} rx={0.6} fill={LEAD} />
          <circle cx={16} cy={4.5} r={1.8} fill="var(--sheet)" />
          <rect x={9} y={7} width={14} height={9} rx={0.4} fill={BODY} />
          {rowOfLeads(3, 9, 23, 16, 1.4, 5)}
        </>
      );
    case "tht":
      return (
        <>
          <rect x={7} y={4} width={18} height={10} rx={2} fill={BODY} />
          <line x1={11} y1={14} x2={11} y2={21} stroke={LEAD} strokeWidth={1.4} />
          <line x1={21} y1={14} x2={21} y2={21} stroke={LEAD} strokeWidth={1.4} />
          <rect x={9} y={6} width={1.6} height={6} fill={MARK} />
        </>
      );
    case "connector": {
      const n = Math.max(2, Math.min(pins || 6, 10));
      const w = Math.min(26, 4 + n * 2.4);
      const x0 = 16 - w / 2;
      const pitch = (w - 4) / n;
      const pins2: ReactElement[] = [];
      for (let i = 0; i < n; i++) pins2.push(<rect key={i} x={x0 + 2 + pitch * i + pitch / 2 - 0.7} y={9} width={1.4} height={4} fill={LEAD} />);
      return (
        <>
          <rect x={x0} y={6} width={w} height={10} rx={0.6} fill={BODY} />
          <rect x={x0 + 1.4} y={8} width={w - 2.8} height={6} fill="var(--glyph-cavity)" />
          {pins2}
        </>
      );
    }
    case "crystal":
      return (
        <>
          <rect x={7} y={4} width={18} height={14} rx={1} fill={LEAD} />
          <rect x={8.5} y={5.5} width={15} height={11} rx={0.6} fill={BODY} />
          <rect x={6} y={3} width={4} height={3.5} fill={LEAD} />
          <rect x={22} y={15.5} width={4} height={3.5} fill={LEAD} />
        </>
      );
    default:
      return (
        <>
          <rect x={4} y={8} width={4} height={6} fill={LEAD} />
          <rect x={24} y={8} width={4} height={6} fill={LEAD} />
          <rect x={7} y={5} width={18} height={12} rx={1.2} fill={BODY} />
        </>
      );
  }
}

export const PackageGlyph = memo(function PackageGlyph({
  pkg,
  category,
  size = 32,
}: {
  pkg: string | null | undefined;
  category?: string | null;
  size?: number;
}) {
  const { kind, pins, chip } = classifyPackage(pkg, category);
  return (
    <svg className="glyph" width={size} height={(size * 22) / 32} viewBox="0 0 32 22" aria-hidden="true" focusable="false">
      {draw(kind, pins, chip)}
    </svg>
  );
});
