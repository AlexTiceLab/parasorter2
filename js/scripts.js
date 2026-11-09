'use strict';

// ParaSorter: renders a Newick/NEXUS tree file directly (instead of relying
// on a pre-rendered SVG), colors it from an optional tree_colors.tsv file,
// and keeps ParaSorter's ortholog/paralog/delete tagging workflow.

// A TaggingStore reads/writes a gene's "unparsed" (auto-tagger baseline)
// and "parsed" (last-saved decisions) tip/class/mode records - the part of
// a project ParaSorter itself owns and writes, kept separate from
// ProjectSource (js/project-source.js), which is only a read-only view of
// whatever the project ships with. makeSqliteTaggingStore is the only
// backend: rows in a .sqlite project's own `tagging` table
// (js/preload.js's sqliteApi), so decisions travel inside the one file
// that goes back to the cluster - see README.md's "Project databases"
// section for the schema. Every method is synchronous (matching how
// tagging I/O has always worked here, unlike ProjectSource's async
// project-content reads) and implements the same three:
//   has(geneId, kind) -> bool
//   load(geneId, kind) -> Map<tip, {mode, klass}> | null (null = nothing saved yet)
//   save(geneId, kind, tagMap, opts) -> {ok: bool} (opts.confirmOverwrite
//     asks before replacing an existing record, same prompt Next/Previous
//     tree has always shown for "<gene>_parsed.tsv"; ok is false only if
//     the user declined that, or a write genuinely failed - but if the
//     existing record already matches tagMap exactly, both the prompt and
//     the write are skipped and this just returns {ok: true}, since there's
//     nothing to overwrite)
// kind is always the string 'unparsed' or 'parsed'.

// True iff two tagMaps (Map<tip, {mode, klass}>) represent the same set of
// decisions - same tips, same mode/klass per tip - regardless of Map
// iteration order. Used by confirmOverwrite saves to skip the "overwrite
// existing Parsed decisions?" prompt (and the write itself) when re-saving
// would be a no-op.
function tagMapsEqual(a, b) {
  if (a.size !== b.size) return false;
  var equal = true;
  a.forEach(function (val, tip) {
    var other = b.get(tip);
    if (!other || other.mode !== val.mode || (other.klass || '') !== (val.klass || '')) {
      equal = false;
    }
  });
  return equal;
}

function makeSqliteTaggingStore(dbId) {
  return {
    has: function (geneId, kind) {
      return window.sqliteApi.taggingHas(dbId, geneId, kind);
    },
    load: function (geneId, kind) {
      var rows = window.sqliteApi.taggingGet(dbId, geneId, kind);
      if (!rows || rows.length === 0) return null;
      var map = new Map();
      rows.forEach(function (r) { map.set(r.tip, {mode: r.mode, klass: r.class}); });
      return map;
    },
    save: function (geneId, kind, tagMap, opts) {
      if (opts && opts.confirmOverwrite && window.sqliteApi.taggingHas(dbId, geneId, kind)) {
        var existing = this.load(geneId, kind);
        if (existing && tagMapsEqual(existing, tagMap)) return {ok: true}; // unchanged - nothing to overwrite
        var overwrite = confirm(geneId + ' already has saved (Parsed) decisions in this project database.\n\nOverwrite them with the current decisions?');
        if (!overwrite) return {ok: false};
      }
      var rows = [];
      tagMap.forEach(function (v, tip) { rows.push({tip: tip, class: v.klass || '', mode: v.mode}); });
      try {
        window.sqliteApi.taggingSet(dbId, geneId, kind, rows);
      } catch (err) {
        alert('Could not save decisions for ' + geneId + ': ' + err.message);
        return {ok: false};
      }
      return {ok: true};
    }
  };
}

// A ConcatGroupsStore reads/writes which of a gene's same-taxon tips
// Concat Select mode has grouped for later merging - see onConcatTipClick.
// Rows in the project's own `concat_groups` table (js/preload.js's
// sqliteApi), mirroring makeSqliteTaggingStore's shape but with no
// unparsed/parsed distinction: there's only ever one live record per gene.
function makeSqliteConcatGroupsStore(dbId) {
  return {
    // [{id, tips: [tip, ...], mode: 'o'|'p'}, ...] for this gene - [] if
    // nothing's grouped yet. Every row sharing a group_id carries the same
    // mode (save() below always writes it that way), so it only needs
    // reading off whichever row is seen first for that group.
    load: function (geneId) {
      var rows = window.sqliteApi.concatGroupsGet(dbId, geneId);
      var byGroup = new Map();
      rows.forEach(function (r) {
        if (!byGroup.has(r.group_id)) byGroup.set(r.group_id, {tips: [], mode: r.mode});
        byGroup.get(r.group_id).tips.push(r.tip);
      });
      var groups = [];
      byGroup.forEach(function (g, groupId) { groups.push({id: groupId, tips: g.tips, mode: g.mode, choices: {}}); });
      // Hand-picked residues for conflict columns (see showGroupPreview),
      // {column: residue} per group.
      var byId = new Map(groups.map(function (g) { return [g.id, g]; }));
      window.sqliteApi.concatChoicesGet(dbId, geneId).forEach(function (r) {
        var g = byId.get(r.group_id);
        if (g) g.choices[r.col] = r.residue;
      });
      return groups;
    },
    // Wholesale replaces this gene's groups with `groups`
    // ([{id, tips: [...], mode: 'o'|'p'}, ...]) - same all-or-nothing
    // semantics as TaggingStore.save. No confirmOverwrite prompt (unlike
    // Parsed tagging) - there's no separate baseline a save could
    // clobber, just whatever's currently grouped.
    save: function (geneId, groups) {
      var rows = [];
      var choiceRows = [];
      groups.forEach(function (g) {
        g.tips.forEach(function (tip) { rows.push({tip: tip, group_id: g.id, mode: g.mode}); });
        Object.keys(g.choices || {}).forEach(function (col) {
          choiceRows.push({group_id: g.id, col: Number(col), residue: g.choices[col]});
        });
      });
      try {
        window.sqliteApi.concatGroupsSet(dbId, geneId, rows);
        window.sqliteApi.concatChoicesSet(dbId, geneId, choiceRows);
      } catch (err) {
        console.warn('Could not save concatenation groups for ' + geneId + ': ' + err.message);
      }
    }
  };
}

// Builds the Map<tip, {mode, klass}> a TaggingStore.save() expects out of
// the live UI state in `elements` - every tip that has a mode set, not
// necessarily all of them: a fair number legitimately never get one from
// the auto-tagger (no metadata match, or no coverage number to build a
// label from - see Project.buildGeneTagging), and "whatever's been
// decided so far" is exactly what a checkpoint save
// (autoSaveCurrentGeneDecisions, this function's only caller) should
// capture. Returns null only if NOTHING has a mode set yet - nothing
// worth saving.
function buildPartialTagMap(elements) {
  var map = new Map();
  _.each(elements, function (val, key) {
    if (!val.type_selector) return; // grouped for concat - no individual tagging state, see onConcatTipClick
    var mode = val.type_selector.mode;
    if (mode == null) return;
    map.set(key, {mode: mode, klass: val.klass || ''});
  });
  return map.size > 0 ? map : null;
}

// Silently saves the CURRENT gene's decisions - whatever's currently live
// in `elements`, however it got there (auto-tagged, loaded from "Parsed",
// hand-edited, any mix) - as this gene's Parsed record, called
// automatically before navigating away from a gene (Next/Previous tree,
// the gene picker, Open Project) so decisions aren't lost just by moving
// on. Returns false (and leaves the current gene showing, nothing
// written) only if a Parsed record already exists and the user declines
// to overwrite it - true in every other case (saved, nothing worth saving
// yet, or - after alerting - a write error), so the caller can always
// proceed with navigating except that one case.
function autoSaveCurrentGeneDecisions() {
  var gene = projectGenes[projectGeneIndex];
  if (!gene || !taggingStore || Object.keys(elements).length === 0) return true;

  var tagMap = buildPartialTagMap(elements);
  if (tagMap == null) return true; // nothing decided yet for this gene - nothing to save

  var result = taggingStore.save(gene.id, 'parsed', tagMap, {confirmOverwrite: true});
  if (result.ok) modes_touched = false;
  return result.ok;
}

// Smells bad, TODO: make object oriented

var graph = null;          // current TreeModel graph (with rootIdx)
var svgInfo = null;        // last TreeRenderer.render() result
var elements = {};          // taxon name -> { element, type_selector, klass }
var colorMap = new Map();
var tooltipMap = new Map(); // taxon name -> hover text
var taxonomyLabelMap = new Map(); // taxon name -> "[Higher Lower]" text
var displayLabelMap = new Map(); // taxon name -> {text, kind} rendered label - established db taxa ('ortholog'), their paralogs ('paralog'), and candidate hits ('addition'), see Project.buildDisplayLabelMap
var suspiciousClades = []; // [{leaves: [name, ...], groups: [taxonomy, ...]}, ...] for the current gene - see js/suspicious-clades.js
var title = null;
var tsv_applied = false;
var modes_touched = false;
var useBranchLengths = true;
var rerootMode = false;
var suppressModeChangeTracking = false;

// Ladderize display order - 'none' (whatever order the graph/file gives),
// 'asc' (each node's smallest clade first/top), or 'desc' (largest
// first/top). A persistent display setting like useBranchLengths rather
// than a one-off action like reroot: renderFromGraph re-applies it to
// every freshly-built rooted tree (see TreeModel.ladderize's own comment
// for why), so it survives re-rooting, midpoint rooting, and the branch
// lengths toggle.
var nodeOrder = 'none';

// Collapsed clades, keyed by TreeModel.annotateCladeKeys's cladeKey (the
// clade's sorted tip names) rather than a node index, so - like nodeOrder -
// a collapse survives every re-render that keeps the clade intact
// (ladderizing, branch lengths, rerooting elsewhere). A key whose clade
// no longer exists under the current rooting just matches nothing until
// it does again. Display-only and per gene: reset on every gene load.
var collapsedClades = new Set();
// Rotated nodes, keyed the same way as collapsedClades and for the same
// reason: a rotation (reversing a node's children, flipping which clade
// draws on top) has to survive every re-render that keeps that clade
// intact. Applied after nodeOrder's ladderizing, so rotating a node under
// Sort Ascending/Descending flips just that one split. Per gene, like
// collapsedClades.
var rotatedClades = new Set();
// Tip -> Higher Taxonomy name for every tip that has one - colored
// database tips and uncolored newly-added taxa alike - so a collapsed row
// can name the groups it's made of - see TreeRenderer.summarizeClade.
// Rebuilt per gene alongside colorMap.
var cladeGroupMap = new Map();
// Tip -> 'ortholog' / 'paralog' / 'addition' (Project.tipKind), so a
// collapsed row can say what it's made of. Rebuilt per gene alongside
// cladeGroupMap.
var cladeKindMap = new Map();

// Re-runs the always-visible search bar's find against the freshly-drawn
// #svg (set to runFind once the find bar is wired up, inside the
// $(document).ready block below - that's also where $findInput etc. live,
// out of reach of renderFromGraph up here). Every renderFromGraph() call
// replaces #svg's contents wholesale, which would otherwise strand any
// existing highlights on detached elements and leave a stale match count
// on screen until the next keystroke.
var refreshFind = null;

// Concat Select mode: marks which of the CURRENT gene's same-taxon tips
// (Project.resolveTip's uniqueId) are meant to be collapsed into one
// composite sequence later - bookkeeping only, see onConcatTipClick. Reset
// whenever a new gene loads (loadProjectGeneAtIndex) and persisted via
// concatGroupsStore, mirroring how taggingStore persists o/p/d decisions
// but with only one live record per gene (no unparsed/parsed distinction).
var concatSelectMode = false;
var concatGroups = [];          // [{id, tips: [tipName, ...], mode: 'o'|'p', choices: {column: residue}}, ...] for the current gene - mode is the group's own destined ortholog/paralog slot, see onGroupModeClick; choices are hand-picked conflict residues, see showGroupPreview
var activeConcatGroupId = null; // the group the next same-taxon click appends to, or null if none is "open"
var nextConcatGroupId = 1;      // next id to hand out - reset per gene in loadProjectGeneAtIndex
var concatGroupsStore = null;   // where concatGroups gets read/written - see makeSqliteConcatGroupsStore, set alongside taggingStore in openProject

// Tip -> {mode, klass} it had immediately before joining a concat group,
// so onConcatTipClick can put its own o/p/d checkmark back the way it was
// when the tip is later pulled back out (rather than the tip coming back
// with a blank checkmark, since a freshly-drawn TypeSelector always starts
// at mode null - see TreeRenderer.render). In-memory only (not persisted
// with concatGroupsStore) - reset per gene in loadProjectGeneAtIndex, same
// as concatGroups. Populated and drained entirely inside restoreState;
// see its comment for how a tip's mode moves through here.
var concatPausedTagging = new Map();

// One highlight color per concat group, cycling if there are more groups
// than colors in one gene - deliberately distinct from the suspicious-
// clade flag color (#e64980/pink) and the paralog display-label color
// (blue) so none of the three get mistaken for each other.
var CONCAT_GROUP_COLORS = ['#f59e0b', '#10b981', '#8b5cf6', '#06b6d4', '#ef4444', '#eab308'];

// Chosen once from the startup mode picker (see chooseMode below) and fixed
// for the life of the running app - null until then, 'project' or
// 'standalone' after. 'project' is everything below (a whole
// sgt_constructor/PhyloFisher database, gene navigation, tagging saved into
// it); 'standalone' is the barebones alternative - one user-picked tree file
// and (optionally) one user-picked alignment file, nothing else: no
// metadata/colors/taxonomy, no suspicious-clade detection (both need a
// project's Higher Taxonomy data), no gene navigation, and no ortholog/
// paralog/delete tagging (TreeRenderer.render's enableTagging option, off in
// this mode - see renderFromGraph - since there's no project database for
// those decisions to be saved into). Read by renderFromGraph, updateStatusLabel,
// and renderAlignmentPanel's sourceLabel to branch between the two.
var appMode = null;
var standaloneTreePath = null;      // basename shown in the status line
var standaloneAlignmentPath = null; // ditto, and doubles as "an alignment is loaded"
var standaloneAlignmentText = null; // that file's raw text - Save alignment filters it rather than re-serializing alignmentSeqs, see saveStandaloneAlignment
// Standalone mode's delete workflow: tips whose "d" box is checked (see
// TreeRenderer.render's deleteMarks option - the renderer adds/removes
// names here itself), and every tip "Delete marked" has removed so far
// from the current tree - kept so an alignment loaded AFTER a deletion
// gets the same sequences dropped, and so Save alignment knows what to
// leave out. Both reset when a new tree is loaded.
var standaloneMarked = new Set();
var standaloneDeleted = new Set();

// Browsing a sgt_constructor/PhyloFisher-style database, read directly out
// of a .sqlite database (see js/project-source.js) - the only way this
// app opens anything.
var projectSource = null;   // a ProjectSource (the open database)
var taggingStore = null;    // where THIS gene's Unparsed/Parsed decisions get read/written - see makeSqliteTaggingStore above
var projectGenes = [];      // [{id, treeRelPath, finalRelPath, trimmedRelPath, alnRelPath}, ...]
// Gene ids the user has explicitly marked complete (the "Mark complete"
// button) - loaded once per project from the database's completed_genes
// table and kept in sync with it by setCurrentGeneComplete. Together with
// whether a gene has a 'parsed' tagging record, this gives every gene one
// of three states (see geneStatus): unparsed, parsed-incomplete, or
// parsed-complete. Next tree skips completed genes.
var completedGenes = new Set();
var projectGeneIndex = -1;
var dbTaxa = new Map();
var inputTaxa = new Map();
var taxonomyColors = new Map();

// Alignment panel: tip name -> aligned sequence, from the current gene's
// .final (default) or .aln (untrimmed) file - see alignmentSource below.
// Re-rendered every time the tree is (re-)rendered, in the tree's current
// leaf order. (.trimmed is read separately, only to compute displayLabelMap's
// coverage numbers - its content is never rendered by this app.)
var alignmentSeqs = new Map();
var alignmentSource = 'final'; // 'final' or 'aln' - which file backs the alignment panel
var showAlignment = true;
var lastLayoutRoot = null; // so an async-loaded alignment can re-render without recomputing the tree layout
var treeScale = 1.0; // current zoom factor - applyZoom() and renderAlignmentPanel() both need this to stay in sync
var treePaneWidthPx = null; // user's chosen tree-pane width from dragging #view-resizer, or null for the default 55%
var taxonomyPaneWidthPx = null; // user's chosen taxonomy-pane width from dragging #taxonomy-resizer, or null to fit the longest "[Higher Lower]" label exactly
var namesPaneWidthPx = null; // user's chosen alignment-names width from dragging #names-resizer, or null to fit the longest name exactly

// AlignmentRenderer.render() always builds a fresh canvas (see its own
// comment), which resets scroll position, so renderAlignmentPanel() below
// saves and restores it from here around every call. Tracked as a 1-based
// COLUMN (same convention as the ruler's own edge ticks - see
// AlignmentRenderer's drawEdgeTicks), not a raw scrollLeft pixel offset -
// a column survives re-renders that can change COL_WIDTH's effective scale
// (zoom) or a canvas's total width for unrelated reasons, where a pixel
// offset wouldn't.
//
// Kept PER SOURCE (not one shared value) because Final and Untrimmed don't
// share a column-for-column numbering at all - trimming drops individual
// residues scattered throughout the alignment, not whole columns lined up
// the same way in both (confirmed against real data) - so "the same
// column number" in the other source is usually nowhere near "the same
// place in the alignment". setAlignmentSource() uses Alignment.mapColumn()
// to find that real corresponding position instead, but ONLY the first
// time a source is shown for the current gene (see its own comment) -
// every later switch back to a source you've already visited restores
// exactly where you left it, rather than re-deriving an approximate
// position via mapColumn() again and again, which would drift a little
// further from where you started with every round trip (mapColumn's own
// median-of-many-taxa estimate isn't perfectly invertible, since trimming
// is a genuinely lossy operation - there's no exact inverse to fall back
// on the way there would be for a lossless transform).
//
// null means "this source hasn't been shown for the current gene yet" -
// both reset to that in loadProjectGeneAtIndex whenever the gene actually
// changes, since neither source has an established position to return to
// for a gene you're only now opening.
var alignmentLeftColBySource = {final: null, aln: null};

// Which source the panel's own DOM currently reflects - not necessarily
// alignmentSource itself, right after a switch: setAlignmentSource() flips
// alignmentSource immediately, but the OLD source's canvas is still what's
// actually on screen until loadAlignmentForCurrentGene()'s first
// (placeholder) render clears it a moment later. renderAlignmentPanel's
// own "capture the current scroll position" step needs this to tell those
// two states apart - otherwise, during exactly that moment, it would file
// the outgoing source's scroll position under the incoming source's key.
var lastRenderedAlignmentSource = null;

// Unparsed / Parsed buttons: two ways to LOAD the checkmarks (see
// loadUnparsedTaggingForCurrentGene / loadParsedTaggingForCurrentGene),
// not two separate states - there's only ever one live, always-editable
// working copy (`elements` itself), so decisions keep being refinable no
// matter which one you last loaded from. "Unparsed" loads "<gene>.tsv" -
// the auto-tagger's answer the first time this gene was ever visited (see
// loadTrimmedDerivedDataForCurrentGene, which computes and writes that
// file the very first time, since there's nothing to load yet). "Parsed"
// loads "<gene>_parsed.tsv" - whatever was last saved there (see
// autoSaveCurrentGeneDecisions), possibly from an earlier session
// entirely, not just this one; disabled until that file actually exists.
// hasParsedTsv tracks that existence check for the button's disabled
// state - see updateTaggingViewButtons.
var hasParsedTsv = false;

var darkMode = false; // see initDarkMode/setDarkMode below - this default is overwritten before anything ever renders

// Applies (or un-applies) dark mode: most of the chrome (navbar, buttons,
// panes) is plain CSS, toggled by the body.dark-mode class (see
// css/styles.css) - but the tree and alignment panel draw their own colors
// directly (Snap.svg/canvas, not CSS), so those need an actual re-render to
// pick up the new palette (TreeRenderer.render / AlignmentRenderer.render's
// own darkMode option - renderFromGraph passes it through to both, and is
// a no-op if no project is open yet). Persisted across launches via
// localStorage; silently doesn't persist if that's unavailable (e.g. a
// stricter Electron sandbox), which just means the OS preference (or light
// mode, if that's unreadable too) wins again next launch.
function setDarkMode(next) {
  darkMode = next;
  $(document.body).toggleClass('dark-mode', darkMode);
  $('#darkModeToggle').prop('checked', darkMode);
  try {
    window.localStorage.setItem('parasorter-dark-mode', darkMode ? '1' : '0');
  } catch (err) { /* no persistence available - just won't be remembered next launch */ }
  renderFromGraph(); // no-op if no gene is loaded yet (graph is null)
}

// Called once on startup: a previously-saved choice (localStorage) wins if
// there is one, otherwise the OS-level light/dark preference, otherwise
// light.
function initDarkMode() {
  var stored = null;
  try {
    stored = window.localStorage.getItem('parasorter-dark-mode');
  } catch (err) { /* no persistence available - fall through to the OS preference */ }

  var initial = stored != null
    ? stored === '1'
    : !!(window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches);

  setDarkMode(initial);
}

window.onTaxonModeChanged = function () {
  if (suppressModeChangeTracking) return;
  modes_touched = true;
  updateDuplicateOrthologBanner();
};

// #duplicate-ortholog-banner: warns when the CURRENT gene has more than one
// tip marked 'o' (ortholog) that resolves to the same taxon
// (Project.resolveTip's uniqueId) - each taxon is only meant to contribute
// one ortholog per gene, so this is almost always a tagging mistake (the
// extra tip usually belongs in the 'p' (paralog) slot instead). Purely
// informational - doesn't block anything, and clears itself as soon as the
// conflict is resolved. Only looks at the ordinary per-tip o/p/d checkmarks
// (elements[tip].type_selector); Concat Select mode's own per-GROUP o/p
// destination is a separate, much less-frequently-used slot and isn't
// checked here.
function updateDuplicateOrthologBanner() {
  var $banner = $('#duplicate-ortholog-banner');
  if (appMode !== 'project') { $banner.hide(); return; }

  var byTaxon = new Map(); // uniqueId -> {label, tips: [tipName, ...]}
  _.each(elements, function (val, tipName) {
    if (!val.type_selector || val.type_selector.mode !== 'o') return;
    var resolved = window.Project.resolveTip(tipName, dbTaxa, inputTaxa);
    if (!resolved) return;
    var entry = byTaxon.get(resolved.uniqueId);
    if (!entry) {
      entry = {
        label: resolved.uniqueId + (resolved.info.longName ? ' (' + resolved.info.longName + ')' : ''),
        tips: []
      };
      byTaxon.set(resolved.uniqueId, entry);
    }
    entry.tips.push(tipName);
  });

  var duplicates = Array.from(byTaxon.values()).filter(function (entry) { return entry.tips.length > 1; });
  if (duplicates.length === 0) { $banner.hide(); return; }

  var summary = duplicates.map(function (d) { return d.label; }).join(', ');
  $banner
    .text('Multiple orthologs marked for the same taxon: ' + summary)
    .attr('title', duplicates.map(function (d) { return d.label + ': ' + d.tips.join(', '); }).join('\n'))
    .show();
}

function snapshotState() {
  var snapshot = {};
  _.each(elements, function (val, key) {
    if (!val.type_selector) return; // grouped for concat - no individual tagging state to snapshot
    snapshot[key] = {mode: val.type_selector.mode, klass: val.klass || ''};
  });
  return snapshot;
}

function restoreState(snapshot) {
  suppressModeChangeTracking = true;
  _.each(elements, function (val, key) {
    if (!val.type_selector) {
      // Grouped for concat as of THIS render - see snapshotState. If this
      // tip still had a live mode in the snapshot (taken just before this
      // render, so from the moment it joined the group), that's its
      // pre-concat o/p/d designation - stash it in concatPausedTagging
      // rather than letting it fall on the floor here, so the restore
      // below can put it back once the tip leaves the group again.
      if (snapshot[key]) concatPausedTagging.set(key, snapshot[key]);
      return;
    }
    // No longer grouped (either it never was, or it just got pulled back
    // out of one) - prefer the snapshot's own entry, falling back to
    // whatever concatPausedTagging remembers from before it was grouped.
    var saved = snapshot[key] || concatPausedTagging.get(key);
    if (saved) {
      val.klass = saved.klass;
      val.type_selector.changeMode(saved.mode);
      concatPausedTagging.delete(key);
    }
  });
  suppressModeChangeTracking = false;
}

// Concat Select mode: click a leaf's label to add/remove it from the
// current "open" group (activeConcatGroupId). Grouping is only ever
// offered between tips resolving to the exact same taxon
// (Project.resolveTip's uniqueId) - a click on a tip of a DIFFERENT taxon
// than the currently open group doesn't get rejected, it closes that
// group and starts a fresh one seeded by the new tip (TreeRenderer's own
// dimming, built below by buildConcatVisualMap, is what keeps a
// mismatched click from being the obvious next thing to try in the first
// place). A tip with no resolvable taxon at all can't be grouped - there's
// nothing to key the "same taxon" check against.
//
// This only records WHICH tips are meant to collapse together - the
// merged/chimeric sequence itself is computed and written separately, by
// saveConcatSequences.
function onConcatTipClick(tipName) {
  if (!concatSelectMode) return;

  var resolved = window.Project.resolveTip(tipName, dbTaxa, inputTaxa);
  if (!resolved) return;

  var currentGroup = concatGroups.find(function (g) { return g.tips.indexOf(tipName) !== -1; });

  if (currentGroup) {
    // Already grouped - click again to pull it back out. Its own o/p/d
    // checkmark comes back showing whatever it was set to right before it
    // joined the group (see restoreState/concatPausedTagging), not blank -
    // TreeRenderer's concatGrouped branch is what makes
    // elements[tip].type_selector null while grouped in the first place.
    currentGroup.tips = currentGroup.tips.filter(function (t) { return t !== tipName; });
    if (currentGroup.tips.length === 0) {
      concatGroups = concatGroups.filter(function (g) { return g !== currentGroup; });
      if (activeConcatGroupId === currentGroup.id) activeConcatGroupId = null;
    }
  } else {
    var active = concatGroups.find(function (g) { return g.id === activeConcatGroupId; });
    var activeTaxon = active ? window.Project.resolveTip(active.tips[0], dbTaxa, inputTaxa) : null;

    if (active && activeTaxon && activeTaxon.uniqueId === resolved.uniqueId) {
      active.tips.push(tipName);
    } else {
      // 'o' by default - most groups are several fragmentary hits for a
      // newly-added taxon standing in for its first-ever ortholog entry
      // (see onGroupModeClick for switching a group to 'p' instead, when
      // it's meant to land as a paralog - e.g. an established taxon that
      // already has its own ortholog elsewhere in this gene).
      var group = {id: nextConcatGroupId++, tips: [tipName], mode: 'o', choices: {}};
      concatGroups.push(group);
      activeConcatGroupId = group.id;
    }
  }

  saveConcatGroupsForCurrentGene();
  renderFromGraph();
}

// #concat-groups-panel's o/p button click handler (see
// renderConcatGroupsPanel) - sets which slot a group's eventual merged
// sequence is destined for in the main PhyloFisher database. A property
// of the GROUP, not of any one member tip.
function onGroupModeClick(groupId, mode) {
  var group = concatGroups.find(function (g) { return g.id === groupId; });
  if (!group) return;
  group.mode = mode;
  saveConcatGroupsForCurrentGene();
  renderFromGraph();
}

// #concat-groups-panel's "Preview" button - always merges against the
// gene's UNTRIMMED (.aln) alignment, regardless of which source
// (Final/Untrimmed) the alignment panel itself currently has toggled for
// viewing (alignmentSource/alignmentSeqs): trimming drops real residues
// scattered throughout a sequence, not just at its edges (see
// loadAlignmentForCurrentGene's own comment), and those are still genuine
// sequence data that belongs in a merged/chimeric composite - building the
// merge from .final's already-trimmed columns would silently lose them.
// Reuses alignmentSeqs directly when that already happens to be the
// untrimmed source (skipping a redundant read of what can be a very large
// file); otherwise reads gene.alnRelPath fresh, showing a brief
// "Loading..." state on the clicked button while that's in flight, since
// an untrimmed-alignment read is the one actually likely to take a moment.
function onGroupPreviewClick(group, taxonLabel, $btn) {
  var gene = projectGenes[projectGeneIndex];
  if (!gene || gene.alnRelPath == null) {
    alert('Could not preview ' + taxonLabel + ': this gene has no untrimmed (.aln) alignment to merge against.');
    return;
  }

  if (alignmentSource === 'aln') {
    showGroupPreview(group, taxonLabel, alignmentSeqs);
    return;
  }

  var originalText = $btn.text();
  $btn.prop('disabled', true).text('Loading...');
  projectSource.readFile(gene.alnRelPath).then(function (data) {
    showGroupPreview(group, taxonLabel, window.Alignment.parseFasta(data));
  }).catch(function () {
    alert('Could not preview ' + taxonLabel + ': failed to read the untrimmed (.aln) alignment.');
  }).finally(function () {
    $btn.prop('disabled', false).text(originalText);
  });
}

// Computes the group's merged sequence against `seqMap` (always the
// untrimmed alignment - see onGroupPreviewClick above) via
// Alignment.mergeGroupSequence, then shows it as its own small alignment
// in #group-preview-modal: one row per member tip (in the group's own
// priority order) plus a final "Merged result" row, using the same
// AlignmentRenderer.render() the main panel uses - so a merge spanning
// thousands of alignment columns still scrolls/renders fine, and (unlike
// the plain alert() this replaced) the dialog can always be scrolled and
// closed regardless of how long the sequence is. Any column where members
// disagreed and the contiguity/majority rule picked a winner
// (result.conflicts) is outlined on the merged row via highlightCols, and
// listed below the alignment too, each with a dropdown to override the
// automatic pick with any member's residue or 'X' (onConflictChoice) -
// clicking an outlined cell jumps to and opens that column's dropdown.
// Overridden columns are outlined in CONFLICT_CHOSEN_COLOR instead. A
// choice is saved with the group (group.choices) and flows into the
// written merged sequence; nothing else here is saved. See
// mergeGroupSequence's own comment for the merge algorithm itself.
//
// Columns where every group member is a gap contribute nothing to the
// merge (mergeGroupSequence's `gapped` marks those '-') and would just be
// dead space here, so they're collapsed out of the preview entirely -
// member rows and the merged row all show only the columns where at
// least one member has a real residue, renumbered accordingly (the ruler
// and the conflict list below both use this collapsed numbering, so they
// stay in sync with each other). This only affects what's displayed;
// mergeGroupSequence's own result (what saveConcatSequences actually
// writes) is untouched.
var GROUP_PREVIEW_MERGED_ROW = '__merged__'; // synthetic seqMap/row key for the extra "Merged result" row below - not a real tip name a FASTA header could ever produce
var CONFLICT_CHOSEN_COLOR = '#16a34a'; // outline for a conflict column the user resolved by hand (unresolved ones stay the renderer's default orange) - matches .conflict-swatch.chosen
// Zoom for the preview's alignment, as pixels per column (the main panel's
// AlignmentRenderer.COL_WIDTH is 100%). Kept for the rest of the session
// across previews, like the main tree zoom. groupPreviewState remembers
// what's currently shown so a zoom change can redraw it in place.
var GROUP_PREVIEW_MIN_COL_WIDTH = 0.1;
var GROUP_PREVIEW_MAX_COL_WIDTH = 40;
var groupPreviewColWidth = null; // null = AlignmentRenderer.COL_WIDTH
var groupPreviewState = null;    // {group, taxonLabel, seqMap, colCount, renderedColWidth} while the modal is showing
var groupPreviewZoomAnchorPx = null; // viewport x to hold fixed across the next re-render's zoom change (null = left edge)

function showGroupPreview(group, taxonLabel, seqMap) {
  var result = window.Alignment.mergeGroupSequence(group.tips, seqMap, group.choices);
  if (!result) {
    alert('Could not preview ' + taxonLabel + ': one or more of its tips has no sequence in the untrimmed (.aln) alignment.');
    return;
  }

  var keptCols = []; // original column indices where some member has a real residue
  var origToKept = new Map();
  for (var col = 0; col < result.gapped.length; col++) {
    if (result.gapped.charAt(col) !== '-') {
      origToKept.set(col, keptCols.length);
      keptCols.push(col);
    }
  }
  // '-' for a column past a (shorter) member's own sequence length, same
  // as a real gap there would render - keeps every filtered row the same
  // length (keptCols.length) so rows stay aligned column-for-column.
  function filterSeq(seq) {
    return keptCols.map(function (c) { return seq.charAt(c) || '-'; }).join('');
  }

  var rowSeqMap = new Map(group.tips.map(function (tip) { return [tip, filterSeq(seqMap.get(tip))]; }));
  rowSeqMap.set(GROUP_PREVIEW_MERGED_ROW, filterSeq(result.gapped));

  var conflictCols = new Map(result.conflicts.map(function (c) {
    return [origToKept.get(c.column), c.chosen ? CONFLICT_CHOSEN_COLOR : null];
  }));
  var rowHeight = 22;
  var rows = group.tips.map(function (tip, i) {
    return {name: tip, y: rowHeight * i + rowHeight / 2};
  });
  rows.push({
    name: GROUP_PREVIEW_MERGED_ROW,
    displayName: 'Merged result',
    y: rowHeight * group.tips.length + rowHeight / 2,
    highlightCols: conflictCols
  });

  $('#group-preview-title').text('Merged sequence preview: ' + taxonLabel
    + ' (' + group.tips.length + ' tip' + (group.tips.length === 1 ? '' : 's') + ', ' + result.sequence.length + ' residues)');
  $('#group-preview-modal').css('display', 'flex');

  // Re-rendering (after a residue choice or a zoom change) rebuilds every
  // canvas - keep the user where they were rather than snapping back to
  // column 1. Tracked as a (fractional) column under an anchor point
  // rather than a raw scrollLeft, so it survives a zoom change too:
  // the column under the mouse for Ctrl/Cmd+scroll, the view's center
  // for the zoom buttons, the left edge otherwise.
  var scrollEl = document.getElementById('group-preview-scroll');
  var $conflicts = $('#group-preview-conflicts');
  var colWidth = groupPreviewColWidth || window.AlignmentRenderer.COL_WIDTH;
  var prevColWidth = groupPreviewState ? groupPreviewState.renderedColWidth : colWidth;
  var anchorPx = groupPreviewZoomAnchorPx || 0;
  groupPreviewZoomAnchorPx = null;
  var anchorCol = (scrollEl.scrollLeft + anchorPx) / prevColWidth;
  var prevConflictsScrollTop = $conflicts.scrollTop();
  groupPreviewState = {group: group, taxonLabel: taxonLabel, seqMap: seqMap, colCount: keptCols.length, renderedColWidth: colWidth};
  updateGroupPreviewZoomLabel();

  window.AlignmentRenderer.render(
    {
      scrollEl: scrollEl,
      namesEl: document.getElementById('group-preview-names'),
      rulerScrollEl: document.getElementById('group-preview-ruler-scroll'),
      rulerSpacerEl: document.getElementById('group-preview-ruler-spacer')
    },
    rows,
    rowSeqMap,
    {rowHeight: rowHeight, rulerHeight: 24, darkMode: darkMode, colWidth: colWidth}
  );
  scrollEl.scrollLeft = anchorCol * colWidth - anchorPx;

  $conflicts.empty();
  var selectByKeptCol = new Map();
  if (result.conflicts.length === 0) {
    $conflicts.text('No overlapping tips disagreed on a residue.');
  } else {
    $('<div></div>').text(result.conflicts.length + ' column(s) had disagreeing residues (outlined above) - by default kept the residue from the more locally contiguous tip (contig = fraction of nearby columns it covers), or the majority among contiguous tips. Pick a residue (or X) from a column\'s dropdown, or click its outlined cell, to override:').appendTo($conflicts);
    result.conflicts.forEach(function (c) {
      function fmtScore(s) { return s.toFixed(2); }
      var others = c.others.map(function (o) { return o.tip + '=' + o.residue + ' (' + fmtScore(o.score) + ')'; }).join(', ');
      // origToKept, not c.column directly - matches the collapsed numbering
      // the ruler above actually shows now that all-gap columns are hidden.
      var keptCol = origToKept.get(c.column);
      var $select = buildConflictChoiceSelect(c);
      $select.on('change', function () {
        onConflictChoice(group, c.column, this.value, taxonLabel, seqMap);
      });
      selectByKeptCol.set(keptCol, $select);
      $('<div class="conflict-row"></div>')
        .append($('<span class="conflict-swatch"></span>').toggleClass('chosen', !!c.chosen))
        .append(document.createTextNode('column ' + (keptCol + 1) + ': '))
        .append($select)
        .append(document.createTextNode(' auto: ' + c.winner.tip + '=' + c.winner.residue
          + ' (contig ' + fmtScore(c.winner.score) + ') over ' + others + ' [' + c.reason + ']'))
        .appendTo($conflicts);
    });
  }
  $conflicts.scrollTop(prevConflictsScrollTop);

  // Clicking an outlined cell on the merged row jumps to that column's
  // dropdown and opens it. Rebound on every render (.off first) since
  // this closes over the current group/result.
  var mergedRowTop = rowHeight * group.tips.length;
  $(scrollEl).off('click.conflictChoice').on('click.conflictChoice', function (e) {
    var rect = scrollEl.getBoundingClientRect();
    var y = e.clientY - rect.top;
    if (y < mergedRowTop || y >= mergedRowTop + rowHeight) return;
    var keptCol = Math.floor((e.clientX - rect.left + scrollEl.scrollLeft) / colWidth);
    var $select = selectByKeptCol.get(keptCol);
    if (!$select) return;
    $select[0].scrollIntoView({block: 'nearest'});
    $select.trigger('focus');
    try { $select[0].showPicker(); } catch (_e) { /* not supported - focus alone still lets the keyboard pick */ }
  });
}

// The dropdown for one conflict column: "Auto (R)" (no choice - the
// merge's own rule decides), then each distinct residue the overlapping
// members have there (labelled with which tips have it), then X.
function buildConflictChoiceSelect(c) {
  var $select = $('<select class="conflict-choice"></select>');
  $('<option></option>').val('').text('Auto (' + c.winner.residue.toUpperCase() + ')').appendTo($select);
  var tipsByResidue = new Map();
  [c.winner].concat(c.others).forEach(function (m) {
    var key = m.residue.toUpperCase();
    if (!tipsByResidue.has(key)) tipsByResidue.set(key, []);
    tipsByResidue.get(key).push(m.tip);
  });
  tipsByResidue.forEach(function (tips, residue) {
    if (residue === 'X') return; // offered below regardless
    $('<option></option>').val(residue).text(residue + ' (' + tips.join(', ') + ')').appendTo($select);
  });
  $('<option></option>').val('X').text('X (unknown)').appendTo($select);
  $select.val(c.chosen ? c.chosen.toUpperCase() : '');
  return $select;
}

// A conflict dropdown changed: record (or clear, for "Auto") the choice on
// the group, save it - which also rewrites the group's merged sequence in
// concat_sequences - and redraw the preview with it applied.
function onConflictChoice(group, column, residue, taxonLabel, seqMap) {
  if (!group.choices) group.choices = {};
  if (residue) group.choices[column] = residue;
  else delete group.choices[column];
  saveConcatGroupsForCurrentGene();
  showGroupPreview(group, taxonLabel, seqMap);
}

function closeGroupPreviewModal() {
  $('#group-preview-modal').hide();
  groupPreviewState = null;
}

// Sets the preview's zoom (pixels per column, clamped) and redraws it in
// place, keeping the column at viewport x anchorPx where it is - see
// showGroupPreview's own scroll-restoring comment.
function setGroupPreviewColWidth(colWidth, anchorPx) {
  colWidth = Math.min(GROUP_PREVIEW_MAX_COL_WIDTH, Math.max(GROUP_PREVIEW_MIN_COL_WIDTH, colWidth));
  groupPreviewColWidth = colWidth;
  if (!groupPreviewState) { updateGroupPreviewZoomLabel(); return; }
  if (anchorPx == null) anchorPx = document.getElementById('group-preview-scroll').clientWidth / 2;
  groupPreviewZoomAnchorPx = anchorPx;
  showGroupPreview(groupPreviewState.group, groupPreviewState.taxonLabel, groupPreviewState.seqMap);
}

// Zoom that fits the whole (gap-collapsed) merged alignment in the
// preview's visible width.
function fitGroupPreviewZoom() {
  if (!groupPreviewState || !groupPreviewState.colCount) return;
  var viewWidth = document.getElementById('group-preview-scroll').clientWidth;
  setGroupPreviewColWidth(viewWidth / groupPreviewState.colCount, 0);
}

function updateGroupPreviewZoomLabel() {
  var colWidth = groupPreviewColWidth || window.AlignmentRenderer.COL_WIDTH;
  var pct = colWidth / window.AlignmentRenderer.COL_WIDTH * 100;
  $('#group-preview-zoom-reset').text((pct < 10 ? pct.toFixed(1) : Math.round(pct)) + '%');
  $('#group-preview-zoom-out').prop('disabled', colWidth <= GROUP_PREVIEW_MIN_COL_WIDTH);
  $('#group-preview-zoom-in').prop('disabled', colWidth >= GROUP_PREVIEW_MAX_COL_WIDTH);
}

function saveConcatGroupsForCurrentGene() {
  var gene = projectGenes[projectGeneIndex];
  if (!gene || !concatGroupsStore) return;
  concatGroupsStore.save(gene.id, concatGroups);
  saveConcatSequences(gene, concatGroups);
}

// Rewrites `gene`'s rows in the project's `concat_sequences` table: one
// merged sequence per group in `groups`, merged against the untrimmed
// (.aln) alignment exactly as the Preview button does (see
// onGroupPreviewClick for why untrimmed), ungapped. This is what
// PhyloFisher's parasorter_compat.py to_tsv adds to the database. A
// group whose merge can't be computed (no .aln for this gene, or a
// member missing from it) just gets no row - to_tsv reports it.
//
// Reading the .aln is async, so saves are chained one after another
// (concatSequencesSaveChain) - otherwise a slow earlier save could land
// after a later one and overwrite it with stale groups. `groups` is
// snapshotted up front for the same reason: it's the live array the
// next click mutates. The parsed .aln is cached per gene
// (concatAlnCache), since every group click re-saves.
var concatSequencesSaveChain = Promise.resolve();
var concatAlnCache = {source: null, geneId: null, seqs: null};
function saveConcatSequences(gene, groups) {
  var source = projectSource; // captured - the project could be switched before this save runs
  if (!source) return;
  var snapshot = groups.map(function (g) { return {id: g.id, tips: g.tips.slice(), choices: Object.assign({}, g.choices)}; });
  concatSequencesSaveChain = concatSequencesSaveChain.then(function () {
    if (snapshot.length === 0 || gene.alnRelPath == null) return null;
    if (concatAlnCache.source === source && concatAlnCache.geneId === gene.id) return concatAlnCache.seqs;
    return source.readFile(gene.alnRelPath).then(function (data) {
      concatAlnCache = {source: source, geneId: gene.id, seqs: window.Alignment.parseFasta(data)};
      return concatAlnCache.seqs;
    });
  }).then(function (seqMap) {
    var rows = [];
    snapshot.forEach(function (g) {
      var result = seqMap ? window.Alignment.mergeGroupSequence(g.tips, seqMap, g.choices) : null;
      if (result) rows.push({group_id: g.id, tips: g.tips, sequence: result.sequence});
    });
    window.sqliteApi.concatSequencesSet(source.dbId, gene.id, rows);
  }).catch(function (err) {
    console.warn('Could not save merged sequences for ' + gene.id + ': ' + err.message);
  });
}

// Renders #concat-groups-panel: one row per the current gene's concat
// groups, each showing its taxon, tip count, and an o/p toggle switch
// for its destination - the single place that switch lives, rather
// than repeated on every one of a group's member tips out in the tree
// (which is all the tree itself still shows per tip - a colored outline
// box in the group's own tree highlight color, see js/tree-renderer.js;
// this panel doesn't repeat that color itself, see CONCAT_GROUP_COLORS).
// Called from renderFromGraph() so it always reflects whatever's
// current; hidden entirely outside project mode or when this gene has
// no groups yet.
function renderConcatGroupsPanel() {
  var $panel = $('#concat-groups-panel');

  if (appMode !== 'project' || concatGroups.length === 0) {
    $panel.empty().hide();
    return;
  }

  $panel.empty();
  concatGroups.forEach(function (g) {
    var taxon = g.tips.length ? window.Project.resolveTip(g.tips[0], dbTaxa, inputTaxa) : null;
    var taxonLabel = taxon
      ? taxon.uniqueId + (taxon.info.longName ? ' (' + taxon.info.longName + ')' : '')
      : g.tips[0];

    var $row = $('<span class="concat-group-row"></span>');
    $('<span></span>').text(taxonLabel + ' (' + g.tips.length + ' tip' + (g.tips.length === 1 ? '' : 's') + ')').appendTo($row);

    // A toggle switch, not a button whose whole face changes on click -
    // flipping between two different-colored/different-text button states
    // reads as a fresh button each time rather than a control with a
    // position, which makes it harder to scan several rows at once for
    // which destination each group is currently set to. Flanking "o"/"p"
    // letters bracket the knob (bolded on whichever side is current) so
    // the destination still reads even before the knob's position or
    // color registers; the knob keeps the old o=green/p=amber colors from
    // when this was two button variants (see .concat-group-mode-input in
    // css/styles.css).
    var $modeSwitch = $('<label class="concat-group-mode-switch"></label>')
      .attr('title', g.mode === 'o' ? 'Destined as this taxon\'s ortholog - click to switch to paralog' : 'Destined as a paralog - click to switch to ortholog')
      .appendTo($row);
    $('<span class="concat-group-mode-label"></span>').text('o')
      .toggleClass('concat-group-mode-label-active', g.mode === 'o')
      .appendTo($modeSwitch);
    $('<input type="checkbox" class="form-check-input concat-group-mode-input">')
      .prop('checked', g.mode === 'p')
      .on('change', function () { onGroupModeClick(g.id, this.checked ? 'p' : 'o'); })
      .appendTo($modeSwitch);
    $('<span class="concat-group-mode-label"></span>').text('p')
      .toggleClass('concat-group-mode-label-active', g.mode === 'p')
      .appendTo($modeSwitch);

    // Solid accent fill (see .concat-group-preview in css/styles.css) so
    // this reads as the row's one actionable button, rather than blending
    // into the flat, muted-gray labels and swatch around it the way a
    // bare unstyled .btn does.
    $('<button type="button" class="btn concat-group-preview"></button>').text('Preview')
      .attr('title', 'Show this group\'s merged sequence, from the untrimmed (.aln) alignment')
      .on('click', function () { onGroupPreviewClick(g, taxonLabel, $(this)); })
      .appendTo($row);

    $panel.append($row);
  });
  $panel.show();
}

// Builds the per-tip visual map TreeRenderer.render()'s concatVisual
// option expects - `color`/`groupId`/`mode` for every tip already in a
// group (one color per group, cycling through CONCAT_GROUP_COLORS, plus
// the group's own id and current o/p destination), `dimmed` for every
// OTHER tip when Concat Select mode has a group currently "open"
// (activeConcatGroupId) and that tip doesn't resolve to the same taxon.
// Only kicks in once a group is open - before that, an unresolvable tip
// looks like any other (clicking it is still a no-op, see
// onConcatTipClick) rather than being flagged from the moment the mode
// turns on, which would mean walking every tip through resolveTip a
// second time before the user has even picked a starting tip.
// Recomputed on every renderFromGraph() call, same as colorMap/tooltipMap.
function buildConcatVisualMap(tipNames) {
  var map = new Map();

  concatGroups.forEach(function (g, idx) {
    var color = CONCAT_GROUP_COLORS[idx % CONCAT_GROUP_COLORS.length];
    g.tips.forEach(function (tip) { map.set(tip, {color: color, groupId: g.id, mode: g.mode}); });
  });

  if (concatSelectMode && activeConcatGroupId != null) {
    var active = concatGroups.find(function (g) { return g.id === activeConcatGroupId; });
    var activeTaxon = active && active.tips.length ? window.Project.resolveTip(active.tips[0], dbTaxa, inputTaxa) : null;
    if (activeTaxon) {
      tipNames.forEach(function (tip) {
        if (map.has(tip)) return; // already grouped (any group) - always removable, never dimmed
        var resolved = window.Project.resolveTip(tip, dbTaxa, inputTaxa);
        if (!resolved || resolved.uniqueId !== activeTaxon.uniqueId) {
          map.set(tip, {dimmed: true});
        }
      });
    }
  }

  return map;
}

// Mutually exclusive with rerootMode (see setRerootMode) - both hijack
// what clicking something in the tree means, and having two "the next
// click means something special" modes active together (two banners, one
// ambiguous click target) isn't worth supporting for how rarely either
// gets left on by accident.
function setConcatSelectMode(active) {
  concatSelectMode = active;
  activeConcatGroupId = null; // (re-)entering the mode always starts with no group "open"
  $('#concatSelectModeToggle').toggleClass('btn-success', active).toggleClass('btn-outline-success', !active);
  $('#svg').toggleClass('concat-select-mode', active);
  $('#concat-banner').toggle(active);
  if (active) setRerootMode(false);
  renderFromGraph();
}

function onBranchClick(parentNode, childNode) {
  if (!rerootMode) return;

  var parentGraphNode = graph.nodes[parentNode.idx];
  var edge = parentGraphNode.neighbors.find(function (nb) { return nb.idx === childNode.idx; });
  if (!edge) return;

  window.TreeModel.rerootOnEdge(graph, parentNode.idx, childNode.idx, edge.length / 2);
  renderFromGraph();
  setRerootMode(false);
}

// Fired by TreeRenderer for an internal node's collapse handle (collapse)
// or a collapsed row (expand) - see collapsedClades.
function toggleCollapse(cladeKey) {
  if (!cladeKey) return;
  if (collapsedClades.has(cladeKey)) collapsedClades.delete(cladeKey);
  else collapsedClades.add(cladeKey);
  renderFromGraph();
}

// Fired by TreeRenderer for a shift-click on an internal node's handle
// (or any click on the root's, which can't be collapsed) - see
// rotatedClades.
function toggleRotate(cladeKey) {
  if (!cladeKey) return;
  if (rotatedClades.has(cladeKey)) rotatedClades.delete(cladeKey);
  else rotatedClades.add(cladeKey);
  renderFromGraph();
}

function expandAllClades() {
  if (collapsedClades.size === 0) return;
  collapsedClades.clear();
  renderFromGraph();
}

function renderFromGraph() {
  if (!graph) return;

  // Standalone mode never draws the tagging markers at all (see
  // TreeRenderer.render's enableTagging below) - elements[tip].type_selector
  // is null there, so snapshotState/restoreState (which read/write
  // .type_selector.mode) would throw; skip both, there's no tagging state to
  // carry across this re-render anyway.
  var snapshot = appMode === 'project' ? snapshotState() : null;

  var rooted = window.TreeModel.getRootedTree(graph, graph.rootIdx);
  if (nodeOrder !== 'none') window.TreeModel.ladderize(rooted, nodeOrder);

  // Marks the outermost node matching each collapsed clade - anything
  // nested inside an already-collapsed one stays remembered (collapsedClades
  // keeps it) for when the outer one is expanded again. Never the root.
  window.TreeModel.annotateCladeKeys(rooted);
  if (rotatedClades.size > 0) {
    (function rotate(node) {
      if (!node.children || node.children.length === 0) return;
      if (rotatedClades.has(node.cladeKey)) node.children.reverse();
      node.children.forEach(rotate);
    })(rooted);
    // leafNames follows child order - recompute it for the rotated tree.
    window.TreeModel.annotateCladeKeys(rooted);
  }
  var anyCollapsed = false;
  (function markCollapsed(node, isRoot) {
    if (!isRoot && node.cladeKey && collapsedClades.has(node.cladeKey)) {
      node.collapsed = true;
      anyCollapsed = true;
      return;
    }
    (node.children || []).forEach(function (c) { markCollapsed(c, false); });
  })(rooted, true);
  $('#expandAll').prop('disabled', !anyCollapsed);

  var layout = window.TreeLayout.computeLayout(rooted, {useBranchLengths: useBranchLengths});

  if (useBranchLengths && layout.maxX === 0) {
    // No usable branch lengths in this file - fall back to a cladogram.
    layout = window.TreeLayout.computeLayout(rooted, {useBranchLengths: false});
  }

  var tipNames = graph.nodes.filter(function (n) { return n.isLeaf; }).map(function (n) { return n.name; });
  var concatVisual = appMode === 'project' ? buildConcatVisualMap(tipNames) : new Map();

  var container = document.getElementById('svg');
  svgInfo = window.TreeRenderer.render(container, layout, {
    colorMap: colorMap,
    tooltipMap: tooltipMap,
    displayLabelMap: displayLabelMap,
    suspiciousClades: suspiciousClades,
    onBranchClick: onBranchClick,
    onTipClick: onConcatTipClick,
    onToggleCollapse: toggleCollapse,
    onRotate: toggleRotate,
    cladeGroupMap: cladeGroupMap,
    cladeKindMap: cladeKindMap,
    concatVisual: concatVisual,
    darkMode: darkMode,
    enableTagging: appMode === 'project',
    deleteMarks: appMode === 'standalone' ? standaloneMarked : null,
    onToggleDeleteMark: updateStandaloneButtons
  });

  elements = svgInfo.elements;
  $('#exportPdf, #printScreen').prop('disabled', false);
  if (snapshot) restoreState(snapshot);
  updateDuplicateOrthologBanner();
  applyZoom();

  lastLayoutRoot = layout.root;
  renderTaxonomyPanel(layout.root);
  renderAlignmentPanel(layout.root);
  renderConcatGroupsPanel();
  if (refreshFind) refreshFind();
}

// Builds one row per tip, in the tree's CURRENT top-to-bottom order (same
// convention as renderAlignmentPanel, just below), each positioned at the
// exact pixel y TreeRenderer used for that leaf (its own py(): TOP_MARGIN +
// RULER_HEIGHT + node.y * ROW_HEIGHT), scaled by treeScale - unlike
// renderAlignmentPanel's rows, this includes RULER_HEIGHT itself, since
// this panel has no separate sticky ruler row of its own to account for it
// the way #alignment-ruler-row does.
function renderTaxonomyPanel(layoutRoot) {
  var rows = [];
  (function walk(node) {
    if (node.collapsed) {
      // One row for the whole collapsed clade, described the same way the
      // tree's own collapsed row is (TreeRenderer.summarizeClade): its
      // shared color, or stripes of each color in it.
      var summary = window.TreeRenderer.summarizeClade(node.leafNames, colorMap, cladeGroupMap, cladeKindMap);
      var anyColored = summary.entries.some(function (e) { return e.color; });
      var neutral = window.TreeRenderer.neutralCladeColor(darkMode);
      rows.push({
        name: null,
        label: summary.label,
        y: (window.TreeRenderer.TOP_MARGIN + window.TreeRenderer.RULER_HEIGHT + node.y * window.TreeRenderer.ROW_HEIGHT) * treeScale,
        color: summary.color,
        stripes: anyColored && !summary.color ? summary.entries.map(function (e) { return e.color || neutral; }) : null
      });
    } else if (!node.children || node.children.length === 0) {
      // Same taxon color TreeRenderer paints this leaf's own row
      // background with (colorMap.get(node.name) - see its computeColors),
      // except for a paralog display label, which TreeRenderer always
      // renders uncolored (plain blue text, no background box) regardless
      // of what colorMap would otherwise say for this tip.
      var displayEntry = displayLabelMap.get(node.name);
      var isParalogDisplay = !!displayEntry && displayEntry.kind === 'paralog';
      rows.push({
        name: node.name,
        y: (window.TreeRenderer.TOP_MARGIN + window.TreeRenderer.RULER_HEIGHT + node.y * window.TreeRenderer.ROW_HEIGHT) * treeScale,
        color: isParalogDisplay ? null : (colorMap.get(node.name) || null)
      });
    } else {
      node.children.forEach(walk);
    }
  })(layoutRoot);

  window.TaxonomyRenderer.render(
    document.getElementById('taxonomy-panel'),
    rows,
    taxonomyLabelMap,
    {
      rowHeight: window.TreeRenderer.ROW_HEIGHT * treeScale,
      darkMode: darkMode,
      paneWidth: taxonomyPaneWidthPx
    }
  );
}

// Shows/hides #view-resizer and #alignment-panel to match showAlignment,
// and gives #svg the space the alignment panel isn't using: without this,
// hiding the panel left it invisible but still reserving its width (and
// the resizer sitting uselessly in the middle of a blank gap), since #svg
// has flex-grow: 0 so it never claims freed space on its own.
function updateViewLayout() {
  var $treePane = $('#svg');
  var $resizer = $('#view-resizer');
  var $alignPanel = $('#alignment-panel');

  if (!showAlignment) {
    $resizer.hide();
    $alignPanel.hide();
    $treePane.css('flex', '1 1 auto');
  } else {
    $resizer.show();
    $alignPanel.css('display', ''); // back to its own flex/display rules
    $treePane.css('flex', '0 0 ' + (treePaneWidthPx != null ? treePaneWidthPx + 'px' : '55%'));
  }
}

// Builds one row per tip, in the tree's CURRENT top-to-bottom order (so a
// reroot - which changes that order - automatically reorders the
// alignment too, since this always runs right after the tree redraws),
// each positioned at the exact pixel y TreeRenderer used for that leaf -
// scaled by treeScale, same as applyZoom() scales the tree's own SVG, so
// the two panels' rows stay lined up at every zoom level.
function renderAlignmentPanel(layoutRoot) {
  updateViewLayout();
  if (!showAlignment) return;

  var rows = [];
  (function walk(node) {
    if (node.collapsed) {
      // A collapsed clade has no one sequence to show - just a labeled,
      // empty row (name null matches nothing in alignmentSeqs) keeping
      // every row below it lined up with the tree.
      rows.push({
        name: null,
        displayName: '▸ ' + window.TreeRenderer.summarizeClade(node.leafNames, colorMap, cladeGroupMap, cladeKindMap).label,
        displayKind: 'collapsed',
        y: (window.TreeRenderer.TOP_MARGIN + node.y * window.TreeRenderer.ROW_HEIGHT) * treeScale
      });
    } else if (!node.children || node.children.length === 0) {
      var displayEntry = displayLabelMap.get(node.name);
      rows.push({
        name: node.name,
        displayName: displayEntry ? displayEntry.text : node.name,
        displayKind: displayEntry ? displayEntry.kind : null, // 'ortholog' | 'paralog' | 'addition' | null - see Project.buildDisplayLabelMap
        // No + RULER_HEIGHT here any more - the ruler moved into its own
        // sticky element (#alignment-ruler-row) instead of sharing this
        // panel's own top margin, so this now matches TreeRenderer's py()
        // minus its own RULER_HEIGHT term; see that constant's comment for
        // how the two still end up lined up despite the difference.
        y: (window.TreeRenderer.TOP_MARGIN + node.y * window.TreeRenderer.ROW_HEIGHT) * treeScale
      });
    } else {
      node.children.forEach(walk);
    }
  })(layoutRoot);

  // Sticks #alignment-ruler-row right below #header, whatever that
  // currently measures - not a hardcoded pixel guess, since #header's own
  // height isn't fixed (project-status can wrap onto two lines for a long
  // database path, or a long suspicious-clade count).
  document.getElementById('alignment-ruler-row').style.top = document.getElementById('header').offsetHeight + 'px';

  var scrollEl = document.getElementById('alignment-scroll');
  var namesEl = document.getElementById('alignment-names');
  var rulerScrollEl = document.getElementById('alignment-ruler-scroll');
  var rulerSpacerEl = document.getElementById('alignment-ruler-spacer');

  // AlignmentRenderer.render() below always rebuilds the sequence canvas
  // from scratch, which resets scroll position - capture the leftmost
  // column the user currently has in view *before* that happens (see
  // alignmentLeftColBySource's own comment for why a column, per source,
  // not a raw scrollLeft pixel offset), so it can be put back after. Only
  // trust this read while a real canvas belonging to the CURRENT source is
  // already showing, though (see lastRenderedAlignmentSource's own comment
  // for the "belonging to" part): loadAlignmentForCurrentGene() re-renders
  // twice per switch (once with alignmentSeqs cleared, to blank the panel
  // while the new file loads, then again once it arrives), and mid-way
  // through that the panel is just the "No alignment available"
  // placeholder, whose scrollLeft is always 0 - capturing it there would
  // stomp the real position this same source had a moment ago, before the
  // second (real) render gets to use it. A genuinely new gene starts fresh
  // instead - see alignmentLeftColBySource = {final: null, aln: null} (and
  // this same DOM reset) in loadProjectGeneAtIndex.
  if (lastRenderedAlignmentSource === alignmentSource && scrollEl.querySelector('canvas.alignment-canvas')) {
    alignmentLeftColBySource[alignmentSource] = Math.max(1, Math.floor(scrollEl.scrollLeft / window.AlignmentRenderer.COL_WIDTH) + 1);
  }

  var result = window.AlignmentRenderer.render(
    {scrollEl: scrollEl, namesEl: namesEl, rulerScrollEl: rulerScrollEl, rulerSpacerEl: rulerSpacerEl},
    rows,
    alignmentSeqs,
    {
      rowHeight: window.TreeRenderer.ROW_HEIGHT * treeScale,
      rulerHeight: window.TreeRenderer.RULER_HEIGHT * treeScale,
      // Standalone mode has no Final/Untrimmed distinction (see
      // loadStandaloneAlignment) - just the one file the user picked, shown
      // by its own filename instead. emptyMessage covers the "nothing
      // loaded yet" case explicitly - the default empty-panel wording
      // (below, still used in project mode) assumes a project source and a
      // gene, neither of which standalone mode has.
      sourceLabel: appMode === 'standalone' && standaloneAlignmentPath
        ? window.modules.path.basename(standaloneAlignmentPath)
        : (alignmentSource === 'aln' ? '.aln (untrimmed)' : '.final'),
      emptyMessage: appMode === 'standalone' && !standaloneAlignmentPath
        ? 'No alignment loaded - use "Load alignment" above.'
        : null,
      darkMode: darkMode,
      namesPaneWidth: namesPaneWidthPx
    }
  );
  // Whatever's in the DOM now (canvas or placeholder, see result.width
  // below) reflects alignmentSource as of THIS render - updated after the
  // render call, not before, so the capture step above still sees the
  // OUTGOING source right up until this point.
  lastRenderedAlignmentSource = alignmentSource;
  // Converts back from column to pixels with the same COL_WIDTH the capture
  // above divided by - constant regardless of source, so this lands on
  // exactly the column captured there (clamped by the browser itself to
  // scrollWidth if this source is too narrow to actually reach it). Falls
  // back to column 1 if this source has no established position yet - the
  // brief window between loadAlignmentForCurrentGene() clearing
  // alignmentSeqs and (for a first-time-this-gene switch) its mapColumn()
  // call resolving, where alignmentLeftColBySource[alignmentSource] is
  // still null.
  var restoreCol = alignmentLeftColBySource[alignmentSource] || 1;
  if (result.width > 0) scrollEl.scrollLeft = (restoreCol - 1) * window.AlignmentRenderer.COL_WIDTH;
}

// Loads whichever alignment file is currently selected (see
// alignmentSource) for the current gene and re-renders the panel. Called
// on gene navigation and whenever the Final/Untrimmed toggle changes -
// .trimmed is never an option here (see loadTrimmedDerivedDataForCurrentGene,
// which reads it separately, only to compute coverage numbers).
// mapFrom ({col, seqs}) is passed only when switching Final/Untrimmed on
// the SAME gene (see setAlignmentSource) - it's what lets the source being
// switched TO, the first time it's shown for this gene, open scrolled to
// the same real position in the alignment instead of just column 1 (see
// Alignment.mapColumn's own comment for why "the same column index" isn't
// that position either - trimming drops individual residues scattered
// throughout, not just whole columns at the edges, so there's no fixed
// offset between a trimmed and an untrimmed alignment's column numbering).
// Only used the first time, though - see alignmentLeftColBySource's own
// comment for why every later switch back to an already-visited source
// just restores its own remembered column instead of calling
// Alignment.mapColumn() again. Gene navigation calls this with no argument -
// both sources' remembered columns are already reset to null there, since
// a new gene's alignment has nothing sensible to carry over into either one.
function loadAlignmentForCurrentGene(mapFrom) {
  var gene = projectGenes[projectGeneIndex];
  alignmentSeqs = new Map(); // cleared so a slow read doesn't show stale data
  if (lastLayoutRoot) renderAlignmentPanel(lastLayoutRoot);
  if (!gene) return;

  var relPath = alignmentSource === 'aln' ? gene.alnRelPath : gene.finalRelPath;
  if (relPath == null) return;

  projectSource.readFile(relPath).then(function (data) {
    alignmentSeqs = window.Alignment.parseFasta(data);
    if (mapFrom && alignmentLeftColBySource[alignmentSource] == null) {
      alignmentLeftColBySource[alignmentSource] = window.Alignment.mapColumn(mapFrom.col, mapFrom.seqs, alignmentSeqs);
    }
    if (lastLayoutRoot) renderAlignmentPanel(lastLayoutRoot);
  }).catch(function () { /* alignment just won't show for this gene */ });
}

// Enables the "Parsed" button once there's actually a "<gene>_parsed.tsv"
// to load (hasParsedTsv - see loadParsedTaggingForCurrentGene). "Unparsed"
// is never disabled - "<gene>.tsv" either already exists to load, or gets
// computed and written the first time (see
// loadTrimmedDerivedDataForCurrentGene), so there's always something for
// it to do.
function updateTaggingViewButtons() {
  $('#taggingViewParsed').prop('disabled', !hasParsedTsv);
}

// Applies a Map<tip, {mode, klass}> (a TaggingStore.load() result) into
// the live, always-editable checkmarks - shared by the "Unparsed" and
// "Parsed" buttons (see below), which just load a different record. Every
// tip the record covers gets set to exactly what it says (this is a
// deliberate "start over from this record" action, not a merge - any
// unsaved edits not yet saved are discarded); a tip the record doesn't
// mention is simply left as it already was.
function applyTagMapToElements(tagMap) {
  suppressModeChangeTracking = true;
  tagMap.forEach(function (tag, tip) {
    var el = elements[tip];
    if (el && el.type_selector) { // not grouped for concat - see onConcatTipClick
      el.klass = tag.klass;
      el.type_selector.changeMode(tag.mode);
    }
  });
  suppressModeChangeTracking = false;
}

// Loads and applies the current gene's `kind` ('unparsed' or 'parsed')
// record from taggingStore. Returns true if it found and applied one, so
// callers know not to fall back to recomputing (and re-saving) it.
function applyTaggingFromStore(kind) {
  var gene = projectGenes[projectGeneIndex];
  if (!gene || !taggingStore) return false;
  var tagMap = taggingStore.load(gene.id, kind);
  if (!tagMap) return false;
  applyTagMapToElements(tagMap);
  return true;
}

// Loads the "unparsed" record into the live checkmarks - the tip ->
// {mode, klass} this app itself saved the first time this gene was ever
// auto-tagged (see loadTrimmedDerivedDataForCurrentGene, the fallback for
// when it doesn't exist yet). Synchronous and immediate, unlike that
// fallback, which has to wait on .trimmed - a gene visited before opens
// with its checkmarks already in place, not a flash of blank ones while
// re-computing an answer that's already saved. Also wired directly to the
// "Unparsed" button, to re-load this same record (discarding whatever's
// currently on screen) on demand.
function loadUnparsedTaggingForCurrentGene() {
  return applyTaggingFromStore('unparsed');
}

// Loads the "parsed" record into the live checkmarks - whatever was last
// saved there (see autoSaveCurrentGeneDecisions), possibly from an earlier
// session entirely - so a gene's decisions can keep being refined across
// visits instead of starting over from "Unparsed" every time. Wired to the
// "Parsed" button.
function loadParsedTaggingForCurrentGene() {
  return applyTaggingFromStore('parsed');
}

// Picks what a gene's checkmarks show the moment it loads: "Parsed" (the
// last-saved record) if one exists, so a gene already worked on resumes
// from those decisions rather than the auto-tagged baseline every single
// visit; otherwise "Unparsed", if that at least already exists; otherwise
// nothing yet - the checkmarks stay blank until
// loadTrimmedDerivedDataForCurrentGene's fallback computes the "unparsed"
// baseline for the first time. Also updates hasParsedTsv (the "Parsed"
// button's disabled state). Returns {loadedParsed, unparsedExists} -
// unparsedExists tells the caller whether that fallback still needs to
// run, independent of which record (if either) actually ended up
// displayed: the "unparsed" baseline always gets computed and saved on a
// gene's first visit regardless of which one is showing.
function loadDefaultTaggingForCurrentGene() {
  var gene = projectGenes[projectGeneIndex];
  var unparsedExists = !!(gene && taggingStore && taggingStore.has(gene.id, 'unparsed'));
  hasParsedTsv = !!(gene && taggingStore && taggingStore.has(gene.id, 'parsed'));

  var loadedParsed = false;
  if (hasParsedTsv) {
    loadParsedTaggingForCurrentGene();
    loadedParsed = true;
  } else if (unparsedExists) {
    loadUnparsedTaggingForCurrentGene();
  }

  return {loadedParsed: loadedParsed, unparsedExists: unparsedExists};
}

// Reads the current gene's .trimmed file - never rendered itself (see
// loadAlignmentForCurrentGene) - purely to compute each tip's alignment
// coverage there, then derives two things from it that only depend on tip
// names + metadata.tsv/input_metadata.tsv + that coverage number, matching
// what PhyloFisher's own forest.py computes for the same gene:
//   - displayLabelMap: established-database tips (bare Unique ID or one of
//     its paralogs) and candidate-hit tips (new/newly-added taxa) alike
//     render as "<Long Name>_<...>@<...>" instead of their raw name
//     (Project.buildDisplayLabelMap);
//   - the "unparsed" auto-tagging fallback: only runs if
//     loadDefaultTaggingForCurrentGene already found no "unparsed" record
//     for this gene (unparsedExists false) - computes every resolvable
//     tip's ortholog/paralog checkmark and class (Project.buildGeneTagging),
//     applies them the same way that function would have (unless "Parsed"
//     is what's actually showing - see below), and then saves the result
//     as the "unparsed" record so the NEXT visit can read it straight back
//     via that fast path instead of recomputing it here again.
// Both stay at their defaults (raw name, blank checkmark) until this
// resolves, and permanently if the gene has no .trimmed file. tipNames and
// unparsedExists are captured by the caller at the same moment as the
// other per-gene maps (colorMap etc.) - the projectGeneIndex guard below
// discards a response that arrives after the user has already navigated
// to a different gene.
function loadTrimmedDerivedDataForCurrentGene(tipNames, unparsedExists) {
  var gene = projectGenes[projectGeneIndex];
  if (!gene || gene.trimmedRelPath == null) return;

  projectSource.readFile(gene.trimmedRelPath).then(function (data) {
    if (projectGenes[projectGeneIndex] !== gene) return; // navigated away before this resolved
    var seqMap = window.Alignment.parseFasta(data);
    var coverageMap = window.Alignment.computeCoverage(seqMap);

    displayLabelMap = window.Project.buildDisplayLabelMap(tipNames, dbTaxa, inputTaxa, coverageMap);
    renderFromGraph();

    if (unparsedExists) return; // an "unparsed" record already existed - nothing left to compute or write

    // Compute the auto-tagger's answer now and apply it directly into
    // `elements`, rather than round-tripped through tsv text, since
    // buildGeneTagging's label isn't always reversible back to a raw tip
    // name (an addition's label drops its numeric hit id - see
    // Project.buildGeneTagging). Only touches tips still at their default
    // (unset) mode, so it can't clobber a manual click - or a "Parsed"
    // load - made in the brief window before .trimmed finished loading.
    // suppressModeChangeTracking keeps this from tripping the "unsaved
    // changes" prompt on the next navigation, same as restoreState()
    // during a normal re-render.
    var taggingMap = window.Project.buildGeneTagging(tipNames, dbTaxa, inputTaxa, coverageMap);
    suppressModeChangeTracking = true;
    taggingMap.forEach(function (tag, tip) {
      var el = elements[tip];
      if (el && el.type_selector && el.type_selector.mode == null) {
        el.klass = tag.higherTaxonomy || '';
        el.type_selector.changeMode(tag.mode);
      }
    });
    suppressModeChangeTracking = false;

    // Saved from the freshly-computed taggingMap directly, not from
    // `elements` - elements may by now also reflect a "Parsed" load or a
    // manual edit made during this wait (see above), and the "unparsed"
    // record must only ever hold the auto-tagger's own answer, nothing
    // else. No confirmOverwrite here (unlike autoSaveCurrentGeneDecisions)
    // since this only ever runs when unparsedExists was already false -
    // there's nothing to overwrite.
    if (taggingStore) {
      var normalized = new Map();
      taggingMap.forEach(function (tag, tip) {
        normalized.set(tip, {mode: tag.mode, klass: tag.higherTaxonomy || ''});
      });
      if (normalized.size > 0) {
        var saveResult = taggingStore.save(gene.id, 'unparsed', normalized);
        if (!saveResult.ok) console.warn('Could not save auto-tagged baseline for ' + gene.id);
      }
    }
  }).catch(function () { /* labels/tags just stay at their defaults for this gene */ });
}

// 'unparsed' (no saved decisions yet), 'incomplete' (saved/Parsed
// decisions, not yet marked complete), or 'complete' (explicitly marked
// complete with the "Mark complete" button).
function geneStatus(gene) {
  if (completedGenes.has(gene.id)) return 'complete';
  if (taggingStore && taggingStore.has(gene.id, 'parsed')) return 'incomplete';
  return 'unparsed';
}

var GENE_STATUS_MARKERS = {unparsed: '☐ ', incomplete: '◐ ', complete: '☑ '};

// Index of the first gene after `fromIdx` that isn't marked complete, or
// -1 if every later gene is - what Next tree jumps to.
function nextIncompleteGeneIndex(fromIdx) {
  for (var i = fromIdx + 1; i < projectGenes.length; i++) {
    if (!completedGenes.has(projectGenes[i].id)) return i;
  }
  return -1;
}

// Syncs everything that depends on the current gene's completion state:
// the Mark complete button's label/highlight, Next tree's disabled state
// (nothing left to skip to), the gene picker's markers, and the status
// line.
function updateCompletionUi() {
  var gene = projectGenes[projectGeneIndex];
  var isComplete = !!(gene && completedGenes.has(gene.id));
  $('#complete-button')
    .prop('disabled', !gene)
    .toggleClass('active btn-success', isComplete)
    .toggleClass('btn-outline-success', !isComplete)
    .text(isComplete ? '✓ Complete' : 'Mark complete')
    .attr('title', isComplete
      ? 'This tree is marked complete - Next tree skips it. Click to mark it incomplete again'
      : 'Save this tree\'s decisions and mark it complete - Next tree will skip it');
  $('#next-button').prop('disabled', !gene || nextIncompleteGeneIndex(projectGeneIndex) === -1);
  populateGeneSelect();
  updateStatusLabel();
}

// Marks (or unmarks) the current gene complete. Marking complete saves the
// current decisions as this gene's Parsed record first (the same save
// navigating away does), so a complete gene always has its final
// decisions on disk - and does nothing if the user declines overwriting
// an existing Parsed record. Unmarking only clears the flag, leaving the
// gene parsed-incomplete.
function setCurrentGeneComplete(complete) {
  var gene = projectGenes[projectGeneIndex];
  if (!gene || !projectSource) return;
  if (complete && !autoSaveCurrentGeneDecisions()) return; // declined an overwrite - leave it incomplete
  var wasAllComplete = projectGenes.length > 0 && completedGenes.size >= projectGenes.length;
  try {
    window.sqliteApi.completedGenesSet(projectSource.dbId, gene.id, complete);
  } catch (err) {
    alert('Could not update completion for ' + gene.id + ': ' + err.message);
    return;
  }
  if (complete) completedGenes.add(gene.id); else completedGenes.delete(gene.id);
  hasParsedTsv = !!(taggingStore && taggingStore.has(gene.id, 'parsed'));
  updateTaggingViewButtons();
  updateCompletionUi();
  // Celebrate the moment the last gene is marked complete (only on that
  // transition - not on reopening an already-finished project, and not
  // again for unmark/re-mark of a gene in a finished project).
  if (complete && !wasAllComplete && completedGenes.size >= projectGenes.length) {
    showFireworks({message: 'All ' + projectGenes.length + ' genes complete!'});
  }
}

// Rebuilds #gene-select's <option> list from projectGenes, marking
// whichever one matches projectGeneIndex as selected - called once at the
// end of loadProjectGeneAtIndex, so it covers both "a project just opened"
// (that function is always how a newly-opened project's first gene loads
// too) and every later navigation. Rebuilding on every navigation, not
// just on open, is what lets the gene just left pick up its ☑ the moment
// autoSaveCurrentGeneDecisions saves its "parsed" record for the first
// time, rather than only showing up next time the project reopens. Each
// option's own taggingStore.has() check is cheap even across a few
// thousand genes - a synchronous, indexed sqlite lookup (see
// makeSqliteTaggingStore above).
function populateGeneSelect() {
  var $select = $('#gene-select');
  $select.empty();

  projectGenes.forEach(function (gene, idx) {
    $('<option></option>')
      .val(idx)
      .text(GENE_STATUS_MARKERS[geneStatus(gene)] + gene.id)
      .prop('selected', idx === projectGeneIndex)
      .appendTo($select);
  });

  $select.prop('disabled', projectGenes.length === 0);
}

function updateStatusLabel() {
  var $status = $('#project-status');

  if (appMode === 'standalone') {
    if (!graph) { $status.text(''); return; }
    var parts = ['Tree: ' + (standaloneTreePath ? window.modules.path.basename(standaloneTreePath) : title)];
    if (standaloneAlignmentPath) parts.push('Alignment: ' + window.modules.path.basename(standaloneAlignmentPath));
    if (standaloneDeleted.size > 0) parts.push(standaloneDeleted.size + ' deleted (unsaved until Save tree / Save alignment)');
    $status.text(parts.join(' — '));
    return;
  }

  if (projectGenes[projectGeneIndex]) {
    $status.text('Project: ' + window.modules.path.basename(projectSource.rootPath) + ' — gene ' +
      (projectGeneIndex + 1) + '/' + projectGenes.length + ': ' + projectGenes[projectGeneIndex].id +
      ' (' + {unparsed: 'unparsed', incomplete: 'parsed, incomplete', complete: 'parsed, complete'}[geneStatus(projectGenes[projectGeneIndex])] + ')');

    if (suspiciousClades.length > 0) {
      $('<span class="suspicious-badge"></span>')
        .text(' — ⚠ ' + suspiciousClades.length + ' suspicious clade' + (suspiciousClades.length === 1 ? '' : 's'))
        .appendTo($status);
    }
  } else {
    $status.text('');
  }
}

async function loadProjectGeneAtIndex(idx, done) {
  var gene = projectGenes[idx];
  if (!gene) { if (done) done(); return; }

  var data;
  try {
    data = await projectSource.readFile(gene.treeRelPath);
  } catch (err) {
    alert('Could not read file: ' + err.message);
    if (done) done();
    return;
  }

  var nested;
  try {
    nested = window.NewickParser.parseTreeFile(data);
  } catch (parseErr) {
    alert('Could not parse tree file: ' + parseErr.message);
    if (done) done();
    return;
  }

  graph = window.TreeModel.buildGraphFromNested(nested);
  elements = {};
  title = gene.id;
  projectGeneIndex = idx;
  modes_touched = false;
  tsv_applied = false;

  var tipNames = graph.nodes.filter(function (n) { return n.isLeaf; }).map(function (n) { return n.name; });
  colorMap = window.Project.buildColorMap(tipNames, dbTaxa, inputTaxa, taxonomyColors);
  cladeGroupMap = new Map();
  tipNames.forEach(function (tip) {
    var resolved = window.Project.resolveTip(tip, dbTaxa, inputTaxa);
    if (resolved && resolved.info.higherTaxonomy) cladeGroupMap.set(tip, resolved.info.higherTaxonomy);
  });
  cladeKindMap = new Map();
  tipNames.forEach(function (tip) {
    var kind = window.Project.tipKind(tip, dbTaxa, inputTaxa);
    if (kind) cladeKindMap.set(tip, kind);
  });
  collapsedClades = new Set(); // collapses are per gene - see its declaration
  rotatedClades = new Set();
  tooltipMap = window.Project.buildTooltipMap(tipNames, dbTaxa, inputTaxa);
  taxonomyLabelMap = window.Project.buildTaxonomyLabelMap(tipNames, dbTaxa, inputTaxa);
  // Always computed on a midpoint-rooted copy internally (see
  // js/suspicious-clades.js), independent of however this gene ends up
  // rooted on screen, so the flagged clades don't change under rerooting.
  suspiciousClades = window.SuspiciousClades.findSuspiciousClades(graph, dbTaxa, inputTaxa);
  alignmentSeqs = new Map(); // cleared so a slow-loading .final doesn't show the previous gene's data
  alignmentLeftColBySource = {final: null, aln: null}; // a new gene's alignment starts at the left the first time each source is shown, unlike just switching source/theme/zoom on this one
  // The previous gene's canvas (and its own scroll position) is still what
  // #alignment-scroll holds at this point, right up until renderFromGraph()
  // below re-renders it - reset the DOM too, or renderAlignmentPanel's own
  // "capture whatever's currently there" step would read that leftover
  // position and undo the reset above before this gene's first render even
  // happens.
  document.getElementById('alignment-scroll').scrollLeft = 0;
  displayLabelMap = new Map(); // cleared - tips render with their bare/raw name until .trimmed loads
  hasParsedTsv = false; // cleared - re-checked below (loadDefaultTaggingForCurrentGene)

  // Concat groups are per-gene - load whatever this gene already has
  // saved (empty if nothing's been grouped yet) before the first render
  // below, so grouped tips draw disabled/highlighted from the start
  // rather than flashing as normal tips first. No group starts "open" on
  // a fresh load; nextConcatGroupId picks up past whatever's loaded so a
  // newly-created group's id can't collide with one restored from disk.
  concatGroups = concatGroupsStore ? concatGroupsStore.load(gene.id) : [];
  activeConcatGroupId = null;
  nextConcatGroupId = concatGroups.reduce(function (max, g) { return Math.max(max, g.id + 1); }, 1);
  concatPausedTagging = new Map(); // pre-concat o/p/d designations are per-gene too - see its declaration
  // Backfills concat_sequences for groups saved before it existed (or
  // whose save failed) - a no-op rewrite otherwise.
  if (concatGroups.length > 0) saveConcatSequences(gene, concatGroups);

  renderFromGraph();
  loadAlignmentForCurrentGene();

  // Populates synchronously from whichever of "<gene>_parsed.tsv" /
  // "<gene>.tsv" already exists (Parsed taking priority, so a gene resumes
  // from its own decisions rather than the auto-tagged baseline once it's
  // been worked on) - otherwise loadTrimmedDerivedDataForCurrentGene's
  // fallback computes (and writes) "<gene>.tsv" once .trimmed loads.
  var defaultLoad = loadDefaultTaggingForCurrentGene();
  loadTrimmedDerivedDataForCurrentGene(tipNames, defaultLoad.unparsedExists);

  $('#prev-button').prop('disabled', idx <= 0);
  updateCompletionUi(); // also Next tree's disabled state, the gene picker, and the status line
  $('#taggingViewParsed').toggleClass('active btn-success', defaultLoad.loadedParsed).toggleClass('btn-outline-success', !defaultLoad.loadedParsed);
  $('#taggingViewUnparsed').toggleClass('active btn-success', !defaultLoad.loadedParsed).toggleClass('btn-outline-success', defaultLoad.loadedParsed);
  updateTaggingViewButtons();

  if (done) done();
}

// dbPath is whatever the Open Project dialog returned - a .sqlite/
// .sqlite3/.db database (see js/project-source.js).
// A sqlite source holds an actual open file handle (window.sqliteApi's
// DatabaseSync registry - see js/preload.js) that needs closing once
// nothing points at it any more. Used both when openProject rejects a
// project it just opened (parsed far enough to build a source, but not a
// real project after all) and when it's about to replace whichever
// project was open before.
function closeSqliteSource(source) {
  if (source && window.sqliteApi) {
    try { window.sqliteApi.close(source.dbId); } catch (err) { /* already gone - fine */ }
  }
}

async function openProject(dbPath, done) {
  var source;
  try {
    source = await window.ProjectSource.makeSource(dbPath);
  } catch (err) {
    alert('Could not open project: ' + err.message);
    if (done) done();
    return;
  }

  if (!(await source.exists('trees'))) {
    alert('Not a project (no "trees" folder found in ' + dbPath + ').');
    closeSqliteSource(source);
    if (done) done();
    return;
  }

  var genes;
  try {
    genes = await window.Project.listProjectGenes(source);
  } catch (err) {
    alert('Could not list genes: ' + err.message);
    closeSqliteSource(source);
    if (done) done();
    return;
  }

  if (genes.length === 0) {
    alert('No gene trees (*.treefile or *.raxml.support) found in ' + dbPath + '/trees');
    closeSqliteSource(source);
    if (done) done();
    return;
  }

  dbTaxa = (await source.exists('metadata.tsv'))
    ? window.Project.parseMetadataTsv(await source.readFile('metadata.tsv'))
    : new Map();
  inputTaxa = (await source.exists('input_metadata.tsv'))
    ? window.Project.parseInputMetadataTsv(await source.readFile('input_metadata.tsv'))
    : new Map();
  // tree_colors.tsv loads automatically - no separate "Import colors" step needed.
  taxonomyColors = (await source.exists('tree_colors.tsv'))
    ? window.Project.parseTaxonomyColorsTsv(await source.readFile('tree_colors.tsv'))
    : new Map();

  closeSqliteSource(projectSource); // the project this new one is replacing, if any
  projectSource = source;
  projectGenes = genes;
  taggingStore = makeSqliteTaggingStore(source.dbId);
  concatGroupsStore = makeSqliteConcatGroupsStore(source.dbId);
  completedGenes = new Set(window.sqliteApi.completedGenesList(source.dbId));

  // Resume where the user left off: the first gene not marked complete
  // (or the first gene, if every one is).
  var startIdx = nextIncompleteGeneIndex(-1);
  await loadProjectGeneAtIndex(startIdx === -1 ? 0 : startIdx, done);
}

// Standalone mode's own load path (see appMode's own comment) - the
// barebones counterpart to openProject/loadProjectGeneAtIndex above: no
// project database, so no metadata/colors/taxonomy, no suspicious-clade
// detection, no gene navigation, and no tagging (colorMap etc. are just left
// at their initial empty Maps/arrays; renderFromGraph's enableTagging: false
// keeps TreeRenderer from drawing markers for them anyway). Wired to the
// "Load tree" button.
async function loadStandaloneTree() {
  var result;
  try {
    result = await window.api.openTreeDialog();
  } catch (err) {
    alert('Could not read tree file: ' + err.message);
    return;
  }
  if (result == null) return; // dialog canceled

  var nested;
  try {
    nested = window.NewickParser.parseTreeFile(result.content);
  } catch (parseErr) {
    alert('Could not parse tree file: ' + parseErr.message);
    return;
  }

  graph = window.TreeModel.buildGraphFromNested(nested);
  elements = {};
  collapsedClades = new Set();
  rotatedClades = new Set();
  standaloneMarked.clear();
  standaloneDeleted.clear();
  standaloneTreePath = result.path;
  title = window.modules.path.basename(result.path);
  // A currently-loaded alignment stays loaded (still row-matched by tip name
  // against whichever tree is current), but its scroll position doesn't
  // carry over to a tree it's never been shown against before - same reset
  // loadProjectGeneAtIndex does for each new gene.
  alignmentLeftColBySource = {final: null, aln: null};
  document.getElementById('alignment-scroll').scrollLeft = 0;

  renderFromGraph();
  // Re-sync the alignment panel to the new tree's leaf order/tips if one's
  // already loaded - same idea as loadProjectGeneAtIndex re-loading the
  // alignment on every gene change, just without a "gene" to key it off of.
  if (lastLayoutRoot) renderAlignmentPanel(lastLayoutRoot);
  updateStatusLabel();
  updateStandaloneButtons();
}

// Wired to the "Load alignment" button - loads a single FASTA file into the
// alignment panel, row-matched by tip name against whatever tree is
// currently loaded (same matching loadAlignmentForCurrentGene relies on for
// a project gene) - a tip with no matching sequence here just renders blank,
// same as a project gene's alignment-less tips do.
async function loadStandaloneAlignment() {
  var result;
  try {
    result = await window.api.openAlignmentDialog();
  } catch (err) {
    alert('Could not read alignment file: ' + err.message);
    return;
  }
  if (result == null) return; // dialog canceled

  var parsed;
  try {
    parsed = window.Alignment.parseFasta(result.content);
  } catch (parseErr) {
    alert('Could not parse alignment file: ' + parseErr.message);
    return;
  }

  // Tips already deleted from the current tree leave this alignment too,
  // so it matches the tree it's shown against.
  standaloneDeleted.forEach(function (name) { parsed.delete(name); });

  alignmentSeqs = parsed;
  standaloneAlignmentPath = result.path;
  standaloneAlignmentText = result.content;
  alignmentLeftColBySource = {final: null, aln: null}; // a newly-loaded alignment starts scrolled to the left
  if (lastLayoutRoot) renderAlignmentPanel(lastLayoutRoot);
  updateStatusLabel();
  updateStandaloneButtons();
}

// Enables/labels standalone mode's Delete marked / Save tree / Save
// alignment buttons. Also TreeRenderer's onToggleDeleteMark callback, so
// the marked count stays current as boxes are clicked.
function updateStandaloneButtons() {
  if (appMode !== 'standalone') return;
  var n = standaloneMarked.size;
  $('#delete-marked-button')
    .prop('disabled', n === 0)
    .text(n === 0 ? 'Delete marked' : 'Delete marked (' + n + ')');
  $('#save-tree-button').prop('disabled', !graph);
  $('#save-alignment-button').prop('disabled', !standaloneAlignmentPath);
}

// A clade-key Set (collapsedClades/rotatedClades - tip names joined by
// '\n', see TreeModel.annotateCladeKeys) carried across a prune: each key
// loses the deleted tips. A key left with one tip or none is dropped (it's
// a single leaf now, or gone). oldKeys is every clade key in the tree
// BEFORE the prune: a key that shrinks to exactly another old clade's key
// means its node was dissolved into that child (see TreeModel.pruneLeaves),
// so the entry now describes a clade the user never acted on. Collapsing
// passes keepDissolved: the same tips stay collapsed, which is what was on
// screen. Rotation doesn't: reversing that child would flip a clade the
// user never rotated.
function remapCladeKeys(keys, deleted, oldKeys, keepDissolved) {
  var out = new Set();
  keys.forEach(function (key) {
    var tips = key.split('\n').filter(function (t) { return !deleted.has(t); });
    if (tips.length < 2) return;
    var newKey = tips.sort().join('\n');
    if (newKey !== key && oldKeys.has(newKey) && !keepDissolved) return;
    out.add(newKey);
  });
  return out;
}

// "Delete marked" - removes every marked tip from the tree (pruning the
// branches it leaves behind - see TreeModel.pruneLeaves) and its sequence
// from the alignment. Only the in-memory copies change; the files on disk
// are untouched until Save tree / Save alignment.
function deleteMarkedTips() {
  if (appMode !== 'standalone' || !graph || standaloneMarked.size === 0) return;

  var marked = new Set(standaloneMarked);
  var tipCount = graph.nodes.filter(function (n) { return n.isLeaf; }).length;
  if (marked.size >= tipCount) {
    alert('Every tip is marked - at least one has to stay in the tree.');
    return;
  }
  var inAlignment = Array.from(marked).filter(function (name) { return alignmentSeqs.has(name); }).length;
  var msg = 'Delete ' + marked.size + ' marked sequence' + (marked.size === 1 ? '' : 's') + ' from the tree';
  if (standaloneAlignmentPath) msg += ' (' + inAlignment + ' of them also from the alignment)';
  msg += '?\n\nThe files on disk don\'t change until you use Save tree / Save alignment.';
  if (!confirm(msg)) return;

  var oldKeys = new Set();
  var oldRooted = window.TreeModel.getRootedTree(graph, graph.rootIdx);
  window.TreeModel.annotateCladeKeys(oldRooted);
  (function walk(node) {
    if (node.cladeKey) oldKeys.add(node.cladeKey);
    node.children.forEach(walk);
  })(oldRooted);

  graph = window.TreeModel.pruneLeaves(graph, marked);
  collapsedClades = remapCladeKeys(collapsedClades, marked, oldKeys, true);
  rotatedClades = remapCladeKeys(rotatedClades, marked, oldKeys, false);
  marked.forEach(function (name) {
    alignmentSeqs.delete(name);
    standaloneDeleted.add(name);
  });
  standaloneMarked.clear();

  renderFromGraph();
  updateStatusLabel();
  updateStandaloneButtons();
}

// Suggested save name: the original file's name with ".pruned" (or
// ".edited", if nothing's been deleted - e.g. just rerooted) before its
// extension, next to the original, so the default never overwrites it.
function suggestedSavePath(originalPath, newExt) {
  var p = window.modules.path;
  var ext = p.extname(originalPath);
  var stem = p.basename(originalPath, ext);
  return p.join(p.dirname(originalPath), stem + (standaloneDeleted.size > 0 ? '.pruned' : '.edited') + (newExt || ext));
}

// "Save tree" - writes the tree as currently shown (its current rooting,
// deleted tips gone) as Newick. A NEXUS original is saved as .nwk, since
// what's written is plain Newick.
async function saveStandaloneTree() {
  if (!graph) return;
  var ext = window.modules.path.extname(standaloneTreePath || '').toLowerCase();
  var newExt = (ext === '.nex' || ext === '.nexus' || ext === '') ? '.nwk' : null;
  try {
    await window.api.saveTextFile({
      title: 'Save Tree',
      defaultPath: suggestedSavePath(standaloneTreePath || 'tree.nwk', newExt),
      filterName: 'Newick tree',
      extensions: ['nwk', 'newick', 'tree', 'tre', 'treefile'],
      content: window.TreeModel.toNewick(graph)
    });
  } catch (err) {
    alert('Could not save tree: ' + err.message);
  }
}

// Drops every record whose ID (the header's first word - the same key
// Alignment.parseFasta uses) is in `names` from raw FASTA text, keeping
// everything else byte-for-byte: other records' full headers (including
// any description after the ID, which parseFasta discards), line
// wrapping, and order.
function filterFastaText(text, names) {
  var out = [];
  var keep = true;
  String(text).split(/(?<=\n)/).forEach(function (line) {
    if (line.charAt(0) === '>') {
      keep = !names.has(line.slice(1).trim().split(/\s+/)[0]);
    }
    if (keep) out.push(line);
  });
  return out.join('');
}

// "Save alignment" - the loaded FASTA file minus every deleted sequence.
async function saveStandaloneAlignment() {
  if (!standaloneAlignmentPath) return;
  try {
    await window.api.saveTextFile({
      title: 'Save Alignment',
      defaultPath: suggestedSavePath(standaloneAlignmentPath),
      filterName: 'FASTA alignment',
      extensions: ['fasta', 'fa', 'faa', 'fna', 'fas', 'afa', 'aln', 'final', 'trimmed'],
      content: filterFastaText(standaloneAlignmentText, standaloneDeleted)
    });
  } catch (err) {
    alert('Could not save alignment: ' + err.message);
  }
}

function setRerootMode(active) {
  rerootMode = active;
  $('#rerootModeToggle').toggleClass('btn-success', active).toggleClass('btn-outline-success', !active);
  $('#svg').toggleClass('reroot-mode', active);
  $('#reroot-banner').toggle(active);
  if (active) setConcatSelectMode(false); // mutually exclusive - see setConcatSelectMode
}

// Sets the ladderize display order absolutely (not a toggle) - see
// nodeOrder's own comment. Toolbar buttons decide for themselves whether a
// click means "turn on" or "back to none" (clicking the already-active one
// switches it off); the app menu's Increasing/Decreasing/Original Order
// items each just want one fixed state regardless of what's current.
function setNodeOrder(order) {
  nodeOrder = order;
  $('#orderNodesAsc').toggleClass('active btn-success', order === 'asc').toggleClass('btn-outline-success', order !== 'asc');
  $('#orderNodesDesc').toggleClass('active btn-success', order === 'desc').toggleClass('btn-outline-success', order !== 'desc');
  renderFromGraph();
}

$(document).ready(function () {
  var $spinner = $('#loading-block');
  var show_spinner = function () { $spinner.show(); };
  var hide_spinner = function () { $spinner.hide(); };

  initDarkMode();

  // Startup mode picker - see appMode's own comment. Fixed for the life of
  // the running app: picking one reveals that mode's own controls
  // (#project-only-controls / #standalone-only-controls) and hides the
  // other's, including the parts of the SHARED toolbar that only make sense
  // in project mode (Final/Untrimmed source, the taxonomy pane - both need
  // project metadata standalone mode doesn't have). There's no way back to
  // this dialog short of relaunching the app.
  function chooseMode(mode) {
    appMode = mode;
    $('#mode-select-overlay').hide();
    var isProject = mode === 'project';
    // .mode-hidden, not .show()/.hide() - see its own CSS comment for why
    // plain jQuery show/hide (which just toggles the inline `display`
    // style) can't reliably win against Bootstrap's !important utility
    // classes some of these elements also carry.
    $('#project-only-controls').toggleClass('mode-hidden', !isProject);
    $('#standalone-only-controls').toggleClass('mode-hidden', isProject);
    $('#alignSourceGroup').toggleClass('mode-hidden', !isProject);
    $('#taxonomy-panel, #taxonomy-resizer').toggleClass('mode-hidden', !isProject);
  }
  $('#mode-select-project').on('click', function () { chooseMode('project'); });
  $('#mode-select-standalone').on('click', function () { chooseMode('standalone'); });

  $('#load-tree-button').on('click', function () {
    show_spinner();
    loadStandaloneTree().then(hide_spinner, hide_spinner);
  });

  $('#load-alignment-button').on('click', function () {
    show_spinner();
    loadStandaloneAlignment().then(hide_spinner, hide_spinner);
  });

  $('#delete-marked-button').on('click', deleteMarkedTips);
  $('#save-tree-button').on('click', saveStandaloneTree);
  $('#save-alignment-button').on('click', saveStandaloneAlignment);

  $('#open-project-button').on("click", function () {
    if (!autoSaveCurrentGeneDecisions()) return; // declined an overwrite - stay put

    show_spinner();
    window.api.openProjectDialog().then(function (dbPath) {
      if (dbPath == null) { hide_spinner(); return; }
      openProject(dbPath, hide_spinner);
    });
  });

  $('#prev-button').on("click", function () {
    if (projectGeneIndex <= 0) return;
    if (!autoSaveCurrentGeneDecisions()) return; // declined an overwrite - stay put

    show_spinner();
    loadProjectGeneAtIndex(projectGeneIndex - 1, hide_spinner);
  });

  // Skips genes marked complete - jumps to the next unparsed or
  // parsed-incomplete one (Previous tree and the gene picker still reach
  // every gene).
  $('#next-button').on("click", function () {
    var nextIdx = nextIncompleteGeneIndex(projectGeneIndex);
    if (nextIdx === -1) return;
    if (!autoSaveCurrentGeneDecisions()) return; // declined an overwrite - stay put

    show_spinner();
    loadProjectGeneAtIndex(nextIdx, hide_spinner);
  });

  $('#complete-button').on("click", function () {
    var gene = projectGenes[projectGeneIndex];
    if (!gene) return;
    setCurrentGeneComplete(!completedGenes.has(gene.id));
  });

  // Jump straight to any gene - same save-before-navigating guard as
  // Prev/Next. Unlike those two, the browser has already visually moved
  // the select to the picked option by the time "change" fires, so a
  // declined overwrite has to explicitly snap it back to the gene that's
  // actually still showing, or the picker would silently lie about which
  // gene is loaded.
  $('#gene-select').on("change", function () {
    var idx = parseInt(this.value, 10);
    if (isNaN(idx) || idx === projectGeneIndex) return;
    if (!autoSaveCurrentGeneDecisions()) {
      this.value = String(projectGeneIndex);
      return;
    }

    show_spinner();
    loadProjectGeneAtIndex(idx, hide_spinner);
  });

  $('#rootMidpoint').on("click", function () {
    if (!graph) return;
    window.TreeModel.midpointRoot(graph);
    renderFromGraph();
  });

  $('#rerootModeToggle').on("click", function () {
    setRerootMode(!rerootMode);
  });

  $('#orderNodesAsc').on("click", function () {
    setNodeOrder(nodeOrder === 'asc' ? 'none' : 'asc');
  });

  $('#orderNodesDesc').on("click", function () {
    setNodeOrder(nodeOrder === 'desc' ? 'none' : 'desc');
  });

  $('#expandAll').on("click", expandAllClades);

  $('#concatSelectModeToggle').on("click", function () {
    setConcatSelectMode(!concatSelectMode);
  });

  $('#useBranchLengths').on("change", function () {
    useBranchLengths = $(this).is(':checked');
    renderFromGraph();
  });

  $('#darkModeToggle').on("change", function () {
    setDarkMode($(this).is(':checked'));
  });

  $('#showAlignment').on("change", function () {
    showAlignment = $(this).is(':checked');
    if (lastLayoutRoot) renderAlignmentPanel(lastLayoutRoot);
    else updateViewLayout();
  });

  function setAlignmentSource(source) {
    if (alignmentSource === source) return;
    // Captured *before* switching - alignmentSeqs is about to be replaced
    // with the new source's data (see loadAlignmentForCurrentGene), and the
    // leftmost column right now might not match
    // alignmentLeftColBySource[alignmentSource]'s own last-recorded value
    // if the user has scrolled since the last render (nothing re-renders
    // on plain scrolling of the sequence panel - see AlignmentRenderer's
    // own scroll handling). Written back into alignmentLeftColBySource for
    // the source being LEFT here too, same reason - so coming back to it
    // later restores exactly this position, not whatever it happened to
    // hold from before this last bit of scrolling.
    var mapFrom = {
      seqs: alignmentSeqs,
      col: Math.max(1, Math.floor(document.getElementById('alignment-scroll').scrollLeft / window.AlignmentRenderer.COL_WIDTH) + 1)
    };
    alignmentLeftColBySource[alignmentSource] = mapFrom.col;
    alignmentSource = source;
    $('#alignSourceFinal').toggleClass('active btn-success', source === 'final').toggleClass('btn-outline-success', source !== 'final');
    $('#alignSourceAln').toggleClass('active btn-success', source === 'aln').toggleClass('btn-outline-success', source !== 'aln');
    loadAlignmentForCurrentGene(mapFrom);
  }

  $('#alignSourceFinal').on('click', function () { setAlignmentSource('final'); });
  $('#alignSourceAln').on('click', function () { setAlignmentSource('aln'); });

  // Both just (re-)load a record into the live checkmarks - see
  // applyTaggingFromStore - discarding whatever's currently on screen in
  // favor of that record's answer, then leave the checkmarks exactly as
  // editable as they always are. The active highlight just tracks which
  // one you loaded most recently, not a mode you're "in".
  $('#taggingViewUnparsed').on('click', function () {
    loadUnparsedTaggingForCurrentGene();
    $('#taggingViewUnparsed').toggleClass('active btn-success', true).toggleClass('btn-outline-success', false);
    $('#taggingViewParsed').toggleClass('active btn-success', false).toggleClass('btn-outline-success', true);
  });
  $('#taggingViewParsed').on('click', function () {
    if (!loadParsedTaggingForCurrentGene()) return;
    $('#taggingViewParsed').toggleClass('active btn-success', true).toggleClass('btn-outline-success', false);
    $('#taggingViewUnparsed').toggleClass('active btn-success', false).toggleClass('btn-outline-success', true);
  });

  // Zoom by changing the SVG element's pixel width relative to its native
  // size (height is auto + viewBox, so it scales proportionally and the
  // scrollable area grows with it). Pixel-based, not percentage-of-
  // container, so 100% means the tree's actual native size rather than
  // "however wide the panel happens to be" - #svg scrolls horizontally
  // once the tree is wider than the panel, instead of shrinking to fit.
  window.applyZoom = function () {
    if (svgInfo && svgInfo.width) {
      $("#svg > svg").css({width: (svgInfo.width * treeScale) + "px"});
    }
  };

  // Zooming the tree changes every leaf's actual on-screen y (both width
  // and height scale together, since height:auto preserves the SVG's
  // aspect ratio) - the taxonomy and alignment panels both have to be
  // redrawn at the same treeScale or their rows drift out of sync with the
  // tree's; setTreeScale() below does both.

  // The slider is logarithmic - its value is log2(treeScale) * 100 - so
  // each notch is the same relative step whether zoomed in or out, and
  // 100% sits at value 0. Its min/max (in index.html) are the zoom limits.
  var ZOOM_MIN = Math.pow(2, $("#zoomSlider").attr("min") / 100);
  var ZOOM_MAX = Math.pow(2, $("#zoomSlider").attr("max") / 100);
  var realignFrame = null;

  // Set the zoom, keeping the tree point under (clientX, clientY) fixed on
  // screen when an anchor is given (wheel/pinch). Horizontally that's #svg's
  // own scroll, vertically the page's. The taxonomy/alignment redraw is
  // deferred to the next frame so a fast pinch doesn't redraw them per event.
  function setTreeScale(newScale, anchor) {
    newScale = Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, newScale));
    if (newScale === treeScale) return;
    var ratio = newScale / treeScale;
    var svgPane = document.getElementById("svg");
    var before = svgPane.getBoundingClientRect();
    treeScale = newScale;
    applyZoom();
    if (anchor) {
      var offsetX = anchor.clientX - before.left;
      if (offsetX >= 0 && offsetX <= before.width) {
        svgPane.scrollLeft = (svgPane.scrollLeft + offsetX) * ratio - offsetX;
      }
      var offsetY = anchor.clientY - before.top;
      window.scrollBy(0, offsetY * ratio - offsetY);
    }
    $("#zoomSlider").val(Math.round(Math.log2(treeScale) * 100));
    $("#zoomReset").text(Math.round(treeScale * 100) + "%");
    if (realignFrame === null) {
      realignFrame = requestAnimationFrame(function () {
        realignFrame = null;
        if (lastLayoutRoot) {
          renderTaxonomyPanel(lastLayoutRoot);
          renderAlignmentPanel(lastLayoutRoot);
        }
      });
    }
  }

  $("#zoomSlider").on("input", function () { setTreeScale(Math.pow(2, this.value / 100)); });
  $("#zoomReset").on("click", function () { setTreeScale(1.0); });

  // Trackpad pinch arrives as a wheel event with ctrlKey set (Chromium);
  // a mouse wheel zooms with Ctrl or Cmd held. Plain scrolling still
  // scrolls. Mouse-wheel notches (deltaY ~100) are clamped so one notch is
  // a ~35% step rather than a jump, while pinch's small deltas stay smooth.
  document.getElementById("view-row").addEventListener("wheel", function (e) {
    if (!(e.ctrlKey || e.metaKey) || !svgInfo) return;
    e.preventDefault();
    var delta = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaY;
    delta = Math.max(-30, Math.min(30, delta));
    setTreeScale(treeScale * Math.exp(-delta * 0.01), {clientX: e.clientX, clientY: e.clientY});
  }, {passive: false});

  // Export as PDF - the tree exactly as currently drawn (rooting, node
  // order, colors, tagging marks, dark/light background), at its native
  // size regardless of zoom; main.js's parasorter:export_pdf does the actual
  // printing. Exports a clone with the in-app-only bits stripped: search
  // highlights, and the <title> hover tooltips (which some PDF viewers
  // would otherwise surface as stray annotations/text).
  function exportTreePdf() {
    if (!svgInfo || !svgInfo.svgEl) return;
    var clone = svgInfo.svgEl.cloneNode(true);
    clone.removeAttribute('style');
    clone.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
    clone.setAttribute('width', svgInfo.width);
    clone.setAttribute('height', svgInfo.height);
    clone.style.backgroundColor = svgInfo.svgEl.style.backgroundColor;
    _.each(clone.querySelectorAll('.find-highlight, title'), function (el) { el.parentNode.removeChild(el); });

    var defaultName = (title || 'tree').replace(/[\\/:*?"<>|]+/g, '_');
    window.api.exportPdf({
      svg: new XMLSerializer().serializeToString(clone),
      width: svgInfo.width,
      height: svgInfo.height,
      defaultName: defaultName
    }).catch(function (err) {
      alert('Could not export PDF: ' + (err && err.message ? err.message : err));
    });
  }

  $('#exportPdf').on('click', exportTreePdf);
  window.menuApi.onExportPdf(exportTreePdf);

  // Print Screen - unlike exportTreePdf, only what's visible right now (at
  // the current zoom/scroll): the panes below the sticky #header, from the
  // window's left edge across the tree and as far right as the pane chosen
  // in #print-screen-modal. 'taxonomy'/'alignment' fall back to the
  // nearest pane that's actually showing, the same way the modal hides
  // their options. The modal itself and the floating #status-banners are
  // hidden before the capture - either would otherwise land in the shot.
  var printScreenPanes = 'taxonomy'; // last choice, kept for the session

  function isPaneShowing(id) {
    var $el = $('#' + id);
    return $el.is(':visible') && $el[0].getBoundingClientRect().width > 0;
  }

  function openPrintScreenModal() {
    if (!svgInfo) return;
    var showing = {tree: true, taxonomy: isPaneShowing('taxonomy-panel'), alignment: isPaneShowing('alignment-panel')};
    var $modal = $('#print-screen-modal');
    $modal.find('.print-screen-option').each(function () {
      var needs = $(this).data('needs');
      $(this).toggle(!needs || showing[needs]);
    });
    // Alignment with no taxonomy pane (standalone mode) still reads as
    // "tree and alignment", not a taxonomy that isn't there.
    $modal.find('[data-needs="alignment"]').contents().last()[0].textContent =
      showing.taxonomy ? ' Tree, taxonomy and alignment' : ' Tree and alignment';
    var choice = showing[printScreenPanes] ? printScreenPanes : 'tree';
    $modal.find('input[name="printScreenPanes"][value="' + choice + '"]').prop('checked', true);
    $modal.css('display', 'flex');
    $('#print-screen-save').focus();
  }

  function closePrintScreenModal() {
    $('#print-screen-modal').hide();
  }

  function printScreenPdf(panes) {
    var top = Math.max(0, document.getElementById('header').getBoundingClientRect().bottom);
    var bottom = Math.min(window.innerHeight, document.getElementById('view-row').getBoundingClientRect().bottom);

    var rightEl;
    if (panes === 'alignment' && isPaneShowing('alignment-panel')) rightEl = document.getElementById('alignment-panel');
    else if (panes !== 'tree' && isPaneShowing('taxonomy-panel')) rightEl = document.getElementById('taxonomy-panel');
    else rightEl = document.getElementById('svg');
    var right = Math.min(document.documentElement.clientWidth, rightEl.getBoundingClientRect().right);

    var rect = {x: 0, y: Math.round(top), width: Math.round(right), height: Math.round(bottom - top)};
    if (rect.width <= 0 || rect.height <= 0) return;

    var $banners = $('#status-banners');
    $banners.css('visibility', 'hidden');
    var defaultName = (title || 'tree').replace(/[\\/:*?"<>|]+/g, '_') + ' (screen)';
    // Two frames so the closed modal and hidden banners are actually
    // repainted away before main.js captures the window.
    requestAnimationFrame(function () { requestAnimationFrame(function () {
      window.api.printScreen({rect: rect, defaultName: defaultName})
        .catch(function (err) {
          alert('Could not print screen to PDF: ' + (err && err.message ? err.message : err));
        })
        .then(function () { $banners.css('visibility', ''); });
    }); });
  }

  $('#print-screen-save').on('click', function () {
    printScreenPanes = $('input[name="printScreenPanes"]:checked').val() || 'tree';
    closePrintScreenModal();
    printScreenPdf(printScreenPanes);
  });
  $('#print-screen-cancel, #print-screen-close').on('click', closePrintScreenModal);
  $('#print-screen-modal').on('click', function (e) { if (e.target === this) closePrintScreenModal(); });
  $(document).on('keydown', function (e) {
    if (e.key === 'Escape' && $('#print-screen-modal').is(':visible')) closePrintScreenModal();
  });

  $('#printScreen').on('click', openPrintScreenModal);
  window.menuApi.onPrintScreen(openPrintScreenModal);

  // Drag #view-resizer to resize the tree pane; #alignment-panel (flex: 1)
  // just absorbs whatever width neither #svg nor #taxonomy-panel uses.
  var $viewRow = $('#view-row');
  var $treePane = $('#svg');
  var MIN_PANE_WIDTH = 150;

  $('#view-resizer').on('mousedown', function (e) {
    e.preventDefault();
    var startX = e.pageX;
    var startWidth = $treePane[0].getBoundingClientRect().width;

    $('body').addClass('resizing-view');

    function onMouseMove(moveEvent) {
      var delta = moveEvent.pageX - startX;
      var rowWidth = $viewRow[0].getBoundingClientRect().width;
      var resizerWidth = $('#view-resizer')[0].getBoundingClientRect().width;
      // #taxonomy-panel is a fixed width of its own (see #taxonomy-resizer
      // below) that this drag doesn't touch - reserved here the same way
      // MIN_PANE_WIDTH reserves room for #alignment-panel, so growing #svg
      // can't squeeze the taxonomy pane out of the row.
      var taxonomyReserved = $('#taxonomy-panel')[0].getBoundingClientRect().width + $('#taxonomy-resizer')[0].getBoundingClientRect().width;
      var maxWidth = Math.max(MIN_PANE_WIDTH, rowWidth - resizerWidth - taxonomyReserved - MIN_PANE_WIDTH);
      var newWidth = Math.min(maxWidth, Math.max(MIN_PANE_WIDTH, startWidth + delta));
      treePaneWidthPx = newWidth;
      $treePane.css('flex', '0 0 ' + newWidth + 'px');
    }

    function onMouseUp() {
      $(document).off('mousemove', onMouseMove);
      $(document).off('mouseup', onMouseUp);
      $('body').removeClass('resizing-view');
    }

    $(document).on('mousemove', onMouseMove);
    $(document).on('mouseup', onMouseUp);
  });

  // Drag #taxonomy-resizer to resize the taxonomy pane, the same way
  // #view-resizer resizes the tree pane just above - #taxonomy-panel sits
  // between #svg and #alignment-panel, so this is the seam between it and
  // whichever of those is the flex:1 pane absorbing the change.
  // #taxonomy-panel itself is never tied to showAlignment (see
  // updateViewLayout - unlike #alignment-panel, it stays visible whether or
  // not the alignment panel is shown), so this resizer works the same in
  // both cases: #alignment-panel (flex: 1) absorbs it when shown; #svg
  // (flex: 1 1 auto in that state - see updateViewLayout) does otherwise.
  var $taxonomyPane = $('#taxonomy-panel');
  var MIN_TAXONOMY_WIDTH = 0;

  $('#taxonomy-resizer').on('mousedown', function (e) {
    e.preventDefault();
    var startX = e.pageX;
    var startWidth = $taxonomyPane[0].getBoundingClientRect().width;

    $('body').addClass('resizing-taxonomy');

    function onMouseMove(moveEvent) {
      var delta = moveEvent.pageX - startX;
      var rowWidth = $viewRow[0].getBoundingClientRect().width;
      var resizerWidth = $('#taxonomy-resizer')[0].getBoundingClientRect().width;
      // #svg is a fixed width here only while the alignment panel is shown
      // (#view-resizer sits between the two, and is hidden along with
      // #alignment-panel otherwise - see updateViewLayout) - reserved from
      // rowWidth like any other fixed sibling in that case. Otherwise #svg
      // is itself the flex:1 pane absorbing this pane's growth, same as
      // #alignment-panel does when shown - reserve MIN_PANE_WIDTH for
      // whichever one that is, so it can't be squeezed to nothing.
      var fixedSiblingsWidth = showAlignment
        ? $treePane[0].getBoundingClientRect().width + $('#view-resizer')[0].getBoundingClientRect().width
        : 0;
      var maxWidth = Math.max(MIN_TAXONOMY_WIDTH, rowWidth - fixedSiblingsWidth - resizerWidth - MIN_PANE_WIDTH);
      var newWidth = Math.min(maxWidth, Math.max(MIN_TAXONOMY_WIDTH, startWidth + delta));
      taxonomyPaneWidthPx = newWidth;
      $taxonomyPane.css('width', newWidth + 'px');
    }

    function onMouseUp() {
      $(document).off('mousemove', onMouseMove);
      $(document).off('mouseup', onMouseUp);
      $('body').removeClass('resizing-taxonomy');
    }

    $(document).on('mousemove', onMouseMove);
    $(document).on('mouseup', onMouseUp);
  });

  // Drag #names-resizer to resize the alignment-names pane - down to fully
  // collapsed if dragged all the way, since #names-resizer itself (unlike
  // the pane it's attached to) never disappears, so there's always
  // something to grab to bring it back. #alignment-scroll (flex: 1)
  // absorbs whatever width it doesn't use, same relationship #view-resizer
  // has with the tree pane above. #alignment-ruler-spacer is kept in sync
  // live too (not just on the next render), so the ruler doesn't visibly
  // lag behind while dragging - and the edge ticks (ResizeObserver-driven,
  // see AlignmentRenderer) pick up #alignment-scroll's own resulting width
  // change for free, no extra wiring needed here for those.
  var $bodyRow = $('#alignment-body-row');
  var $namesPane = $('#alignment-names');
  var $rulerSpacer = $('#alignment-ruler-spacer');
  var MIN_NAMES_WIDTH = 0;
  // A much smaller floor than MIN_PANE_WIDTH (150, calibrated for the tree
  // vs. whole-alignment-panel split above) - this is a far finer-grained
  // divide, and 150px reserved for the sequence pane can already exceed
  // what's left of a modest window once a long name has widened the names
  // pane to its default fit-content size, clamping the very first drag
  // backward before the user's own movement is even applied.
  var MIN_SEQUENCE_WIDTH = 60;

  $('#names-resizer').on('mousedown', function (e) {
    e.preventDefault();
    var startX = e.pageX;
    var startWidth = $namesPane[0].getBoundingClientRect().width;

    $('body').addClass('resizing-names');

    function onMouseMove(moveEvent) {
      // Flipped from #view-resizer's delta: the names pane sits to the
      // *right* of its resizer, so dragging left (not right) is what grows it.
      var delta = startX - moveEvent.pageX;
      var rowWidth = $bodyRow[0].getBoundingClientRect().width;
      var resizerWidth = $('#names-resizer')[0].getBoundingClientRect().width;
      // Never less than startWidth: the pane's default fit-content width can
      // already exceed rowWidth - resizerWidth - MIN_SEQUENCE_WIDTH on a
      // modest window (a long name, a narrow tree/alignment split) - without
      // this, beginning a drag from there would immediately snap the pane
      // narrower before the user's own movement is even applied.
      var maxWidth = Math.max(MIN_NAMES_WIDTH, startWidth, rowWidth - resizerWidth - MIN_SEQUENCE_WIDTH);
      var newWidth = Math.min(maxWidth, Math.max(MIN_NAMES_WIDTH, startWidth + delta));
      namesPaneWidthPx = newWidth;
      $namesPane.css('width', newWidth + 'px');
      $rulerSpacer.css('width', newWidth + 'px');
    }

    function onMouseUp() {
      $(document).off('mousemove', onMouseMove);
      $(document).off('mouseup', onMouseUp);
      $('body').removeClass('resizing-names');
    }

    $(document).on('mousemove', onMouseMove);
    $(document).on('mouseup', onMouseUp);
  });

  $("button").on("click", function () { this.blur(); });

  // Search bar - always visible in the toolbar (see #find-bar in
  // index.html/styles.css), rather than a Cmd/Ctrl+F popover.
  var $findInput = $('#find-input');
  var $findCount = $('#find-count');

  var SVG_NS = 'http://www.w3.org/2000/svg';
  var FIND_COLOR = '#ffff00';
  var FIND_ACTIVE_COLOR = '#ff9632';

  var findMatches = [];
  var findRects = [];
  var findActiveIndex = -1;

  function clearFindHighlights() {
    _.each(findRects, function (rect) {
      if (rect.parentNode) rect.parentNode.removeChild(rect);
    });
    findMatches = [];
    findRects = [];
    findActiveIndex = -1;
  }

  function updateFindCount() {
    if (findMatches.length === 0) {
      $findCount.text('0/0');
    } else {
      $findCount.text((findActiveIndex + 1) + '/' + findMatches.length);
    }
  }

  function highlightMatch(textEl) {
    var bbox = textEl.getBBox();
    var rect = document.createElementNS(SVG_NS, 'rect');
    rect.setAttribute('x', bbox.x - 1);
    rect.setAttribute('y', bbox.y - 1);
    rect.setAttribute('width', bbox.width + 2);
    rect.setAttribute('height', bbox.height + 2);
    rect.setAttribute('fill', FIND_COLOR);
    rect.setAttribute('class', 'find-highlight'); // exportTreePdf leaves these out
    textEl.parentNode.insertBefore(rect, textEl);
    return rect;
  }

  function setActiveMatch(index) {
    if (findMatches.length === 0) return;
    if (index < 0) index = findMatches.length - 1;
    if (index >= findMatches.length) index = 0;

    if (findActiveIndex >= 0 && findRects[findActiveIndex]) {
      findRects[findActiveIndex].setAttribute('fill', FIND_COLOR);
    }
    findActiveIndex = index;
    findRects[findActiveIndex].setAttribute('fill', FIND_ACTIVE_COLOR);
    findMatches[findActiveIndex].scrollIntoView({block: 'center', inline: 'center'});
    updateFindCount();
  }

  function runFind() {
    var text = $findInput.val().toLowerCase();
    clearFindHighlights();

    if (text.length < 2) { $findCount.text(''); return; }

    // A collapsed row matches if any tip hidden inside it does - see
    // TreeRenderer's data-search attribute on .collapsed-label.
    $('#svg text.tip-label, #svg text.collapsed-label').each(function () {
      var haystack = this.getAttribute('data-search') || $(this).text();
      if (haystack.toLowerCase().indexOf(text) !== -1) {
        findMatches.push(this);
        findRects.push(highlightMatch(this));
      }
    });

    if (findMatches.length > 0) setActiveMatch(0);
    else updateFindCount();
  }

  function clearFind() {
    $findInput.val('');
    $findCount.text('');
    clearFindHighlights();
  }

  // See refreshFind's own comment (near the top of the file) for why
  // renderFromGraph needs this hook rather than calling runFind directly.
  refreshFind = runFind;

  $findInput.on('input', runFind);

  $('#find-next').on('click', function () { setActiveMatch(findActiveIndex + 1); $findInput.focus(); });
  $('#find-prev').on('click', function () { setActiveMatch(findActiveIndex - 1); $findInput.focus(); });

  $findInput.on('keydown', function (e) {
    if (e.key === 'Enter') setActiveMatch(findActiveIndex + (e.shiftKey ? -1 : 1));
    // Bar is always visible now, so there's nothing to close - Escape just
    // clears whatever's typed, same as it would in a browser's find box.
    if (e.key === 'Escape' && $findInput.val()) clearFind();
  });

  $('#group-preview-close').on('click', closeGroupPreviewModal);

  // Preview zoom: buttons step by 1.5x around the view's center; Ctrl/Cmd+
  // scroll (or trackpad pinch) zooms smoothly around the mouse, same
  // gesture and step clamping as the main tree's own zoom below.
  var GROUP_PREVIEW_ZOOM_STEP = 1.5;
  function currentGroupPreviewColWidth() { return groupPreviewColWidth || window.AlignmentRenderer.COL_WIDTH; }
  $('#group-preview-zoom-in').on('click', function () { setGroupPreviewColWidth(currentGroupPreviewColWidth() * GROUP_PREVIEW_ZOOM_STEP); });
  $('#group-preview-zoom-out').on('click', function () { setGroupPreviewColWidth(currentGroupPreviewColWidth() / GROUP_PREVIEW_ZOOM_STEP); });
  $('#group-preview-zoom-reset').on('click', function () { setGroupPreviewColWidth(window.AlignmentRenderer.COL_WIDTH); });
  $('#group-preview-zoom-fit').on('click', fitGroupPreviewZoom);
  document.getElementById('group-preview-scroll').addEventListener('wheel', function (e) {
    if (!(e.ctrlKey || e.metaKey) || !groupPreviewState) return;
    e.preventDefault();
    e.stopPropagation();
    var delta = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaY;
    delta = Math.max(-30, Math.min(30, delta));
    var anchorPx = e.clientX - this.getBoundingClientRect().left;
    setGroupPreviewColWidth(currentGroupPreviewColWidth() * Math.exp(-delta * 0.01), anchorPx);
  }, {passive: false});
  updateGroupPreviewZoomLabel();
  // Clicking the dimmed backdrop closes it too - but only a click that
  // lands on the overlay itself, not one that started inside the panel
  // and bubbled up (e.target === this rules that out).
  $('#group-preview-modal').on('click', function (e) { if (e.target === this) closeGroupPreviewModal(); });

  $(document).on('keydown', function (e) {
    if (e.key === 'Escape' && $('#group-preview-modal').is(':visible')) closeGroupPreviewModal();
  });

  // Bar is always on-screen already - Cmd/Ctrl+F just jumps focus to it
  // and selects whatever's there, ready to type over.
  window.menuApi.onFind(function () { $findInput.focus().select(); });
  // Cmd/Ctrl+O is global regardless of mode - a no-op outside project mode
  // (including before a mode is even picked), where there's no
  // #open-project-button click to forward it to.
  window.menuApi.onOpenProject(function () { if (appMode === 'project') $('#open-project-button').click(); });
  window.menuApi.onRootMidpoint(function () { $('#rootMidpoint').click(); });
  window.menuApi.onToggleRerootMode(function () { setRerootMode(!rerootMode); });
  window.menuApi.onOrderNodesAsc(function () { setNodeOrder('asc'); });
  window.menuApi.onOrderNodesDesc(function () { setNodeOrder('desc'); });
  window.menuApi.onOrderNodesNone(function () { setNodeOrder('none'); });
  window.menuApi.onExpandAll(expandAllClades);
  window.menuApi.onToggleConcatSelectMode(function () { setConcatSelectMode(!concatSelectMode); });
});
