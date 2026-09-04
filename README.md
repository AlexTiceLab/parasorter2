# ParaSorter (next-gen)

A cross-platform Electron app for manual inspection and curation of homolog
trees. This is a redesign of [ParaSorter](https://github.com/AlexTiceLab/parasorter)
that keeps its ortholog/paralog/delete tagging workflow, but:

- Parses and renders tree files (Newick / basic NEXUS) directly, instead of
  loading a pre-rendered SVG.
- Colors the tree from a `tree_colors.tsv` file rather than relying on colors
  baked into a previously-rendered SVG.
- Adds rooting support (midpoint rooting, and click-to-reroot on any branch),
  inspired by [PearTree](https://github.com/artic-network/peartree).
- Reads a whole sgt_constructor/PhyloFisher-style project - metadata, colors,
  every gene tree and alignment - straight out of a single `.sqlite`
  project database ("Within PhyloFisher" mode - see "Modes" below); or, with
  no project database at all, a single tree file and a single alignment
  file on their own ("Outside PhyloFisher"/standalone mode).

## Why a redesign?

PearTree's rooting/parsing engine lives in a private `pearcore` package that
wasn't reachable from this environment (no npm publish, no SSH access to the
submodule). The tree parsing, rerooting, and layout code here is an original,
from-scratch implementation of the same well-known algorithms (Newick
parsing, tree-diameter midpoint rooting, edge-splitting reroot), not a copy
of PearTree's source.

## Modes

ParaSorter opens with a dialog asking which of two modes to use - the choice
is fixed for the life of the running app; switching means quitting and
relaunching:

- **Within PhyloFisher** - everything described in "Project databases"
  below: point ParaSorter at a whole sgt_constructor/PhyloFisher `.sqlite`
  project database via **Open project**, and get gene navigation, automatic
  colors/metadata/display labels, suspicious-clade detection, and
  ortholog/paralog/delete tagging saved straight into the project. This is
  how the rest of this README (past this section) describes the app, and
  was the app's only mode before this one was added.
- **Outside PhyloFisher** (standalone) - a barebones alternative for
  viewing a tree with no project database at all: a **Load tree** button
  and a **Load alignment** button (in place of **Open project**/
  Previous/Next tree/the gene picker/Unparsed/Parsed) load one Newick/NEXUS
  tree file and one FASTA alignment file, each picked explicitly - neither
  has to come from a project, and they don't need to be related to each
  other at all beyond sharing tip names for the alignment panel to line up
  correctly. Everything that depends on project metadata is unavailable
  here: no tip colors, no display labels (tips just show their raw name),
  no taxonomy panel, no suspicious-clade flags, and no ortholog/paralog/
  delete tagging (there's no project database for those decisions to be
  saved into, so the tagging markers next to each tip don't appear at all
  in this mode) - and no Concat Select mode, for the same reason (no
  taxon identity to group tips by, and no project database to save
  groups into). Rooting, branch-length/cladogram toggling, zoom, the find
  bar, the alignment panel itself, and dark mode all work exactly the same
  as in Within-PhyloFisher mode.

## Features

The rest of this README describes Within-PhyloFisher mode; see "Modes"
above for what's different (mainly: less) in standalone mode.

- Render gene trees (Newick) directly from a project database - branch
  lengths, support values, tip labels - with colors and taxon names
  resolved automatically. See "Project databases" below.
- Color tips from `tree_colors.tsv`; whole monophyletic clades are painted
  when every tip below a node resolves to a taxon already in the database.
- Mark taxa as ortholog (`o`), paralog (`p`), or delete (`d`), same as
  ParaSorter - pre-filled automatically as soon as a gene loads, and saved
  automatically as you move between genes, in ParaSorter's own
  `taxon<TAB>class<TAB>mode` tsv format. See "Automatic tagging" below.
- **Root at Midpoint** - one click, uses the classic tree-diameter algorithm.
- **Reroot on Branch** - toggle the mode, then click any branch to root the
  tree there.
- **Order Nodes** - ladderize the tree, FigTree/Pear Tree style: Increasing
  puts each node's smallest clade first (top), Decreasing puts the largest
  first; click the active one again (or "Original Order" in the Tree menu)
  to go back to the graph's own order. Persists across re-rooting and the
  branch-lengths toggle.
- **Concat Select** - toggle the mode, then click same-taxon tips to mark
  them for merging into one sequence later. See "Concat Select mode" below.
- Toggle branch-length ("phylogram") vs. equal-spacing ("cladogram") layout;
  automatically falls back to a cladogram if a file has no usable branch
  lengths.
- Find bar, zoom, and Next/Previous gene navigation across the project.
- An alignment panel next to the tree, row-synced to it - see "Alignment
  panel" below.
- Flags **suspicious clades** on every gene automatically - see below.
- **Dark mode** - defaults to the OS's own light/dark setting, remembers
  whatever you switch it to after that. Applies to the whole window,
  including the tree and alignment panel, which draw their own colors
  rather than through CSS - a taxon's `tree_colors.tsv` color (and the
  amino acid colors in the alignment) are real data, not a theme choice,
  so those stay exactly the same either way.

## Project databases (a sgt_constructor/PhyloFisher-style database)

**Open project** points ParaSorter at a whole project instead of one
treefile: a single `.sqlite`/`.sqlite3`/`.db` database, read *and written*
directly via Node's built-in `node:sqlite` (no extra dependency - present
in the Node version Electron 43 bundles). ParaSorter saves tagging
decisions straight into this same file (its own `tagging` table) instead
of separate sidecar files next to it - see "Automatic tagging" below for
where those decisions get written, and "Project databases" near the end
of this section for the exact schema, meant as the contract for whatever
upstream process (e.g. a cluster-side sgt_constructor/PhyloFisher pipeline
run) writes a project straight into this format.

See
[examples/sgt_constructor_out_Jul.27.2026-local.sqlite](examples/sgt_constructor_out_Jul.27.2026-local.sqlite)
for a real one. Expected layout (the same relative paths - the `files`
table just keys rows by them):

```
<project>/
  metadata.tsv         Unique ID -> info for taxa already in the database
  input_metadata.tsv   Unique ID -> info for new/candidate taxa
  tree_colors.tsv       Higher Taxonomy -> color (Taxonomy<TAB>Color, header row)
  trees/
    <gene>.treefile          the gene tree that gets rendered (older projects
                              use <gene>.raxml.support instead - also read)
    <gene>.final            alignment used to build the tree
    <gene>.trimmed          more stringently trimmed alignment (upstream filtering)
    <gene>.aln               pre-trim/raw alignment (not used by the viewer)
```

`metadata.tsv`, `input_metadata.tsv`, and `tree_colors.tsv` load
automatically when you open the project - there's no separate colors-import
step. Colors in `tree_colors.tsv` can be a hex code or any matplotlib/CSS4
named color (e.g. `steelblue`); each name is resolved to its hex value up
front, and an unrecognized name is skipped (with a console warning) rather
than breaking the render.

Tip names in the tree file itself resolve to a taxon one of three ways:

- an exact match against `metadata.tsv`'s `Unique ID` - a taxon already in
  the database (one sequence per gene, no suffix);
- `<Unique ID>..p<N>` - the paralog-numbering convention (note the literal
  `p` - a bare `..N` with no `p` is a malformed/legacy variant and isn't
  matched); or
- `<Unique ID>_<N>_<method>_q<tier><n|c>` - the HMM/SBH/BBH hit-naming
  convention (candidate taxa can have several hits per gene, e.g.
  `Barthesp_10422_HMM_q1n`). Quality tier `1` (`_q1n`/`_q1c`) - the
  search's best guess at a true ortholog for that taxon - renders **bold**;
  see "Automatic tagging" below for how the tier number also drives that
  tip's default ortholog/paralog checkmark.

Either suffix form resolves against `metadata.tsv` or `input_metadata.tsv`.

None of these three cases display that raw tip name as-is - the tree (and
the alignment panel's name pane) instead show a label built from it,
matching what PhyloFisher's own `forest.py` builds for its SVG export:

- bare Unique ID (`forest.py`'s `ortho_from_meta()`) -
  `<Long Name>_<coverage>@<Unique ID>`, e.g.
  `Pedospumella elongata_1.0@Pedoelon` - shown in black, with the usual
  taxonomy-color background when one applies;
- a paralog (`forest.py`'s `para_from_meta()`) -
  `<Long Name>_<coverage>@<Unique ID>..p<N>` - note the `..p<N>` suffix is
  still part of what follows the `@`, e.g.
  `Pelagococcus subviridis_0.94@Pelasubv..p51007`. Shown in **blue** with
  **no** background color, regardless of what `tree_colors.tsv` would
  otherwise say for that taxon - matching `forest.py`'s own styling for
  this case;
- a candidate hit for a newly-added taxon (`forest.py`'s `org_in_add()`) -
  `<Long Name>_<method>_q<tier><n|c>_<coverage>@<Unique ID>` - note only
  the *bare* Unique ID follows the `@` here (the hit's own numeric id, the
  `<N>` in the raw tip name, is dropped), e.g.
  `Microcorycia sp._SBH_q1n_0.83@MicrTL01`. Shown like any other tip
  (black, normal taxonomy-color background if any applies - candidates
  usually have none, see "Color comes from..." below) - still **bold** at
  quality tier `1`, same as the raw tip name would be.

In every case the number just before the `@` is that specific sequence's
coverage in `.trimmed` - its non-gap length there divided by `.trimmed`'s
own width, rounded to 2 decimals (e.g. `0.88` for 88%); a paralog or a
candidate hit's coverage is that specific copy's own entry in `.trimmed`
(each has its own row there), not the taxon's bare-ID entry. This is a
display label only, built by this app after loading a gene, not something
read from or written into the tree file - the tip's underlying identity
(for tagging, CSV export, suspicious-clade detection, and matching rows to
the alignment panel) is always the raw tip name. `.trimmed` itself is never
rendered by this app - reading it is solely how this coverage number gets
computed.

Color comes from a two-hop join: tip -> `Unique ID` -> `Higher Taxonomy` ->
`tree_colors.tsv`. Candidate taxa often have a tentative, asterisked
placement (e.g. `Rhizaria*`) with no assigned color yet - those tips just
render uncolored until `tree_colors.tsv` is updated. Hover any tip for its
full name and taxonomy.

**Next/Previous tree** steps through every gene in `trees/` that has a
`.treefile` (or, in older projects, `.raxml.support`) file - genes with only
alignments so far are skipped - see "Automatic tagging" below for what
happens to the current gene's decisions when you do. The gene picker
between them jumps straight to any gene instead of stepping one at a time -
each entry is marked ☑ if that gene already has saved (Parsed) decisions,
☐ otherwise, so it also doubles as a quick view of how much of the project
has been worked through.

### Automatic tagging

Every tip that resolves gets its ortholog (`o`) / paralog (`p`) checkmark
and class set automatically as soon as a gene loads, from the tip name plus
`metadata.tsv`/`input_metadata.tsv`, matching what `forest.py`'s own
`format_leaves()` (`phylofisher/forest.py:303-374`) would produce for this
same tree:

- `<Unique ID>..p<N>` - a paralog already in the database - is always `p`;
- a bare Unique ID - an ortholog already in the database - is always `o`;
- `<Unique ID>_<N>_<method>_q<tier><n|c>` - a hit for a new/candidate
  addition - is `o` at quality tier `1` (the same tips shown bold - see
  above) and `p` at any lower tier (`q2`, `q3`, ...). This is simpler than
  `forest.py`'s own rule for this branch (which instead consults a
  separately-computed "best candidate per taxon" set this app doesn't
  have) - going by the tier number alone is what the tip name itself can
  tell us.

There's only ever one live, always-editable set of checkmarks - change or
clear any of them by hand any time, no matter how they got their current
value. The first time a gene is ever visited, computing this starting
point needs `.trimmed` (the same file the coverage numbers above come
from), so a tip missing there, or with no metadata match, is simply left
unset; that answer is then saved as the gene's **Unparsed** baseline - as
rows in the database's own `tagging` table, `kind = 'unparsed'` (see
"Project databases" below) - so every visit after the first reads it
straight back instead of recomputing it, noticeably faster, since
it no longer has to wait on `.trimmed` at all. A saved record's "taxon" is
always the raw tip name from the tree file, never the display label above
- that label can lose information a raw tip name doesn't (an addition's
numeric hit id, for one), so it isn't always reversible back to one.

**Next/Previous tree**, the gene picker, and **Open project** each save
the current checkmarks - whatever they are at that moment - as that gene's
**Parsed** decisions before actually navigating away, so decisions are
never lost just by moving on to the next gene. Warns before overwriting
Parsed decisions that already exist there from an earlier visit; declining
cancels the navigation, leaving the current gene exactly as it was so you
can reconsider. A gene that's only partly tagged still gets whatever's
been decided so far saved, silently skipped only if nothing has been
decided at all. Concretely, "saved as that gene's Parsed decisions" means
written as rows in the database's own `tagging` table (`kind = 'parsed'`;
the Unparsed baseline is `kind = 'unparsed'` in the same table) - see
"Project databases" below. No sidecar files at all; the one `.sqlite`
file is everything.

**Unparsed / Parsed** load a record into the checkmarks - they aren't two
separate states to switch between, just two starting points, and either
stays exactly as editable as the other afterward. **Unparsed** (re)loads
the auto-tagger's original answer; **Parsed** loads whatever was last
saved as this gene's Parsed decisions - disabled until one actually
exists. A gene opens on **Parsed** if it already has saved Parsed
decisions (so its decisions keep being refined across visits, or even
across sessions, instead of starting over from the auto-tagged baseline
every time you come back to it) and on **Unparsed** otherwise. Either
button discards whatever the checkmarks currently show in favor of that
record's answer, so save first (Next/Previous tree, or just navigate away
some other way) if there's anything you don't want to lose before loading
the other one.

### Concat Select mode

Marks which of a gene's tips - always tips resolving to the **same
taxon** (the same `metadata.tsv`/`input_metadata.tsv` Unique ID, e.g.
several fragmentary `_HMM_q1n`/`_SBH_q2c`/... hits for one newly-added
taxon, or an established taxon's own tips) - are meant to be collapsed
into one composite sequence for that taxon, and whether that eventual
sequence is destined to land as the ortholog (`o`) or a paralog (`p`)
entry in the main PhyloFisher database. Grouping tips (and which slot a
group is destined for) is the only thing that's ever saved - a group's
merged sequence can be computed and previewed (see "Merged-sequence
preview" below), but nothing merged is ever written or exported
anywhere.

Toggle **Concat Select** (or Tree menu -> Concat Select Mode,
<kbd>Cmd/Ctrl+G</kbd>), then click tips to build up a group: the first
click opens a new group (defaulting to `o` - most groups stand in for a
newly-added taxon's first-ever ortholog); every further click on a tip
of the *same* taxon adds it to that open group; a click on a tip of a
*different* taxon doesn't get rejected - it closes the open group and
starts a fresh one seeded by that tip instead. Every tip that isn't
eligible for whichever group is currently open (wrong taxon, or no
resolvable taxon at all) dims, so a mismatched click isn't the obvious
next thing to try. Clicking an already-grouped tip again pulls it back
out of its group. A gene can have several groups at once (each gets its
own highlight color), one per taxon being merged.

A tip's own ortholog/paralog/delete checkmark stops applying the moment
it joins a group - its own boxes disappear entirely, since its sequence
is now meant to be represented by the group's (eventually) merged output
rather than by itself standing alone (the tip's own colored outline box
still shows which group it's in, and its tooltip names the group's
current o/p destination in words). Pulling a tip back out of its group
restores its own ortholog/paralog/delete checkmark to normal (unset).

A group's o/p destination itself is set from **one place**, not repeated
per tip: a small bar under the toolbar (`#concat-groups-panel`) lists
every one of the current gene's groups - its highlight color, taxon, tip
count, and an **o/p** toggle - so there's exactly one control per group
to check or change, regardless of how many tips it has. It shows up any
time the current gene has at least one group, whether or not Concat
Select mode is actually on. Groups (tips, membership, and each group's
o/p destination) are saved immediately, per gene, into the project's own
`concat_groups` table (see "Project
databases" below) - nothing is lost by navigating to another gene or
closing the app.

#### Merged-sequence preview

Each group's row in `#concat-groups-panel` has its own **Preview**
button, which computes that group's merged/chimeric sequence and shows it
as its own small alignment in a modal: one row per member tip (in the
order they were clicked into the group), plus a final "Merged result"
row - drawn with the same renderer the main alignment panel uses, so even
a merge spanning a huge untrimmed alignment scrolls smoothly instead of
choking. Nothing here is saved, written, or exported - it's read-only,
for checking a group's merge looks right before it's finalized some other
way.

The merge always walks the gene's **untrimmed (`.aln`) alignment**,
regardless of which source (Final/Untrimmed) the alignment panel itself
currently has toggled for viewing - trimming drops real residues
scattered throughout a sequence, not just at its edges, and a merge built
from `.final`'s already-trimmed columns would silently lose them. At each
alignment column, whichever member tip has a residue there contributes
it - members that don't overlap at all just interleave in alignment
order, with no ambiguity. When two or more members *do* have a residue at
the same column: agreeing residues pass through untouched; a genuine
disagreement is resolved by the tips' own priority order (i.e. the order
they were clicked into the group - the earliest-clicked tip wins) and
reported back as a conflict, shown as an amber outline on that column in
the "Merged result" row and listed in text underneath the alignment, so a
disagreement is never silently invisible even though it doesn't block the
preview.

### Alignment panel

When a gene has a `<gene>.final` file, its alignment renders in its own
scrollable panel to the right of the tree, Seaview-style - amino acids
colored by [Seaview's](https://doua.prabi.fr/software/seaview) default
residue groups (gaps shown as `-`), one row per tip, with the tip's name in
its own pane to the right of the sequence, which stays visible regardless
of how far the sequence itself is scrolled. Rows always match the tree's
current top-to-bottom leaf order and the tree's current zoom level, so
rerooting (midpoint or click-to-reroot) or zooming keeps the two panels
lined up automatically. Two drag dividers adjust the layout: one between
the tree and the alignment panel, and a second, independent one between
the sequence and the names pane - drag the latter all the way over to
collapse the names pane down to nothing (its divider stays put, so it's
never lost - drag it back out to bring the names pane back), or out past
the longest name if you'd rather it have some breathing room; the sequence
pane grows or shrinks to absorb whatever it doesn't use, same as the tree
pane does with the first divider. The tree and alignment panels otherwise
each scroll horizontally on their own, while the page scrolls both
vertically together, which is what keeps rows lined up without any
scroll-sync code. Toggle the whole panel with the **Alignment** checkbox -
the tree pane reclaims the freed width when it's off.

A ruler above the sequences numbers every 10th column, 1-based - the same
convention used when citing an alignment position - plus two more ticks, in
green, that always mark the exact lowest and highest column currently
scrolled into view. Unlike the every-10th ruler, those two follow your
actual scroll position (and the pane's width, if you resize it), so you
always know precisely what range you're looking at even between two fixed
ticks. The whole ruler stays in view as you scroll down a tall tree - a
sticky row of its own, positioned right under the toolbar - rather than
scrolling away with the rest of the alignment, while still tracking the
sequence's own horizontal scroll in lockstep underneath it.

**Final / Untrimmed** switches which file backs the panel: `<gene>.final`
(the alignment used to build the tree, the default) or `<gene>.aln` (the
pre-trim alignment). The choice is a standing preference, carried over as
you navigate genes. `<gene>.trimmed` is never an option here and never
rendered - see above, it only ever matters as the source of the coverage
percentage in some tip names.

### Suspicious clades

Ported from PhyloFisher's own
[`forest.py`](https://github.com/TheBrownLab/PhyloFisher) (`suspicious_clades()`,
`phylofisher/forest.py:72-103`): a clade is flagged when its defining
branch has ≥70 support, its leaves are fewer than half the tree ("less
than half of all organisms"), it has more than one leaf, and - the actual
red flag - its tips resolve to **more than one** Higher Taxonomy, meaning
a well-supported clade mixes taxa that shouldn't be together (contamination,
HGT, or a misplaced sequence are the usual explanations). Computed
automatically on every gene, on a midpoint-rooted copy internally so the
result doesn't change no matter how you reroot the tree on screen. Flagged
rows get a translucent gray band with a dashed outline, starting halfway
along the branch leading into the clade (not the edge of the tree), and a
large ⚠ right on the branching node itself (hover either for which groups
are mixed) - both re-anchor to the clade's actual position after
rerooting, since it's the same set of tips either way. The gene's status
line shows a count.

### Project databases (`.sqlite`/`.sqlite3`/`.db`)

The single-file, writable format every project is opened from - see
"Project databases" above for the general shape. ParaSorter opens it
directly via Node's built-in `node:sqlite` ([sqlite-backend.js](sqlite-backend.js),
[preload.js](preload.js), [js/project-source.js](js/project-source.js)).
There's no archive step anywhere in this path and no bundled converter in
this app - the intent is that whatever pipeline builds a project (e.g. a
cluster-side sgt_constructor/PhyloFisher run) writes it directly into this
format from the start. This section is that schema.

**`files`** - required, produced by whatever builds the project. One row
per file the layout documented above has, keyed by that same relative
path:

```sql
CREATE TABLE files (
  path    TEXT PRIMARY KEY,  -- e.g. 'metadata.tsv', 'trees/<gene>.treefile', 'trees/<gene>.final'
  content BLOB NOT NULL      -- the file's UTF-8 text, gzip-compressed
);
```

`content` is **gzip-compressed** (standard RFC 1952 gzip - Python's
stdlib `gzip.compress()`, Node's `zlib.gzipSync()`, or any other
implementation of the same container format all produce/read the same
bytes), not plain text - SQLite itself doesn't compress `TEXT`/`BLOB`
columns, and this project's `.aln` files (the pre-trim/raw alignments,
only used when a gene's alignment source is switched to **Untrimmed**)
are highly repetitive sequence text that can individually run into the
hundreds of MB uncompressed - gzip is what keeps the whole database close
to the underlying text's own compressed size instead of many times
larger. One `INSERT INTO files VALUES (<path relative to the project
root>, <gzip-compressed bytes of the file's own UTF-8 text>)` per file is
all that's needed - every relative path, extension, and fallback
(`.raxml.support` alongside `.treefile`, etc.) documented under "Project
databases" above applies exactly the same way here.
[sqlite-backend.js](sqlite-backend.js)'s own `filesWrite()` is the
reference implementation of this (not used by ParaSorter itself, which
never writes to `files` - only there so the compression format is
implemented in exactly one place, alongside the `filesRead()` that
decompresses it). ParaSorter's own gene-listing/parsing code
([js/project.js](js/project.js)) never sees any of this - it doesn't know
or care that a project's answers happened to come from decompressing a
BLOB.

**`tagging`** - not required from whatever builds the project. ParaSorter
creates it itself (`CREATE TABLE IF NOT EXISTS`) the first time it opens a
database that doesn't have one yet, and is the only thing that ever writes
to it - this is where **Unparsed**/**Parsed** decisions actually live (see
"Automatic tagging" above):

```sql
CREATE TABLE tagging (
  gene_id TEXT NOT NULL,
  kind    TEXT NOT NULL CHECK (kind IN ('unparsed', 'parsed')),
  tip     TEXT NOT NULL,                          -- raw tip name
  class   TEXT NOT NULL DEFAULT '',                -- Higher Taxonomy
  mode    TEXT NOT NULL CHECK (mode IN ('o', 'p', 'd')),
  PRIMARY KEY (gene_id, kind, tip)
);
```

One row per tagged tip, `kind = 'unparsed'` or `'parsed'` for the two
baselines described above. Something on the cluster reading these back
afterward can just query this table directly (`SELECT tip, class, mode
FROM tagging WHERE gene_id = ? AND kind = 'parsed'`) - there's no separate
export step from ParaSorter's side.

**`concat_groups`** - not required from whatever builds the project.
ParaSorter creates it itself (`CREATE TABLE IF NOT EXISTS`), same as
`tagging`, and is the only thing that ever writes to it - this is where
**Concat Select mode**'s groups actually live (see "Concat Select mode"
above):

```sql
CREATE TABLE concat_groups (
  gene_id  TEXT NOT NULL,
  tip      TEXT NOT NULL,                                  -- raw tip name
  group_id INTEGER NOT NULL,                                -- unique within a gene, not across the project
  mode     TEXT NOT NULL DEFAULT 'o' CHECK (mode IN ('o', 'p')),  -- the GROUP's destined slot - same value on every row sharing a group_id
  PRIMARY KEY (gene_id, tip)
);
```

One row per grouped tip - rows sharing a `(gene_id, group_id)` are the
tips marked to collapse together, always tips resolving to the same
taxon (ParaSorter enforces this when a group is built; nothing re-checks
it when reading this table back). `mode` is which slot the group's
eventual merged sequence is destined for ('o'rtholog or 'p'aralog) - a
property of the group, not of any individual tip, so every row sharing a
`group_id` always carries the same value. There's only ever one live
record per gene, unlike `tagging`'s unparsed/parsed pair. `mode` was
added after this table's initial introduction - ParaSorter upgrades an
existing `concat_groups` table missing the column the next time it opens
that database (`ALTER TABLE ... ADD COLUMN`), defaulting any rows
written before then to `'o'`. Nothing downstream reads this table yet.
ParaSorter can compute and preview a group's merged/chimeric sequence
in-app from it (see "Merged-sequence preview" above), but that's still
read-only - no merged sequence is written or exported anywhere in this
app yet.

## Setup

```bash
npm install
npm start
```

## Try it

```bash
npm start
```
Then **Open project** → [examples/sgt_constructor_out_Jul.27.2026-local.sqlite](examples/sgt_constructor_out_Jul.27.2026-local.sqlite).
Its metadata and colors load automatically, read straight out of the database.

## Building distributables

Same as ParaSorter, via [electron-builder](https://www.electron.build/):

```bash
npm run dist       # all platforms
npm run dist-mac
npm run dist-win
npm run dist-lin
```

## Project structure

```
main.js         Electron main process (file dialogs, menu, about window)
preload.js      Context bridge for the main window - wraps sqlite-backend.js as window.sqliteApi
sqlite-backend.js  .sqlite project database backend (node:sqlite) - plain CommonJS, Electron-free, so it's testable standalone
js/
  menu.js             Application menu (File/Edit/Tree/View/Help)
  newick-parser.js     Newick/NEXUS -> nested tree structure
  tree-model.js        Unrooted graph, rerootOnEdge, midpointRoot
  tree-layout.js        Rectangular layout (phylogram/cladogram)
  color-tsv.js          Color parsing: hex/matplotlib names -> hex
  project-source.js      Async read interface (exists/readFile/readdir) project.js/scripts.js use - backed by window.sqliteApi
  project.js            Project metadata parsing, tip resolution, gene listing
  suspicious-clades.js   Ports forest.py's suspicious_clades(): mixed-taxonomy clade detection
  tree-renderer.js      SVG rendering (Snap.svg) + o/p/d TypeSelector markers
  alignment.js           FASTA parsing + Seaview-style residue coloring
  alignment-renderer.js  Canvas rendering of the alignment panel, row-synced to the tree
  scripts.js            App glue: open/save, find bar, zoom, rooting UI, project navigation
css/styles.css   Styles
```
