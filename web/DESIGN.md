# Partscope

An LCSC and JLCPCB part selector for comparing operating windows and unit costs.
The working surface takes its cues from an oscilloscope's calibrated timebase and
a component datasheet's electrical characteristics table.

## Colour and type

| Ink | Hex | Role |
| --- | --- | --- |
| Marine | #102F42 | Masthead, instrument field, primary text |
| Graphite | #486173 | Secondary labels and package leads |
| Enamel | #EFF4F6 | Index rail, table headings, recessed controls |
| Porcelain | #FFFFFF | Working surface |
| Probe | #006F69 | Active controls, links and span traces |
| Brass | #FFCB59 | Requested window and cursors |

Use locally bundled IBM Plex Sans for controls, names and prose. IBM Plex Mono
sets the wordmark, part numbers, dimensions, quantities, prices and SQL. Use
tabular figures throughout. Keep long technical names in mixed case. Use weight,
baseline and spacing for hierarchy. Reserve colour for meaning. Brass needs a
marine background or a dark outline. Use pale tints for selected rows.

## The bench

Keep a single uninterrupted work surface. A compact marine masthead holds a
PCB-trace mark, the name, a global lookup and the SQL toggle. Under it a cool
grey index rail shares its right edge with the search field's left edge. Keep
counts right aligned in separate columns. The three preset switches have tiny
circuit symbols and a second line for exact requirements. They sit on one common
rail above the current scope. When present, start with the amplifier preset so a
real comparison is on the bench. Global search always starts a fresh search.

```
+----------------------+-----------------------------------------------------+
| [trace] Partscope    | [ MPN, C-code or keywords           ] [SQL Workbench]|
+----------------------+-----------------------------------------------------+
| Catalog totals       | [ LDO        | Current sense       | Resistor      ]|
| [Find categories]    | Category / Subcategory                        Reset |
| Name  In stock Basic | Current Sense Amplifiers                             |
| v Amplifiers    ...  | [Vcm covers ...] [Bandwidth ...] [+ Parameter]      |
|   Current sense ...  | Library   Package   Stock   Price break  Max   Sort |
| > Connectors    ...  +-----------------------------------------------------+
| > Resistors     ...  | Matches    ms                 Copy SQL / CLI / JSON |
|                      | Part    Package     | calibrated ruler | Stock   USD |
|                      | MPN     outline     | ----[=====]----  |             |
|                      | Maker   footprint   | --  [=====]----- |             |
+----------------------+-----------------------------------------------------+
```

The table is the dominant object. Put an MPN and manufacturer together, draw
the package at a consistent scale beside its code, align decimals and counts
to the right, and keep each range axis fixed across the page of results. On
small screens move the index into a dialog, wrap controls, keep result rows in
a horizontally scrollable table and let detail and SQL occupy the viewport.
Keep focus visible, restore it after closing a dialog, use text equivalents for
plots, and disable motion under reduced motion preferences.

## One visual commitment

Spend the strongest contrast on the range column. Its marine ruler and brass
window are shared by all matched spans. Show a probe-coloured horizontal trace
for the actual interval, with the requested region between two brass cursors.
Label the real endpoints in text. The common linear scale comes from the
visible parts and target, so headroom is comparable across rows. Do not draw
an estimated interval where data is missing. Use a separate axis for each
range constraint. Without a range, return that space to the catalog description.

## Critique and revision

The draft used three large metric cards and a gallery of preset tiles. Both
pushed the first part below a laptop fold and could have belonged to any
dashboard. Counts now live in the category index, and the presets form one
compact switch bank. Individual progress meters also overstated small spans
by scaling each to fill its cell. Replacing them with common calibrated axes
made the display answer a concrete question about how much margin each part
leaves on either side of the requested window. No ornamental charts, shadows,
or colour-coded price badges compete with that comparison.

## Landing page · Spec-O-Matic PS–05

The cover is a mail-order electronics kit on a sheet of dotted bench paper.
The product photo is a working instrument. A waving chip on the phosphor
display doubles as the mark in the masthead. The punched carrier strip holds
five parts, and the three perforated tickets below it open real searches.
Inline SVG supplies the packages, mascot, mark and pen strokes. The vents,
bevels, screws, scan lines and knurled dials are CSS.

### Ink and lettering

| Ink | Hex | Use |
| --- | --- | --- |
| Bench paper | #F8F6EA | Page, preset tickets and raised key |
| Carbon | #191A19 | Rules, lettering and hard contact shadows |
| Blueprint | #1748D8 | Second headline line, sketches and search key |
| Safety orange | #FF7137 | Case and three rays off the headline |
| Phosphor | #91FFB4 | Covered range on the dark display |
| Coral | #FF9979 | Missed limit on the same display |

Anton sets the two-line poster headline and the slanted model name. Space
Grotesk handles controls and reading text. IBM Plex Mono keeps the measurements,
MPNs and code aligned with the workbench. Silkscreen gets one word on the CRT.
Caveat is reserved for the pencilled instruction under the unit. All fonts ship
with the app. Open a search and the original marine bench takes over, with
its full-width table and shared range axes.

### How to play

Pick the fourth pocket at the default −1 to 12 V. MAX4172ESA+T reports
“Blind below 0 V”. Turn LO up one volt and the face smiles. Drag a dial right
or up to increase, down or left to decrease. The buttons and arrows step by
1 V, Page Up and Page Down by 10 V. Home and End reach the current stops.
Each dial stops one volt short of the other. Reset restores the default
window and leaves the chosen chip in the socket.

All five indicators evaluate both inclusive common-mode limits on each
change. The readout shows the selected part’s catalog interval above the
requested window. Its MPN opens a code lookup. Find matches sends the window
and the 400 kHz bandwidth floor to /search, sorted by lowest unit price.
The five fixed examples work before the worker starts. Random part waits
for the active catalog, samples one in-stock row on demand and reveals its
code and MPN before opening anything.

The catalog notes separate the reference jlcparts export from the active
manifest. Presets and the five interface examples keep their own repeatable
inputs even when a dial moves. The interface examples share one browser
handoff. Every code block has a copy button.

### Self-critique

A smiling chip makes a binary decision easy to read, but hides how far each
alternative extends past the requested window. Keep all five outcomes on
the tape, print the selected limits, and leave precise comparison to the
workbench. A pass here means common-mode coverage for these samples. It
doesn't predict damage, noise performance or suitability for a circuit.

At 390 px the lookup comes first and the tester stays in one piece. The
smallest markings are the model label and package data. The separate step
buttons avoid requiring fine touch movement. Text diagnoses, checkmarks
and crosses preserve the verdict without colour. Reduced motion stops the
wave, blink and hop. The first render inherited the SQL dialog height and
left a large gap below the tape. A separate dial-bank selector and a smoke
check on the case proportions guard against that regression.
