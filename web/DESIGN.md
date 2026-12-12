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

## Landing page design plan & self-critique

Use the bench palette unchanged. Marine #102F42 holds the graticule, brass
#FFCB59 marks the movable interval and probe #006F69 identifies controls.
Reverse the probe to sea glass #65E1CD on marine. Use enamel #EFF4F6 for
the preset rail and porcelain #FFFFFF for the page. Set the left-aligned
headline and controls in IBM Plex Sans, with IBM Plex Mono for part numbers,
measurements, code and the Partscope mark. Keep prose lines short.

Open the bench at the moment an engineer checks whether a phase node can
swing below ground. Give the calibrated display more than half the width.
Keep the lookup next to it, then use the bench's circuit symbols to open
other searches. On phones stack the lookup and display, put the bounds
beside each trace and keep the whole ruler in view.

```
[trace] Partscope                       Interfaces   GitHub   Open workbench
                                  +----------------------------------------+
Find parts that                   | Current sense            >= 400 kHz    |
cover your range.                 | Common-mode voltage    [-1 V] [12 V]   |
                                  |              -20  0  20  40  60  80   |
[ MPN or LCSC code   ][Search]    | INA240A2PWR       |=====|=========     |
                                  | MAX4172ESA+T      | ----|---           |
                                  | ...               |     |              |
                                  | Sample matches          Search catalog |
                                  +----------------------------------------+
[ regulator circuit          | amplifier circuit        | resistor circuit ]
Check both limits                 Two datasheet ranges against the same node
One catalog, every interface      [switches / one copyable search]
Parquet delivery                  source, partitions, byte ranges, engines
```

Drag either brass cursor or translate the window as a unit. Arrow keys
adjust the endpoints independently. Compare each sample's real limits
in volts against both edges, keeping excluded parts in place as muted
references. Show a text verdict as well as colour. Carry both limits and
the bandwidth floor to a live search. Keep this instrument usable before
the worker starts and if the data host is unavailable.

### Self-critique

The first sketch put an isolated slider above a list of winners. It could
have been a price filter, and dropping rejected rows hid the precise moment
a part stopped working. Extend both cursors through fixed, aligned traces
so the uncovered gap stays visible. Cut the second showcase of interface
cards. Switch one example between tools and keep the measured export sizes
beside their pipeline stages, separate from the active catalog counts.
