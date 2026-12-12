# lcsc-duckdb web: design brief

A parametric parts workbench for people who read datasheets for a living.
The page should look like it belongs between a datasheet PDF and a bench
instrument, not like a SaaS dashboard.

## Palette

Six named values. Everything else is a tint of one of them.

| Name        | Hex       | Role |
|-------------|-----------|------|
| Film        | `#EEF1EF` | Page ground. Cool grey with a hint of green, like drafting film under lab lighting. Not cream. |
| Sheet       | `#FBFCFB` | Table and drawer surface: the "datasheet page" sitting on the film. |
| Ink         | `#17201C` | All body text, rules, package silhouettes. Green-black, softer than pure black. |
| Soldermask  | `#145740` | Structural colour. Category rail, the part's span inside spec bars, primary actions, focus ring. |
| Pad gold    | `#B07D1C` | The target window: the "exposed pad" the part must land on. Used only for user constraints. Darker `#7A560F` when it carries text. |
| Fault       | `#A3231B` | Errors and failing coverage only. |

Supporting tints: `Rule #C9D0CC` (hairlines), `Muted ink #56625C` (secondary text, 6.1:1 on Sheet),
`Mask tint #DCE8E2` (selected rows), `Pad tint #F3E6C6` (target fill behind hatching).

Contrast checks (WCAG 2.x, computed): Ink on Sheet 16.2:1; Muted ink on Film 5.6:1 and on Sheet 6.2:1;
white on Soldermask 8.5:1; rail secondary text `#BCD6CA` on Soldermask 5.5:1; Basic counts `#E7C675` on Soldermask 5.2:1;
Pad gold dark `#7A560F` on Sheet 6.5:1; placeholders `#687470` on Sheet 4.7:1. Pad gold `#B07D1C` is used for graphics
only (3.5:1 against Sheet, above the 3:1 non-text minimum).

## Typefaces

Two clearly different families, both bundled locally through `@fontsource` (no runtime Google request).

- **Barlow Semi Condensed** (400, 500, 600): all interface text, headings and numbers. It descends from
  DIN-style road lettering, the same genre as the engineering lettering on drawings and front panels.
  The semi-condensed width lets a results table hold twelve columns without truncating descriptions.
  Every numeric cell uses `font-variant-numeric: tabular-nums lining-nums` so stock, price and SI values align on the decimal.
- **IBM Plex Mono** (400, 500): part identifiers (MPN, LCSC code), SQL, CLI and JSON. Identifiers are
  strings people copy character by character, so they get a monospace with an unambiguous 0/O and 1/l.

Sizes: 13 px base for tables (dense, like a datasheet), 14 px for controls, 20 px for the one page heading.
No italics. Weight changes carry hierarchy; colour does not.

## Layout concept

The structure borrows from the "Electrical characteristics" table found in every datasheet:
**Parameter / Min / Typ / Max / Unit / Conditions**. The filter builder *is* such a table. Each
row is a parameter, its observed catalog range is shown as Min/Typ/Max, and the "Conditions" column
becomes the user's constraint, drawn as a spec bar.

```
┌──────────────────────────────────────────────────────────────────────────────────────┐
│ lcsc-duckdb   [ Find any in-stock part: MPN prefix, C-code or keywords        ]  SQL │  ← 48px bar, Film
├───────────────┬──────────────────────────────────────────────────────────────────────┤
│ Filter cats   │ Power Management / LDO Regulators                     2,931 in stock │
│ ───────────── │ Presets: [3.3 V ≥500 mA LDO] [Current-sense amp] [0402 10 kΩ]         │
│ Resistors  94k│ ┌ Electrical characteristics ─────────────────────────────────────┐  │
│  Chip SMD  61k│ │Parameter        Min    Typ    Max   Constraint   Spec bar        │  │
│  Through.. 12k│ │Output voltage  -1.25  3.3    438 V  = 3.3 V      ─────┃──────    │  │
│ Capacitors 50k│ │Output current   1 mA  300mA  29.6A  ≥ 500 mA     ────[▒▒▒▒▒▒▶    │  │
│ Power Mgmt 25k│ │Vcm             -22    ..     1.2kV  covers −1..12 [▒▒▒▒▒]        │  │
│  ▸ LDO     2.9│ │ + Add parameter ▾                                                │  │
│ ...           │ └──────────────────────────────────────────────────────────────────┘  │
│ (Soldermask   │ Library [All|Basic|B+P|Ext]  Package [____]  Stock ≥ [1]  Price @[100]│
│  rail, white  │ ≤ [$__]  Sort [Price|Stock|Basic first]   Copy SQL  Copy CLI  Copy JSON │
│  silkscreen   │ ──────────────────────────────────────────────────────────────────── │
│  text)        │ ▭ MPN          Mfr     Pkg    Vout ━━━━  Iout ━━━━  Stock   @100  Lib │
│               │ ▭ AMS1117-3.3  AMS     SOT-223  ┃        ━━━━━▶   1.2M   0.012  B  │
│               │   …                                               502 parts, 38 ms │
├───────────────┴──────────────────────────────────────────────────────────────────────┤
│ SQL workbench (collapsed to a 32px strip; expands to 45vh)                           │
└──────────────────────────────────────────────────────────────────────────────────────┘
                                         Part drawer slides over the right 480px ──▶
```

Alignment guidance:

- One 4 px baseline unit. Table rows 32 px; filter rows 40 px; the top bar 48 px.
- Numbers right-aligned, text left-aligned, units in their own column (datasheet convention), so
  values never wrap with their unit.
- Spec bars in the filter table and in results share the same horizontal scale per parameter, so the eye
  can drop straight down from the constraint to each part.
- The category rail is the only full-height coloured surface. The main pane is Sheet on Film with a
  single 1 px Rule border; no shadows except the part drawer (one shadow, because it genuinely floats).
- Mobile (< 860 px): the rail becomes a slide-over opened from a "Categories" button; the filter table
  collapses each row into a two-line block (name and readout above, spec bar full width below); the results
  table keeps MPN, the first spec bar, stock and price and hides the rest.

## Principles

1. **The spec bar is the signature.** It is the one bold element. A spec bar is an instrument scale
   (decade ticks on a log axis for Ω, F, Hz, A; linear for V and °C) carrying three layers:
   the category's observed spread (p05–p95 band, faint), the user's target window in Pad gold with a
   45° hatch (an exposed copper pad), and each part's guaranteed `[val_min..val_max]` in Soldermask.
   "Covers −1 V..12 V" reads at a glance: the green span must enclose the gold pad.
   In the filter table the gold window has drag handles (keyboard: arrow keys, Shift for coarse steps).
2. **Datasheet conventions over web conventions.** Min/Typ/Max columns, units in a separate column, SI
   prefixes with a thin space (`10 kΩ`, `4.7 µF`), real minus signs (−), × for package dimensions.
3. **Silhouettes, not photos.** Each row starts with a top-view package outline drawn procedurally in
   Ink (body) and Muted ink (leads): chip, SOT, SOIC, QFN, LQFP, BGA, through-hole, connector. It is the
   footprint drawing you would find on the last page of the datasheet.
4. **Quiet everywhere else.** Controls are plain: 1 px Rule borders, 3 px radius, no gradients, no cards.
   Section titles are plain sentence-case words in Ink 600, never capitals with tracking.
5. **Honest instrumentation.** Every query reports its own row count and milliseconds, the way a meter shows
   its reading. Copy SQL gives exactly the SQL that ran.
6. **Plain writing.** Sentence case, active verbs ("Run", "Copy SQL", "Clear filters"). Empty and error
   states say what happened and what to do next, including the exact command to run.

Motion: a 120 ms slide for the drawer and SQL panel. All motion is disabled under
`prefers-reduced-motion: reduce`. Focus is a 2 px Soldermask outline with a 2 px Sheet offset on every control.

## Self-critique of the first draft

My first draft of this file proposed:

- **A full-bleed soldermask-green header with a gold logotype and a faint PCB-trace background pattern.**
  That is PCB cosplay: decoration that signals "electronics" without helping anyone pick a part. Revised:
  green appears only in the category rail and inside spec bars, where it means "the part". The trace pattern is gone.
- **A row of four stat cards** (total parts, in stock, Basic, categories) with big numbers. That is the SaaS-card
  kit the brief rules out, and the numbers are context, not tasks. Revised: one plain status line in the top bar
  ("661,110 in stock in 54 categories, loaded in 412 ms").
- **Small capital "PARAMETRIC SEARCH" / "SOURCING" labels over each section.** A default AI tell. Revised: the filter
  table has a real datasheet-style column header row instead, and the sourcing strip needs no title at all.
- **Monospace for every number.** It looked "technical" but made the dense table wide and noisy. Revised: Barlow's
  tabular lining figures for numbers; mono is reserved for identifiers people copy.
- **Oscilloscope channel colours (yellow / cyan / magenta) for multiple filters.** Fun, but yellow fails contrast on a
  light sheet and four hues compete with the one signature. Revised: a single gold for every constraint and a single
  green for every part, distinguished by position, not hue.
- **Preset buttons styled as pill chips with emoji.** Templated. Revised: plain outlined buttons whose labels state
  the engineering intent in datasheet notation (`3.3 V ≥500 mA LDO, 5–9 V in`).
