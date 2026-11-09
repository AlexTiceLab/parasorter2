# ParaSorter project file format (for developers)

This document is for people building tools or pipelines that write
ParaSorter project files, or that read the decisions ParaSorter saves. If
you just want to use the app, see the [README](../README.md).

## Overview

A project is a single SQLite file (`.sqlite`/`.sqlite3`/`.db`), read *and
written* by ParaSorter directly via Node's built-in `node:sqlite`
([sqlite-backend.js](../sqlite-backend.js), [preload.js](../preload.js),
[js/project-source.js](../js/project-source.js)). See
[examples/sgt_constructor_out_Jul.27.2026-local.sqlite](../examples/sgt_constructor_out_Jul.27.2026-local.sqlite)
for a real one.
There's no archive step anywhere in this path and no bundled converter in
this app - the intent is that whatever pipeline builds a project (e.g. a
cluster-side sgt_constructor/PhyloFisher run) writes it directly into this
format from the start. This document is that schema.

## Tables

**`files`** - required, produced by whatever builds the project. One row
per file in the layout documented below, keyed by that same relative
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
(`.raxml.support` alongside `.treefile`, etc.) documented below applies exactly the same way here.
[sqlite-backend.js](../sqlite-backend.js)'s own `filesWrite()` is the
reference implementation of this (not used by ParaSorter itself, which
never writes to `files` - only there so the compression format is
implemented in exactly one place, alongside the `filesRead()` that
decompresses it). ParaSorter's own gene-listing/parsing code
([js/project.js](../js/project.js)) never sees any of this - it doesn't know
or care that a project's answers happened to come from decompressing a
BLOB.

**`tagging`** - not required from whatever builds the project. ParaSorter
creates it itself (`CREATE TABLE IF NOT EXISTS`) the first time it opens a
database that doesn't have one yet, and is the only thing that ever writes
to it - this is where **Unparsed**/**Parsed** decisions actually live (see
"Automatic tagging" in the README):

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
baselines (see "Automatic tagging" in the README). Something on the cluster reading these back
afterward can just query this table directly (`SELECT tip, class, mode
FROM tagging WHERE gene_id = ? AND kind = 'parsed'`) - there's no separate
export step from ParaSorter's side.

**`completed_genes`** - not required from whatever builds the project.
ParaSorter creates it itself (`CREATE TABLE IF NOT EXISTS`), same as
`tagging`, and writes it when the user clicks **Mark complete** (or
un-marks a gene):

```sql
CREATE TABLE completed_genes (
  gene_id TEXT NOT NULL PRIMARY KEY
);
```

One row per gene the user has marked complete. A gene with `'parsed'`
rows in `tagging` but no row here is parsed but incomplete; a gene with
no `'parsed'` rows is unparsed.

**`concat_groups`** - not required from whatever builds the project.
ParaSorter creates it itself (`CREATE TABLE IF NOT EXISTS`), same as
`tagging`, and is the only thing that ever writes to it - this is where
**Concat Select mode**'s groups actually live (see "Merging sequences" in
the README):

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
written before then to `'o'`.

**`concat_sequences`** - not required from whatever builds the project.
ParaSorter creates it itself and rewrites a gene's rows every time that
gene's `concat_groups` change (and again whenever a gene with groups is
opened, to backfill older projects):

```sql
CREATE TABLE concat_sequences (
  gene_id  TEXT NOT NULL,
  group_id INTEGER NOT NULL,  -- matches concat_groups.group_id
  tips     TEXT NOT NULL,     -- the member tips merged, newline-joined, in priority order
  sequence TEXT NOT NULL,     -- the merged sequence, ungapped
  PRIMARY KEY (gene_id, group_id)
);
```

`sequence` is exactly what the **Preview** button shows as "Merged
result" (js/alignment.js's `mergeGroupSequence`, run against the gene's
untrimmed `.aln` alignment), with gaps removed. A group whose merge can't
be computed (the gene has no `.aln`, or a member tip is missing from it)
has no row. Because the write is asynchronous, a reader should treat a
row as stale if its `tips` no longer matches that group's rows in
`concat_groups` (in `rowid` order). PhyloFisher's
`parasorter_compat.py to_tsv` reads this table to add the merged
sequences to the database.

**`concat_residue_choices`** - not required from whatever builds the
project. ParaSorter creates it itself and rewrites a gene's rows
alongside `concat_groups`:

```sql
CREATE TABLE concat_residue_choices (
  gene_id  TEXT NOT NULL,
  group_id INTEGER NOT NULL,  -- matches concat_groups.group_id
  col      INTEGER NOT NULL,  -- 0-based column in the gene's untrimmed .aln
  residue  TEXT NOT NULL,     -- the residue the user picked (may be 'X')
  PRIMARY KEY (gene_id, group_id, col)
);
```

Residues picked by hand in the **Preview** dialog for conflict columns
(where a group's members disagree). Each one replaces the automatic pick
at that column, and `concat_sequences.sequence` already includes it. A
choice at a column that is no longer a conflict (for example, after the
group's members change) is ignored.


## Expected file layout inside the `files` table

```
metadata.tsv         Unique ID -> info for taxa already in the database
input_metadata.tsv   Unique ID -> info for new/candidate taxa
tree_colors.tsv      Higher Taxonomy -> color (Taxonomy<TAB>Color, header row)
trees/
  <gene>.treefile    the gene tree that gets rendered (older projects
                     use <gene>.raxml.support instead - also read)
  <gene>.final       alignment used to build the tree
  <gene>.trimmed     more stringently trimmed alignment (used only to compute coverage)
  <gene>.aln         pre-trim/raw alignment (shown when "Untrimmed" is selected)
```

## Tip-name conventions

- `<Unique ID>` - a taxon already in the database; tagged ortholog (`o`) by default.
- `<Unique ID>..p<N>` - a paralog already in the database; tagged paralog (`p`).
  A bare `..N` without the `p` is not recognized.
- `<Unique ID>_<N>_<method>_q<tier><n|c>` - a candidate hit for a newly added
  taxon (e.g. `Barthesp_10422_HMM_q1n`); tagged `o` at tier 1 and `p` otherwise.

Display labels follow PhyloFisher's `forest.py` (`ortho_from_meta()`,
`para_from_meta()`, `org_in_add()`); the coverage number before the `@` is
the sequence's non-gap length in `<gene>.trimmed` divided by that
alignment's width. Saved records always use the raw tip name, never the
display label.

## Source layout

```
main.js            Electron main process (file dialogs, menu, about window)
preload.js         Context bridge for the main window - wraps sqlite-backend.js as window.sqliteApi
sqlite-backend.js  .sqlite project database backend (node:sqlite) - plain CommonJS, Electron-free, so it's testable standalone
js/
  menu.js                Application menu (File/Edit/Tree/View/Help)
  newick-parser.js       Newick/NEXUS -> nested tree structure
  tree-model.js          Unrooted graph, rerootOnEdge, midpointRoot, clade keys
  tree-layout.js         Rectangular layout (phylogram/cladogram)
  color-tsv.js           Color parsing: hex/matplotlib names -> hex
  project-source.js      Async read interface (exists/readFile/readdir) backed by window.sqliteApi
  project.js             Project metadata parsing, tip resolution, gene listing
  suspicious-clades.js   Ports forest.py's suspicious_clades(): mixed-taxonomy clade detection
  tree-renderer.js       SVG rendering (Snap.svg) + o/p/d markers, collapsed clades
  taxonomy-renderer.js   Canvas rendering of the taxonomy panel, row-synced to the tree
  alignment.js           FASTA parsing + Seaview-style residue coloring
  alignment-renderer.js  Canvas rendering of the alignment panel, row-synced to the tree
  scripts.js             App glue: open/save, find bar, zoom, rooting UI, project navigation
css/styles.css     Styles
```
