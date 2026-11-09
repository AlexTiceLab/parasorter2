'use strict';

// Parses a FASTA alignment (the <gene>.final file) and colors residues the
// way Seaview does by default - see /Users/robertjones/Projects/seaview
// seaview.cxx: def_stdcolorgroups (the amino-acid grouping) and
// def_protcolors_rgb (the RGB palette assigned to each group, in order).

window.Alignment = (function () {

  var GROUPS = ['KR', 'AFILMVW', 'NQST', 'HY', 'C', 'DE', 'P', 'G'];
  var GROUP_COLORS = [
    '#E63319', // KR         - was rgb(230,51,25)
    '#1980E6', // AFILMVW    - rgb(25,128,230)
    '#19CC19', // NQST       - rgb(25,204,25)
    '#19B3B3', // HY         - rgb(25,179,179)
    '#E68080', // C          - rgb(230,128,128)
    '#CC4DCC', // DE         - rgb(204,77,204)
    '#CCCC00', // P          - rgb(204,204,0)
    '#E6994D'  // G          - rgb(230,153,77)
  ];

  var RESIDUE_COLOR = {};
  GROUPS.forEach(function (letters, i) {
    letters.split('').forEach(function (ch) { RESIDUE_COLOR[ch] = GROUP_COLORS[i]; });
  });

  function isGapChar(ch) {
    return ch === '-' || ch === '.' || ch === '*' || ch === '?';
  }

  // Returns a CSS color for a residue, or null for gaps (rendered as a
  // blank cell, same as Seaview leaves gaps uncolored).
  function colorFor(residue) {
    if (!residue) return null;
    var ch = residue.toUpperCase();
    if (isGapChar(ch)) return null;
    return RESIDUE_COLOR[ch] || '#BFBFBF'; // unrecognized/ambiguous code (X, B, Z...): neutral gray
  }

  // Parses FASTA text into a Map<sequenceName, sequenceString>. Sequence
  // names are taken up to the first whitespace, matching how these tip
  // names appear (bare or "<UniqueID>_..." hit names, no descriptions).
  function parseFasta(text) {
    var map = new Map();
    var name = null;
    var chunks = [];

    function flush() {
      if (name != null) map.set(name, chunks.join(''));
    }

    String(text).split(/\r?\n/).forEach(function (line) {
      if (line.charAt(0) === '>') {
        flush();
        name = line.slice(1).trim().split(/\s+/)[0];
        chunks = [];
      } else if (name != null) {
        chunks.push(line.trim());
      }
    });
    flush();

    return map;
  }

  // Computes each sequence's coverage in this alignment - its non-gap
  // length divided by the alignment's own width, rounded to 2 decimals.
  // Matches PhyloFisher's forest.py (get_build_len()) exactly: gaps ("-")
  // AND masked residues ("X") are both excluded from the "real" length,
  // and the divisor is the longest sequence present (ordinarily the
  // alignment's uniform width). Used against .trimmed specifically to
  // build the "<Long Name>_<coverage>@<Unique ID>" display label
  // forest.py itself constructs for established database taxa before
  // rendering - see Project.buildDisplayLabelMap.
  function computeCoverage(seqMap) {
    var width = 0;
    seqMap.forEach(function (seq) { width = Math.max(width, seq.length); });

    var coverage = new Map();
    if (width === 0) return coverage;

    seqMap.forEach(function (seq, name) {
      var nonGap = seq.replace(/[-X]/g, '').length;
      coverage.set(name, Math.round((nonGap / width) * 100) / 100);
    });

    return coverage;
  }

  // Strips gaps out of a sequence, keeping each surviving residue's
  // original (1-based) column alongside it - col[i] is where chars[i] sits
  // in seq itself.
  function ungappedWithCols(seq) {
    var chars = [], col = [];
    for (var i = 0; i < seq.length; i++) {
      var ch = seq.charAt(i);
      if (!isGapChar(ch)) { chars.push(ch); col.push(i + 1); }
    }
    return {chars: chars, col: col};
  }

  // How many real residues (not gaps) seq has up to and including col1based.
  function residueCountUpTo(seq, col1based) {
    var end = Math.min(col1based, seq.length) - 1;
    var k = 0;
    for (var i = 0; i <= end; i++) {
      if (!isGapChar(seq.charAt(i))) k++;
    }
    return k;
  }

  // Maps a 1-based column index in one alignment (fromSeqs) to its
  // counterpart in another alignment of the SAME gene (toSeqs) - e.g. going
  // from a .final column to wherever the same position in the alignment is
  // in .aln, or back. Column *index* isn't directly comparable between an
  // untrimmed and a trimmed alignment: trimming removes individual
  // residues scattered throughout the alignment, not just whole gap-only
  // columns at the edges (confirmed against real data - a taxon's .final
  // sequence is a genuine subsequence of its own .aln sequence, but not a
  // contiguous substring of it, so there's no fixed offset or simple
  // column-for-column correspondence to lean on).
  //
  // Two wrong versions came before this one, both caught by checking actual
  // residue content at the columns produced, not just "did it return a
  // number": (1) treating "taxon T's Nth residue" as the same physical
  // residue in both files landed on the true same residue for only ~6% of
  // taxa, since trimming drops individual residues from the middle of a
  // taxon's own sequence too, not just whole columns shared by every taxon
  // - so a taxon's Nth residue in the trimmed file is usually actually its
  // (N + however many got dropped before it)th in the untrimmed one.
  // (2) Fixing that with a per-taxon greedy walk (skipping toSeq residues
  // that don't match) got the untrimmed-ward direction right but was
  // asymmetric: going the OTHER way, from the wider alignment back to the
  // narrower one, counted every one of the wider file's residues as if
  // they'd all survive trimming, overshooting past where they actually did.
  //
  // What's actually symmetric: build the embedding ONE way only - the
  // shorter (fewer-residue) side into the longer one, per taxon, since
  // that's the direction that's always well-defined (every one of the
  // shorter side's residues really is somewhere in the longer one; most of
  // the longer side's residues have no counterpart in the shorter one at
  // all, so there's nothing to look up going the other way). Querying then
  // branches on which side fromCol is actually on: a direct lookup if it's
  // the shorter (embedded) side, or a "nearest embedded residue at or
  // before this point" search if it's the longer side.
  function mapColumn(fromCol, fromSeqs, toSeqs) {
    var estimates = [];

    fromSeqs.forEach(function (fromSeq, name) {
      var toSeq = toSeqs.get(name);
      if (!toSeq) return; // this taxon isn't in the other source - can't use it as a landmark

      var fromRes = ungappedWithCols(fromSeq);
      var toRes = ungappedWithCols(toSeq);
      if (fromRes.chars.length === 0 || toRes.chars.length === 0) return; // no residues at all on one side - useless as a landmark either way

      var fromIsShorter = fromRes.chars.length <= toRes.chars.length;
      var shortRes = fromIsShorter ? fromRes : toRes;
      var longRes = fromIsShorter ? toRes : fromRes;

      // embed[i] is where shortRes.chars[i] was found in longRes.chars -
      // skipping any of longRes's residues that don't match, i.e. ones the
      // shorter side doesn't have at all. Monotonically increasing (a
      // later short-side residue can only match a later long-side
      // position), which is what makes the binary search below valid.
      var embed = [];
      var pos = 0;
      for (var i = 0; i < shortRes.chars.length; i++) {
        var ch = shortRes.chars[i];
        while (pos < longRes.chars.length && longRes.chars[pos] !== ch) pos++;
        if (pos >= longRes.chars.length) break; // this taxon's residues ran out before fully matching - embed just covers what did
        embed.push(pos);
        pos++;
      }

      var toCol;
      if (fromIsShorter) {
        // fromCol is on the embedded side - direct lookup of where its
        // k-th residue landed in the other (longer) sequence.
        var k = residueCountUpTo(fromSeq, fromCol);
        if (k === 0) toCol = 1; // no residues yet at this point - nothing to anchor on before the very start
        else if (k <= embed.length) toCol = longRes.col[embed[k - 1]];
        else toCol = toSeq.length; // this taxon's own matching ran out - clamp to its own last column
      } else {
        // fromCol is on the longer (superset) side - most positions here
        // have no exact counterpart at all (their residue was trimmed
        // away), so find the short side's LATEST residue whose embedded
        // position is at or before fromCol instead - the nearest thing
        // that does exist.
        var longK = residueCountUpTo(fromSeq, fromCol);
        var lo = 0, hi = embed.length - 1, best = -1;
        while (lo <= hi) {
          var mid = (lo + hi) >> 1;
          if (embed[mid] <= longK - 1) { best = mid; lo = mid + 1; }
          else hi = mid - 1;
        }
        toCol = best >= 0 ? shortRes.col[best] : 1; // nothing found yet at/before this point - start of the shorter side
      }
      estimates.push(toCol);
    });

    if (estimates.length === 0) return 1; // no shared, usable taxa between the two sources - nothing to anchor on, just start at the left
    estimates.sort(function (a, b) { return a - b; });
    return estimates[Math.floor(estimates.length / 2)];
  }

  // Contiguity scoring for mergeGroupSequence's conflict resolution - see
  // its comment below. CONTIG_WINDOW is the half-width (in group-covered
  // columns) of the window a member's local density is measured over;
  // CONTIG_MIN_SCORE is the density a member needs to vote in a majority.
  var CONTIG_WINDOW = 10;
  var CONTIG_MIN_SCORE = 0.5;

  // Computes the composite/chimeric sequence for one Concat Select group -
  // the actual merge step README.md's "Concat Select mode" section
  // describes as bookkeeping-only (js/scripts.js's concatGroups just
  // records which tips go together). Walks the alignment column by
  // column, so members are stitched together in ALIGNMENT order rather
  // than group-click order, and at each column takes whichever member
  // has a real residue there.
  //
  // Two or more members can have a residue at the same column
  // ("overlap"): if they agree, that's not a real conflict, just use it.
  // If they disagree, each overlapping member is scored by its LOCAL
  // CONTIGUITY: the fraction of columns within +/-CONTIG_WINDOW of this
  // one where it has a real residue. Only "group columns" count - columns
  // where at least one member has a residue - so insertions from
  // unrelated taxa elsewhere in the alignment don't dilute anyone's
  // score. Then:
  //   1. members scoring >= CONTIG_MIN_SCORE are "qualified";
  //   2. if 3+ members qualify and one residue holds a strict majority
  //      among them, it wins (reason 'majority'), represented by the
  //      highest-scoring qualified member holding it;
  //   3. otherwise the highest-scoring member wins outright (reason
  //      'contiguity') - this covers the plain two-member case;
  //   4. score ties fall back to `tips`' own order (reason 'priority') -
  //      group.tips is in click order (js/scripts.js's onConcatTipClick),
  //      so the first-clicked tip is the last-resort tiebreak.
  // Either way, the column is reported back as a conflict rather than
  // resolved silently, so a caller can flag it.
  //
  // `choices` (optional) is {column: residue} - residues the user picked
  // by hand for specific conflict columns (js/scripts.js's
  // showGroupPreview; any residue, including 'X'). A choice replaces the
  // automatic winner at that column; the conflict is still reported, with
  // `chosen` set, so the UI can show and undo it. A choice at a column
  // that's no longer a conflict (e.g. the group's members changed since)
  // is ignored.
  //
  // seqMap is a Map<tipName, gappedSequence> (e.g. the currently-loaded
  // alignmentSeqs). Any tip missing from it aborts the whole merge
  // (returns null) rather than silently building a composite short a
  // member. Returns {sequence, gapped, conflicts}: `sequence` is the
  // merged result with gaps stripped (ready to stand alone as a normal,
  // ungapped sequence); `gapped` is the same result kept at the
  // alignment's full width, one gap ('-') per column no member covered -
  // for displaying the merge as a row of the alignment itself (see
  // js/scripts.js's onGroupPreviewClick), not for writing out; `conflicts`
  // is [{column, reason, winner: {tip, residue, score}, others: [{tip,
  // residue, score}, ...], chosen: residue|null}, ...] in ascending
  // column order (`winner` is always the AUTOMATIC pick), column
  // numbers 0-based to match every other column index in this module
  // (see mapColumn above) and `gapped`.
  function mergeGroupSequence(tips, seqMap, choices) {
    choices = choices || {};
    var seqs = tips.map(function (tip) { return seqMap.get(tip); });
    if (seqs.some(function (s) { return s == null; })) return null;

    var width = 0;
    seqs.forEach(function (s) { width = Math.max(width, s.length); });

    function hasResidue(i, col) {
      var ch = seqs[i].charAt(col);
      return !!ch && !isGapChar(ch);
    }

    // Group columns (some member has a residue) and, per member, a prefix
    // sum of its residues over them - makes each window score O(1).
    var keptIndex = new Array(width); // alignment col -> index into group columns, or undefined
    var keptCount = 0;
    var prefix = tips.map(function () { return [0]; });
    for (var c = 0; c < width; c++) {
      var any = false;
      for (var m = 0; m < tips.length; m++) if (hasResidue(m, c)) { any = true; break; }
      if (!any) continue;
      keptIndex[c] = keptCount++;
      for (var m2 = 0; m2 < tips.length; m2++) {
        var p = prefix[m2];
        p.push(p[p.length - 1] + (hasResidue(m2, c) ? 1 : 0));
      }
    }
    function scoreAt(memberIdx, k) {
      var lo = Math.max(0, k - CONTIG_WINDOW);
      var hi = Math.min(keptCount - 1, k + CONTIG_WINDOW);
      var p = prefix[memberIdx];
      return (p[hi + 1] - p[lo]) / (hi - lo + 1);
    }
    // Highest score first; ties keep tips' priority order (lower idx first).
    function byScore(a, b) { return (b.score - a.score) || (a.idx - b.idx); }
    function strip(q) { return {tip: q.tip, residue: q.residue, score: q.score}; }

    var residues = [];
    var gapped = [];
    var conflicts = [];

    for (var col = 0; col < width; col++) {
      var present = []; // members with a real residue at this column, in tips' priority order
      for (var i = 0; i < tips.length; i++) {
        if (hasResidue(i, col)) present.push({idx: i, tip: tips[i], residue: seqs[i].charAt(col)});
      }
      if (present.length === 0) { gapped.push('-'); continue; } // nothing covers this column - contributes nothing to the merge

      var disagree = present.some(function (q) { return q.residue.toUpperCase() !== present[0].residue.toUpperCase(); });
      if (!disagree) {
        residues.push(present[0].residue);
        gapped.push(present[0].residue);
        continue;
      }

      present.forEach(function (q) { q.score = scoreAt(q.idx, keptIndex[col]); });
      var ranked = present.slice().sort(byScore);
      var winner = null, reason;

      var qualified = ranked.filter(function (q) { return q.score >= CONTIG_MIN_SCORE; });
      if (qualified.length >= 3) {
        var counts = {}; // uppercased residue -> tally, so case doesn't split votes
        qualified.forEach(function (q) {
          var key = q.residue.toUpperCase();
          counts[key] = (counts[key] || 0) + 1;
        });
        var majorityKey = Object.keys(counts).filter(function (key) { return counts[key] * 2 > qualified.length; })[0];
        if (majorityKey) {
          winner = qualified.filter(function (q) { return q.residue.toUpperCase() === majorityKey; })[0]; // already score-ranked
          reason = 'majority';
        }
      }
      if (!winner) {
        winner = ranked[0];
        // 'priority' only if a DISAGREEING member tied the winner's score
        var tiedRival = ranked.some(function (q) {
          return q.score === winner.score && q.residue.toUpperCase() !== winner.residue.toUpperCase();
        });
        reason = tiedRival ? 'priority' : 'contiguity';
      }

      var chosen = Object.prototype.hasOwnProperty.call(choices, col) ? choices[col] : null;
      var used = chosen || winner.residue;
      residues.push(used);
      gapped.push(used);

      conflicts.push({
        column: col,
        reason: reason,
        winner: strip(winner),
        others: present.filter(function (q) { return q !== winner; }).map(strip),
        chosen: chosen
      });
    }

    return {sequence: residues.join(''), gapped: gapped.join(''), conflicts: conflicts};
  }

  return {
    parseFasta: parseFasta,
    colorFor: colorFor,
    computeCoverage: computeCoverage,
    mapColumn: mapColumn,
    mergeGroupSequence: mergeGroupSequence
  };
})();
