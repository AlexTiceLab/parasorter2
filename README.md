# ParaSorter

ParaSorter is a desktop app (Mac, Windows and Linux) for looking through
gene trees one at a time and deciding which sequences to keep. For each
gene you mark every sequence as an **ortholog** (keep it), a **paralog**
(keep it, but as an extra copy), or **delete** (drop it). ParaSorter saves
your choices as you go.

It is built to work with projects from
[PhyloFisher](https://thebrownlab.github.io/phylofisher-pages/), and it can
also open any single tree file on its own.

This is a new version of the original
[ParaSorter](https://github.com/AlexTiceLab/parasorter). The tagging works
the same way. What's new is that ParaSorter now draws trees itself instead
of loading pre-made images, and it adds rerooting, an alignment viewer,
automatic pre-tagging and more.

## Download

Get the latest version from the
[Releases page](https://github.com/AlexTiceLab/parasorter2/releases).

| Platform | Download |
| --- | --- |
| Mac with Apple Silicon (M1 and later) | `ParaSorter-v<version>-arm64.dmg` |
| Mac with Intel | `ParaSorter-v<version>-x64.dmg` |
| Windows | `ParaSorter-Setup-v<version>.exe` |
| Ubuntu, Debian, Mint, Pop!_OS | `parasorter_v<version>_amd64.deb` |
| Fedora, RHEL, Rocky, AlmaLinux, openSUSE | `parasorter-v<version>.x86_64.rpm` |
| Other Linux (64-bit Intel/AMD) | `ParaSorter-v<version>.AppImage` |

Not sure which Mac you have? Open the Apple menu → About This Mac and look at **Chip**
(Apple M-something) or **Processor** (Intel).

#### Linux

**.deb:** install it with `sudo apt install ./parasorter_v<version>_amd64.deb`.
ParaSorter then appears in your applications menu, and `parasorter` starts
it from a terminal.

**.rpm:** install it with `sudo dnf install ./parasorter-v<version>.x86_64.rpm`
(or `sudo zypper install` on openSUSE). It adds the same menu entry and
`parasorter` command as the .deb.

**AppImage:** make it executable, then run it:

```
chmod +x ParaSorter-v<version>.AppImage
./ParaSorter-v<version>.AppImage
```

If the AppImage won't start:

- **"The SUID sandbox helper binary was found, but is not configured
  correctly"** (common on Ubuntu 24.04 and later): run it with
  `--no-sandbox`, or use the .deb instead, which sets this up for you.
- **"AppImages require FUSE to run"** or a `libfuse.so.2` error: run it with
  `--appimage-extract-and-run`, or install FUSE 2 (`sudo apt install
  libfuse2t64` on Ubuntu 24.04 and later, `libfuse2` on older versions).

## Getting started

When ParaSorter opens, it asks you to pick one of two modes. To switch
modes later, quit and reopen the app.

- **Within PhyloFisher** is the full experience. Click **Open project** and
  choose a PhyloFisher project file (`.sqlite`). You get every gene in the
  project, colors by taxonomy, readable sequence names, automatic
  pre-tagging, and saving.
- **Outside PhyloFisher** is a simple viewer. Use **Load tree** to open a
  tree file (Newick or NEXUS). You can then use **Load alignment** to show a
  matching alignment file (FASTA) beside it. Colors, the taxonomy panel,
  tagging and merging aren't available here because there's no project to
  get that information from or save it to. Everything else works the same.
  - To remove sequences, click the **d** box next to each one (its name
    gets crossed out), then click **Delete marked**. They're removed from
    both the tree and the alignment, and the branches they leave behind
    are joined up. Use **Save tree** (Newick, saved as currently rooted)
    and **Save alignment** (FASTA) to write the results. Both suggest a
    new `.pruned` file next to the original, so your original files stay
    as they were.

To try it out, choose **Within PhyloFisher**, click **Open project**, and
open the example file
[examples/sgt_constructor_out_Jul.27.2026-local.sqlite](examples/sgt_constructor_out_Jul.27.2026-local.sqlite).

## Working through a project

### Moving between genes

- **Next tree** and **Previous tree** step through the project's genes one at a
  time.
- The gene list between those buttons jumps straight to any gene. A ☑
  marks a gene you've already saved decisions for, and ☐ marks one you
  haven't. This lets you see how far through the project you are.

### Reading the tree

- **Colors** show each sequence's taxonomic group, based on the project's
  color list. When every sequence in a clade belongs to the same group, the
  whole clade is colored. Newly added taxa may not have a color yet.
- **Names** are shown in a readable form, such as
  `Pedospumella elongata_1.0@Pedoelon`. The number before the `@` is how
  much of the alignment that sequence covers (1.0 means 100%).
  - **Bold** names are a new taxon's best match for this gene.
  - **Blue** names with no background color are paralogs that are already
    in the database.
- **Hover** over any name to see its full name and taxonomy.
- The **taxonomy panel** next to the tree lists each sequence's higher and
  lower taxonomy, lined up row by row with the tree.

### Tagging sequences

Each sequence has three checkboxes: **o** (ortholog), **p** (paralog) and
**d** (delete).

#### Automatic tagging

The first time you open a gene, ParaSorter fills in the checkboxes for you,
using the same rules PhyloFisher uses:

- Sequences already in the database as orthologs are marked **o**.
- Sequences already in the database as paralogs are marked **p**.
- For a newly added taxon, its best match (the bold names) is marked **o**
  and any other matches are marked **p**.

These are only starting points. You can change any checkbox at any time.

#### Saving

Your decisions are saved automatically when you move to another gene,
whether you use Next tree, Previous tree, the gene list or open a different project.
If the gene already has saved decisions, ParaSorter asks before replacing
them. Click Cancel to stay where you are. Everything is saved into the
project file itself, so there are no extra files to keep track of.

#### Marking a tree complete

Each gene is in one of three states, shown in the gene list:

- ☐ **Unparsed**: you haven't saved any decisions for it yet.
- ◐ **Parsed, incomplete**: decisions are saved, but you haven't marked it done.
- ☑ **Parsed, complete**: you've marked it done with **Mark complete**.

**Mark complete** saves the current gene's decisions and marks it done.
**Next tree** skips completed genes and goes to the next unparsed or
incomplete one, and opening a project starts at the first gene that
isn't complete. To revisit a completed gene, use **Previous tree** or the
gene list. Click **✓ Complete** to mark it incomplete again.

#### Unparsed and Parsed

These two buttons reload a set of checkmarks:

- **Unparsed** brings back ParaSorter's automatic tagging.
- **Parsed** brings back the decisions you last saved for this gene.

When you return to a gene you've already worked on, it opens with your
saved (Parsed) decisions, so you can carry on where you left off. Either
button replaces whatever is currently checked, so move to another gene
first if you want to keep your current changes.

#### Warnings

- **Multiple orthologs**: a banner appears if you've marked more than one
  sequence from the same taxon as **o**. Each taxon should have only one
  ortholog per gene, so one of them probably belongs under **p**. The
  banner disappears as soon as that's fixed.
- **Suspicious clades**: ParaSorter flags well-supported clades that mix
  different taxonomic groups. These can point to contamination, horizontal
  gene transfer or a misplaced sequence. Flagged clades get a shaded,
  dashed outline and a ⚠ symbol. Hover over either one to see which groups
  are mixed. The count appears in the status line. This uses the same rules
  as PhyloFisher, and the result stays the same however you root the tree.

### Merging sequences

Sometimes a new taxon has several partial sequences for one gene that
really belong together as one sequence. **Select Leaves for
Concatenation** lets you mark which ones to combine.

1. Turn on **Select Leaves for Concatenation** (or press <kbd>Cmd/Ctrl+G</kbd>).
2. Click the sequences to group. They must all come from the same taxon.
   Sequences that can't join the current group are dimmed. Clicking a
   sequence from a different taxon starts a new group.
3. Click a grouped sequence again to remove it from its group.

A bar under the toolbar lists each group. For each one you can:

- set whether the combined sequence should be an **o**rtholog or a
  **p**aralog
- click **Preview** to see the combined sequence lined up against the
  sequences it came from. Wherever those sequences disagree, the sequence
  you clicked first is used, and the spot is highlighted in amber.

Groups are saved straight away. ParaSorter only records which sequences
belong together. It doesn't write out the combined sequence anywhere.

### Changing the tree's root

- **Root at Midpoint** roots the tree at its midpoint
  (<kbd>Cmd/Ctrl+Shift+M</kbd>).
- **Reroot on Branch** lets you click any branch to root the tree there
  (<kbd>Cmd/Ctrl+R</kbd>).

### Arranging the tree

- **Sort Ascending** and **Sort Descending** reorder the branches so the
  smallest (or largest) clades come first. Click the active button again to
  go back to the original order.
- **Collapse a clade**: click a node to fold everything below it into one
  row. Click the collapsed row to open it again, or use **Expand All**
  (<kbd>Cmd/Ctrl+Shift+X</kbd>) to open every collapsed clade.
- **Rotate a node**: Shift+click a node to swap the order of the branches
  below it (click the root's node to rotate the root). Shift+click it again
  to undo. Rotations stay in place when you sort, reroot or collapse.
- **Branch lengths**: when this is on, branches are drawn to scale. When
  it's off, every branch is drawn the same length, which can make the
  shape of the tree easier to read.
- **Zoom** with the slider, by pinching, or with Ctrl+scroll over the tree.
- **Find**: type in the search bar (<kbd>Cmd/Ctrl+F</kbd>) to highlight
  matching names.

### Alignment viewer

When a gene has an alignment, it appears to the right of the tree with one
row per sequence. The rows always follow the tree's order, so they stay
lined up when you reroot, reorder or zoom.

- Amino acids are colored the same way as in
  [Seaview](https://doua.prabi.fr/software/seaview).
- **Final** shows the alignment the tree was built from. **Untrimmed**
  shows the original alignment before trimming. Your choice stays the same
  as you move between genes.
- The ruler above the alignment numbers every 10th position. The two green
  marks show exactly which positions are on screen right now.
- Drag the dividers to resize the tree, the taxonomy panel, the alignment
  and the names column.
- Untick **Alignment** to hide the viewer and give the tree more room.

### Saving a picture of the tree

- **Export as PDF** (<kbd>Cmd/Ctrl+E</kbd>) saves the whole tree as a PDF.
- **Print Screen** (<kbd>Cmd/Ctrl+Shift+E</kbd>) saves just what's
  visible in the window as a PDF. You can choose whether to include the
  taxonomy panel and the alignment.

### Dark mode

ParaSorter follows your computer's light or dark setting, and remembers
your choice if you change it with the toggle. Taxonomy colors and amino
acid colors stay the same in both modes, because they carry meaning.

### Keyboard shortcuts

**Help → Keyboard Shortcuts** (<kbd>Cmd/Ctrl+/</kbd>) shows this list
inside the app. Press <kbd>Esc</kbd> to close it, or any other dialog.

| Action | Shortcut |
| --- | --- |
| Open a project | <kbd>Cmd/Ctrl+O</kbd> |
| Export as PDF | <kbd>Cmd/Ctrl+E</kbd> |
| Print Screen to PDF | <kbd>Cmd/Ctrl+Shift+E</kbd> |
| Find in tree | <kbd>Cmd/Ctrl+F</kbd> |
| Next / previous match (in the search bar) | <kbd>Enter</kbd> / <kbd>Shift+Enter</kbd> |
| Clear the search bar | <kbd>Esc</kbd> |
| Root at Midpoint | <kbd>Cmd/Ctrl+Shift+M</kbd> |
| Reroot on Branch (then click a branch) | <kbd>Cmd/Ctrl+R</kbd> |
| Select Leaves for Concatenation | <kbd>Cmd/Ctrl+G</kbd> |
| Expand All collapsed clades | <kbd>Cmd/Ctrl+Shift+X</kbd> |
| Toggle full screen | <kbd>Ctrl+Cmd+F</kbd> (Mac), <kbd>F11</kbd> (Windows/Linux) |
| Reload | <kbd>Cmd/Ctrl+Alt+R</kbd> |
| Toggle developer tools | <kbd>Alt+Cmd+I</kbd> (Mac), <kbd>Ctrl+Shift+I</kbd> (Windows/Linux) |
| Show the shortcuts list | <kbd>Cmd/Ctrl+/</kbd> |

| Action | Mouse |
| --- | --- |
| Collapse a clade | Click its node |
| Expand a collapsed clade | Click the collapsed row |
| Rotate a node | <kbd>Shift</kbd>+click its node |
| Rotate the root | Click the root's node |
| Reroot (in Reroot on Branch mode) | Click a branch |
| Zoom the tree | <kbd>Cmd/Ctrl</kbd>+scroll, or pinch |
| Resize panes | Drag the dividers |
| See a sequence's full name and taxonomy | Hover over its name |

## Preparing your own project

ParaSorter opens PhyloFisher project files (`.sqlite`) that contain:

- `metadata.tsv`: information about taxa already in the database
- `input_metadata.tsv`: information about newly added taxa
- `tree_colors.tsv`: a color for each taxonomic group. Colors can be hex
  codes (`#4682b4`) or names (`steelblue`).
- a tree and alignments for each gene

If you're building these files yourself, or want to read ParaSorter's saved
decisions from your own scripts, see
[docs/PROJECT_FORMAT.md](docs/PROJECT_FORMAT.md) for the full details.

## For developers

To run ParaSorter from source, you'll need [Node.js](https://nodejs.org/):

```bash
npm install
npm start
```

Build installers with
[electron-builder](https://www.electron.build/):

```bash
npm run dist       # all platforms
npm run dist-mac
npm run dist-win
npm run dist-lin
```

The project file format and an overview of the source code are in
[docs/PROJECT_FORMAT.md](docs/PROJECT_FORMAT.md).
