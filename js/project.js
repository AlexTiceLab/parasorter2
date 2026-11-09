'use strict';

// "Project" mode: instead of opening one treefile (+ an optional per-tree
// tree_colors.tsv), point ParaSorter at a PhyloFisher-style database
// directory:
//
//   <project>/
//     metadata.tsv        Unique ID -> info for taxa already in the database
//     input_metadata.tsv  Unique ID -> info for new/candidate taxa
//     tree_colors.tsv     Higher Taxonomy -> color (shared across all genes)
//     trees/
//       <gene>.treefile         the gene tree (Newick, what gets rendered) -
//                                older projects use <gene>.raxml.support
//                                instead, still recognized
//       <gene>.final            alignment used to build the tree
//       <gene>.trimmed          more stringently trimmed alignment
//
// Tip names in a gene tree resolve to a taxon one of two ways:
//   - an exact match against metadata.tsv's Unique ID (a taxon already in
//     the database, one sequence per gene, no suffix), or
//   - `<Unique ID>_<rest>` where the part before the first underscore
//     matches metadata.tsv or (more commonly) input_metadata.tsv - a
//     specific hit found for that taxon (candidate taxa can have several
//     hits per gene, tagged with a numeric id / search method / quality
//     code, e.g. "Barthesp_10422_HMM_q1n").
//
// Color comes from a two-hop join: tip -> Unique ID -> Higher Taxonomy ->
// tree_colors.tsv. Candidate taxa's Higher Taxonomy is often a tentative,
// asterisked placement (e.g. "Rhizaria*") that has no assigned color yet -
// those tips simply render uncolored until tree_colors.tsv is updated.

window.Project = (function () {

  function parseTsv(text) {
    const lines = String(text).split(/\r?\n/).filter(function (l) { return l.trim() !== ''; });
    if (lines.length === 0) return { header: [], rows: [] };
    const header = lines[0].split('\t').map(function (h) { return h.trim(); });
    const rows = lines.slice(1).map(function (line) { return line.split('\t'); });
    return { header: header, rows: rows };
  }

  // metadata.tsv: Unique ID, Long Name, Higher Taxonomy, Lower Taxonomy,
  // Data Type, Source
  function parseMetadataTsv(text) {
    const map = new Map();
    const parsed = parseTsv(text);
    const idIdx = parsed.header.indexOf('Unique ID');
    const longNameIdx = parsed.header.indexOf('Long Name');
    const higherIdx = parsed.header.indexOf('Higher Taxonomy');
    const lowerIdx = parsed.header.indexOf('Lower Taxonomy');
    const dataTypeIdx = parsed.header.indexOf('Data Type');
    const sourceIdx = parsed.header.indexOf('Source');
    if (idIdx === -1) return map;

    parsed.rows.forEach(function (cols) {
      const id = (cols[idIdx] || '').trim();
      if (!id) return;
      map.set(id, {
        uniqueId: id,
        longName: longNameIdx === -1 ? '' : (cols[longNameIdx] || '').trim(),
        higherTaxonomy: higherIdx === -1 ? '' : (cols[higherIdx] || '').trim(),
        lowerTaxonomy: lowerIdx === -1 ? '' : (cols[lowerIdx] || '').trim(),
        dataType: dataTypeIdx === -1 ? '' : (cols[dataTypeIdx] || '').trim(),
        source: sourceIdx === -1 ? '' : (cols[sourceIdx] || '').trim()
      });
    });

    return map;
  }

  // input_metadata.tsv: Location, File Name, Unique ID, Higher Taxonomy,
  // Lower Taxonomy, Blast Seed, Long Name, Data Type, Source
  function parseInputMetadataTsv(text) {
    const map = new Map();
    const parsed = parseTsv(text);
    const idIdx = parsed.header.indexOf('Unique ID');
    const longNameIdx = parsed.header.indexOf('Long Name');
    const higherIdx = parsed.header.indexOf('Higher Taxonomy');
    const lowerIdx = parsed.header.indexOf('Lower Taxonomy');
    const dataTypeIdx = parsed.header.indexOf('Data Type');
    const sourceIdx = parsed.header.indexOf('Source');
    if (idIdx === -1) return map;

    parsed.rows.forEach(function (cols) {
      const id = (cols[idIdx] || '').trim();
      if (!id) return;
      map.set(id, {
        uniqueId: id,
        longName: longNameIdx === -1 ? '' : (cols[longNameIdx] || '').trim(),
        higherTaxonomy: higherIdx === -1 ? '' : (cols[higherIdx] || '').trim(),
        lowerTaxonomy: lowerIdx === -1 ? '' : (cols[lowerIdx] || '').trim(),
        dataType: dataTypeIdx === -1 ? '' : (cols[dataTypeIdx] || '').trim(),
        source: sourceIdx === -1 ? '' : (cols[sourceIdx] || '').trim()
      });
    });

    return map;
  }

  // tree_colors.tsv (project format): a header row, then Taxonomy<TAB>Color.
  function parseTaxonomyColorsTsv(text) {
    const map = new Map();
    const parsed = parseTsv(text);
    let taxIdx = parsed.header.indexOf('Taxonomy');
    let colorIdx = parsed.header.indexOf('Color');
    if (taxIdx === -1) taxIdx = 0;
    if (colorIdx === -1) colorIdx = 1;

    parsed.rows.forEach(function (cols) {
      const taxonomy = (cols[taxIdx] || '').trim();
      const rawColor = (cols[colorIdx] || '').trim();
      if (!taxonomy || !rawColor) return;

      // Resolves matplotlib/CSS4 names (and hex codes) to a plain
      // "#rrggbb" before this ever reaches Snap.svg's fill attribute - see
      // ColorTsv.resolveColor for why (a bad name like "LightViolet", not
      // a real color in CSS or matplotlib, would otherwise crash the
      // renderer instead of just failing to resolve here).
      const resolved = window.ColorTsv.resolveColor(rawColor);
      if (resolved) {
        map.set(taxonomy, resolved);
      } else {
        console.warn('tree_colors.tsv: "' + rawColor + '" for "' + taxonomy + '" is not a recognized color - skipping.');
      }
    });

    return map;
  }

  // Resolves a raw tip name to the taxon record it belongs to. A tip is
  // either the bare Unique ID (one sequence per gene, no suffix - the
  // established, single-copy case), or a specific hit tagged onto the
  // Unique ID with one of two suffix conventions used across
  // sgt_constructor outputs:
  //   - "<UniqueID>..p<N>"        - the paralog-numbering convention
  //     (note the literal "p" - a bare "..N" with no "p" is a malformed/
  //     legacy variant and is not matched here on purpose)
  //   - "<UniqueID>_<N>_<method>_q<tier><n|c>" - the HMM/SBH/BBH hit
  //     naming convention (e.g. "Barthesp_10422_HMM_q1n")
  // ("<Long Name>_<coverage>@<Unique ID>" is NOT an input convention this
  // resolves - that's a display label THIS app constructs for the bare-ID
  // case, matching what forest.py's own SVG renderer does; see
  // buildDisplayLabelMap.)
  // Returns null if nothing matches.
  function resolveTip(tipName, dbTaxa, inputTaxa) {
    if (dbTaxa.has(tipName)) {
      return { uniqueId: tipName, source: 'db', info: dbTaxa.get(tipName) };
    }

    const dotPIdx = tipName.indexOf('..p');
    if (dotPIdx > 0) {
      const prefix = tipName.slice(0, dotPIdx);
      if (dbTaxa.has(prefix)) return { uniqueId: prefix, source: 'db', info: dbTaxa.get(prefix) };
      if (inputTaxa.has(prefix)) return { uniqueId: prefix, source: 'input', info: inputTaxa.get(prefix) };
    }

    const underscoreIdx = tipName.indexOf('_');
    if (underscoreIdx > 0) {
      const prefix = tipName.slice(0, underscoreIdx);
      if (dbTaxa.has(prefix)) return { uniqueId: prefix, source: 'db', info: dbTaxa.get(prefix) };
      if (inputTaxa.has(prefix)) return { uniqueId: prefix, source: 'input', info: inputTaxa.get(prefix) };
    }

    return null;
  }

  // Builds the tip-name -> color Map that TreeRenderer.render() expects,
  // by resolving each tip to a taxon and looking its Higher Taxonomy up in
  // the taxonomy-colors map. tree_colors.tsv represents established
  // classifications for taxa already in the database - so only tips that
  // resolve to metadata.tsv (source: 'db') get a color. Candidate taxa
  // (source: 'input') are deliberately left uncolored even when their
  // Higher Taxonomy happens to match an entry (e.g. an unasterisked
  // placement like "Metamonada") - they haven't been vetted into the
  // database yet, so they shouldn't read as an established clade.
  function buildColorMap(tipNames, dbTaxa, inputTaxa, taxonomyColors) {
    const colorMap = new Map();

    tipNames.forEach(function (tip) {
      const resolved = resolveTip(tip, dbTaxa, inputTaxa);
      if (!resolved || resolved.source !== 'db' || !resolved.info.higherTaxonomy) return;
      const color = taxonomyColors.get(resolved.info.higherTaxonomy);
      if (color) colorMap.set(tip, color);
    });

    return colorMap;
  }

  // Builds the tip-name -> tooltip text Map (Long Name + Higher Taxonomy),
  // so cryptic tip names like "Barthesp_10422_HMM_q1n" are identifiable
  // on hover.
  function buildTooltipMap(tipNames, dbTaxa, inputTaxa) {
    const tooltipMap = new Map();

    tipNames.forEach(function (tip) {
      const resolved = resolveTip(tip, dbTaxa, inputTaxa);
      if (!resolved) return;
      const info = resolved.info;
      const bits = [info.longName, info.higherTaxonomy].filter(Boolean);
      if (resolved.source === 'input') bits.push('candidate taxon');
      if (bits.length) tooltipMap.set(tip, bits.join(' — '));
    });

    return tooltipMap;
  }

  // The quality-tier suffix of the HMM/SBH/BBH hit-naming convention -
  // "_<method>_q<tier><n|c>" at the very end of the tip name, e.g.
  // "_HMM_q1n" in "Barthesp_10422_HMM_q1n". Capture groups: method (e.g.
  // "HMM"), tier digits (e.g. "1"), and the trailing n/c code.
  const HIT_QUALITY_RE = /_([A-Za-z0-9]+)_q(\d+)([nc])$/i;

  // Builds the single "<Long Name>_...@..." label PhyloFisher's own
  // forest.py constructs for a tip, for the three cases where forest.py
  // swaps in a constructed label instead of the raw tip name
  // (forest.py:303-374, format_leaves() and its three branches). Shared by
  // buildDisplayLabelMap (what the tree/alignment panel render) and
  // buildGeneTagging (what the auto-tagging tsv uses) so the two can never
  // disagree on what a given tip's label looks like. Returns null if `tip`
  // doesn't match any of the three conventions, has no metadata match, or
  // has no entry in `coverageMap` (e.g. no .trimmed for this gene - see
  // Alignment.computeCoverage). The three cases:
  //   - kind: 'ortholog' (ortho_from_meta(), :365-373) - an exact bare-
  //     Unique-ID match, e.g. "Pedoelon". text is
  //     "<Long Name>_<coverage>@<Unique ID>", e.g.
  //     "Pedospumella elongata_1.0@Pedoelon".
  //   - kind: 'paralog' (para_from_meta(), :352-362) - the
  //     "<Unique ID>..p<N>" convention, e.g. "Pelasubv..p168950". text is
  //     "<Long Name>_<coverage>@<Unique ID>..p<N>" - the "@" is still
  //     followed by the tip's FULL raw name, suffix included, not just the
  //     bare Unique ID (forest.py's own `org` variable there IS the full
  //     name), e.g. "Pelagococcus subviridis_1.0@Pelasubv..p168950".
  //   - kind: 'addition' (org_in_add(), :321-349) - a hit for a new/
  //     candidate taxon not yet in the database, "<Unique ID>_<N>_
  //     <method>_q<tier><n|c>", e.g. "MicrTL01_5522_SBH_q1n". text is
  //     "<Long Name>_<method>_q<tier><n|c>_<coverage>@<Unique ID>" - note
  //     only the BARE Unique ID follows the "@" here, unlike the paralog
  //     case (forest.py's own org_in_add() drops the hit's numeric id and
  //     keeps only method+tier+coverage), e.g.
  //     "Microcorycia sp._SBH_q1n_0.83@MicrTL01". `tier` (the quality-tier
  //     number, e.g. 1) is included alongside for callers that need it
  //     (buildGeneTagging's mode assignment) without re-parsing the tip
  //     name a second time.
  // `coverage` is the tip's own non-gap length in the gene's .trimmed
  // alignment divided by the alignment's width, keyed by the tip's own
  // full raw name in every case (forest.py's len_dict is always keyed by
  // `org`, the full leaf name it's currently formatting) - not
  // resolveTip's job.
  function buildForestLabel(tip, dbTaxa, inputTaxa, coverageMap) {
    const coverage = coverageMap.get(tip);
    if (coverage == null) return null;
    // Python's round(x, 2) stringifies with at least one decimal digit
    // (e.g. "1.0", never bare "1") but no forced trailing zero beyond
    // that (e.g. "0.8", never "0.80") - match it so a coverage of
    // exactly 1 reads "1.0@..." like forest.py's own output would.
    const coverageStr = String(coverage).indexOf('.') === -1 ? coverage + '.0' : String(coverage);

    if (dbTaxa.has(tip)) {
      const info = dbTaxa.get(tip);
      if (!info.longName) return null;
      return {
        text: info.longName + '_' + coverageStr + '@' + tip,
        kind: 'ortholog',
        higherTaxonomy: info.higherTaxonomy
      };
    }

    const dotPIdx = tip.indexOf('..p');
    if (dotPIdx > 0) {
      const uniqueId = tip.slice(0, dotPIdx);
      const info = dbTaxa.get(uniqueId);
      if (!info || !info.longName) return null;
      return {
        text: info.longName + '_' + coverageStr + '@' + tip,
        kind: 'paralog',
        higherTaxonomy: info.higherTaxonomy
      };
    }

    const hitMatch = HIT_QUALITY_RE.exec(tip);
    const underscoreIdx = tip.indexOf('_');
    if (hitMatch && underscoreIdx > 0) {
      const uniqueId = tip.slice(0, underscoreIdx);
      const info = dbTaxa.get(uniqueId) || inputTaxa.get(uniqueId);
      if (!info || !info.longName) return null;
      const quality = hitMatch[1] + '_q' + hitMatch[2] + hitMatch[3];
      return {
        text: info.longName + '_' + quality + '_' + coverageStr + '@' + uniqueId,
        kind: 'addition',
        higherTaxonomy: info.higherTaxonomy,
        tier: parseInt(hitMatch[2], 10)
      };
    }

    return null;
  }

  // Classifies a tip the same way buildForestLabel does - 'ortholog' (a
  // database taxon's bare Unique ID), 'paralog' (one of its "..p" copies)
  // or 'addition' (a candidate hit, "<UniqueID>_..._q<tier><n|c>") - but
  // without needing coverage or a Long Name, so it's known as soon as the
  // gene loads. Used to say what a collapsed clade is made of (see
  // TreeRenderer.summarizeClade). Returns null for anything else.
  function tipKind(tip, dbTaxa, inputTaxa) {
    if (dbTaxa.has(tip)) return 'ortholog';
    const dotPIdx = tip.indexOf('..p');
    if (dotPIdx > 0 && dbTaxa.has(tip.slice(0, dotPIdx))) return 'paralog';
    const underscoreIdx = tip.indexOf('_');
    if (underscoreIdx > 0 && HIT_QUALITY_RE.test(tip)) {
      const uniqueId = tip.slice(0, underscoreIdx);
      if (dbTaxa.has(uniqueId) || inputTaxa.has(uniqueId)) return 'addition';
    }
    return null;
  }

  // Builds the tip-name -> {text, kind, ...} display label Map - see
  // buildForestLabel for exactly what gets built and when. Rendered by
  // TreeRenderer and AlignmentRenderer in place of the raw tip name for
  // every kind ('ortholog', 'paralog', 'addition' alike); 'paralog' is
  // additionally styled in blue with no background color, matching
  // forest.py's `TextFace(..., fgcolor='blue')` for that branch (and
  // unlike 'ortholog', no bgcolor set at all there either) - see
  // tree-renderer.js. This is purely a DISPLAY label: callers should keep
  // using the raw tip name as the identity for tagging, export, and
  // alignment-row matching, and only swap in `.text` (styled per `.kind`)
  // for what's shown.
  function buildDisplayLabelMap(tipNames, dbTaxa, inputTaxa, coverageMap) {
    const labelMap = new Map();

    tipNames.forEach(function (tip) {
      const built = buildForestLabel(tip, dbTaxa, inputTaxa, coverageMap);
      if (built) labelMap.set(tip, built);
    });

    return labelMap;
  }

  // Builds the tip-name -> {label, higherTaxonomy, mode} auto-tagging
  // record this app's own "automatically load a tsv" feature applies to
  // every gene on load, in place of starting blank and requiring a manual
  // click or an imported tsv: the taxon/class/mode tsv PhyloFisher's own
  // forest.py would produce for this same tree - see buildForestLabel for
  // the label itself. Mode follows forest.py's own classification for the
  // first two kinds, always:
  //   - kind 'paralog' -> mode 'p';
  //   - kind 'ortholog' -> mode 'o';
  //   - kind 'addition' -> mode 'o' when the quality tier is 1 (the
  //     search's best guess at a true ortholog for that taxon - same test
  //     as tree-renderer.js's PUTATIVE_ORTHOLOG_RE bold flag), otherwise
  //     mode 'p' for any lower tier (2, 3, ...). This is a simplification
  //     of forest.py's own org_in_add(), which instead consults a
  //     separately-computed "best candidate per taxon" set this app
  //     doesn't have - going by the tier number alone is what the tip name
  //     itself can tell us.
  // `higherTaxonomy` is the tsv's "class" column.
  function buildGeneTagging(tipNames, dbTaxa, inputTaxa, coverageMap) {
    const tagMap = new Map();

    tipNames.forEach(function (tip) {
      const built = buildForestLabel(tip, dbTaxa, inputTaxa, coverageMap);
      if (!built) return;

      const mode = built.kind === 'paralog' ? 'p' : built.kind === 'ortholog' ? 'o' : (built.tier === 1 ? 'o' : 'p');
      tagMap.set(tip, { label: built.text, higherTaxonomy: built.higherTaxonomy, mode: mode });
    });

    return tagMap;
  }

  // Builds the tip-name -> "[Higher Lower]" text Map for the always-visible,
  // right-aligned taxonomy column next to each leaf (db and candidate taxa
  // alike - unlike coloring, this is just identifying information).
  function buildTaxonomyLabelMap(tipNames, dbTaxa, inputTaxa) {
    const labelMap = new Map();

    tipNames.forEach(function (tip) {
      const resolved = resolveTip(tip, dbTaxa, inputTaxa);
      if (!resolved) return;
      const bits = [resolved.info.higherTaxonomy, resolved.info.lowerTaxonomy].filter(Boolean);
      if (bits.length) labelMap.set(tip, '[' + bits.join(' ') + ']');
    });

    return labelMap;
  }

  const GENE_FILE_RE = /^(.+)\.(treefile|raxml\.support|final|trimmed|aln)$/i;

  // Scans <project>/trees for <gene>.treefile (or the older .raxml.support,
  // still recognized for projects from before the pipeline's rename) /
  // .final / .trimmed / .aln groups and returns one record per gene id,
  // sorted, that HAS a treefile (genes with only alignments so far aren't
  // browsable yet).
  // `source` is a ProjectSource (js/project-source.js) - the open .sqlite
  // database - so this doesn't need to know or care about its mechanics.
  async function listProjectGenes(source) {
    const byId = new Map();
    const names = await source.readdir('trees');

    names.forEach(function (name) {
      const m = GENE_FILE_RE.exec(name);
      if (!m) return;

      const id = m[1];
      const kind = m[2].toLowerCase();
      if (!byId.has(id)) {
        byId.set(id, { id: id, treeRelPath: null, finalRelPath: null, trimmedRelPath: null, alnRelPath: null });
      }
      const rec = byId.get(id);
      const relPath = 'trees/' + name;

      if (kind === 'treefile' || kind === 'raxml.support') rec.treeRelPath = relPath;
      else if (kind === 'final') rec.finalRelPath = relPath;
      else if (kind === 'trimmed') rec.trimmedRelPath = relPath;
      else if (kind === 'aln') rec.alnRelPath = relPath;
    });

    return Array.from(byId.values())
      .filter(function (g) { return g.treeRelPath != null; })
      .sort(function (a, b) { return a.id.localeCompare(b.id); });
  }

  return {
    parseMetadataTsv,
    parseInputMetadataTsv,
    parseTaxonomyColorsTsv,
    resolveTip,
    tipKind,
    buildColorMap,
    buildTooltipMap,
    buildDisplayLabelMap,
    buildGeneTagging,
    buildTaxonomyLabelMap,
    listProjectGenes
  };
})();
