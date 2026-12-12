import type { Library, ParamFilter, Qty, SortBy } from "./query";
import { newId } from "./query";

export interface Preset {
  key: string;
  label: string;
  hint: string;
  category: string;
  subcategory: string | null;
  library?: Library;
  pkg?: string;
  qty?: Qty;
  sort?: SortBy;
  filters: Omit<ParamFilter, "id">[];
}

/** Engineering presets that map onto real categories, subcategories and attr_slugs in the export. */
export const PRESETS: Preset[] = [
  {
    key: "ldo",
    label: "3.3 V ≥500 mA LDO (5–9 V in)",
    hint: "Fixed or adjustable LDO that can deliver 3.3 V at 500 mA or more and tolerates at least 9 V on its input.",
    category: "Power Management",
    subcategory: "Voltage Regulators - Linear, Low Drop Out (LDO) Regulators",
    sort: "price_asc",
    qty: 100,
    filters: [
      { attr: "output_voltage", attrName: "Output Voltage", unitType: "voltage", op: "eq", a: "3.3V", b: "", values: [] },
      { attr: "output_current", attrName: "Output Current", unitType: "current", op: "min", a: "500mA", b: "", values: [] },
      { attr: "supply_voltage", attrName: "Supply Voltage", unitType: "voltage", op: "min", a: "9V", b: "", values: [] },
    ],
  },
  {
    key: "csa",
    label: "Inline current-sense amp (−1 V..12 V Vcm, ≥400 kHz)",
    hint: "Common-mode range must cover the whole −1 V to 12 V swing of an inline motor-phase shunt.",
    category: "Amplifiers and Comparators",
    subcategory: "Current Sense Amplifiers",
    sort: "price_asc",
    qty: 10,
    filters: [
      { attr: "vcm_common_mode_voltage", attrName: "Vcm Common Mode Voltage", unitType: "voltage", op: "covers", a: "-1V", b: "12V", values: [] },
      { attr: "bandwidth", attrName: "Bandwidth", unitType: "frequency", op: "min", a: "400kHz", b: "", values: [] },
    ],
  },
  {
    key: "r0402",
    label: "Basic 0402 10 kΩ resistor",
    hint: "JLCPCB Basic library part, so no extended-part loading fee.",
    category: "Resistors",
    subcategory: null,
    library: "basic",
    pkg: "0402",
    sort: "basic_first",
    qty: 100,
    filters: [{ attr: "resistance", attrName: "Resistance", unitType: "resistance", op: "eq", a: "10kΩ", b: "", values: [] }],
  },
];

export function presetFilters(p: Preset): ParamFilter[] {
  return p.filters.map((f) => ({ ...f, id: newId() }));
}
