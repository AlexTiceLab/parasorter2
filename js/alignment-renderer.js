'use strict';

// Renders the alignment panel: one row per tree leaf, drawn at the exact
// same vertical position (row height + top margin) TreeRenderer used for
// that leaf, so the two panels line up - and in the same top-to-bottom
// order as the tree, which the caller re-supplies after every reroot.
//
// Drawn on <canvas> rather than as SVG nodes: a full protein alignment can
// be thousands of columns by hundreds of taxa (millions of cells), and
// that many individual SVG elements would be far slower than canvas.
//
// Even canvas doesn't get to eagerly draw all of that, though: an
// untrimmed (.aln) alignment in particular can run past ten thousand
// columns, which at hundreds of taxa is tens of millions of individual
// fillRect/fillText calls and a multi-billion-pixel backing bitmap if
// drawn as one canvas sized to the full content - slow enough to hang the
// renderer, and large enough to fail to allocate at all on some systems.
// So the sequence canvas is viewport-windowed instead (see paintSeqWindow
// below): sized to roughly what's on screen plus a small scroll buffer,
// not the full alignment width, and repainted at a new position only once
// you scroll far enough that the old window no longer covers the view -
// the same "redraw instead of resize" trick the edge ticks already use
// below, just now carrying real content instead of only tick marks. A
// transparent spacer element (not the canvas itself) is what actually
// gives #alignment-scroll its full-width scrollbar range - see its own
// comment.
//
// Split across three containers (see els below): the sequence scrolls
// horizontally, the name column is a fixed pane that's always visible
// regardless of how far the sequence is scrolled, and the ruler is a
// sticky "frozen header row" that stays in view as the page scrolls down
// past row 0, instead of scrolling away with the rest of the alignment.

window.AlignmentRenderer = (function () {
  var COL_WIDTH = 13;
  var NAME_PADDING = 8; // left/right padding around each name in its pane
  var FONT = '11px monospace';
  var RULER_FONT = '9px monospace';
  var RULER_INTERVAL = 10; // a tick + 1-based position number every 10 columns at the default COL_WIDTH - see pickRulerInterval for other widths
  var MIN_TEXT_COL_WIDTH = 7; // below this many px per column, residue letters are skipped (unreadable anyway) and only color fills drawn
  // A <canvas> element silently stops rendering at all - not an error, just
  // a permanently blank/broken bitmap - once either of its dimensions goes
  // past 65,535px on at least some systems (confirmed empirically: fine at
  // 65,535, broken at 65,536). Kept well clear of that in both the sequence
  // canvas's windowing (paintSeqWindow) and the ruler canvases' viewport
  // sizing below, even though neither is likely to approach it in normal
  // use - a wide monitor plus this file's viewWidth*3 buffer is the one
  // path that plausibly could.
  var MAX_CANVAS_DIM = 60000;

  // els: {scrollEl, namesEl, rulerScrollEl, rulerSpacerEl} - the four
  // containers render() draws into (see index.html for how they're laid
  // out - #alignment-ruler-row sits above #alignment-body-row, sticky).
  //
  // rows: [{name, y, displayName, displayKind}], y being the row's
  // vertical center in the same pixel space TreeRenderer renders in
  // (TOP_MARGIN + node.y * ROW_HEIGHT - TreeRenderer's own RULER_HEIGHT
  // margin has no counterpart here anymore now that the ruler lives in its
  // own element instead of sharing this canvas; see TreeRenderer's own
  // comment for how the two still end up lined up). displayName is what's
  // drawn in the names pane when present (falls back to name); displayKind
  // ('ortholog' / 'paralog' / 'addition' / null, see
  // Project.buildDisplayLabelMap) selects its color, matching how
  // TreeRenderer styles the same tip - only 'paralog' is special-cased
  // (blue). name alone is the key used to look sequences up in seqMap.

  function render(els, rows, seqMap, options) {
    options = options || {};
    var rowHeight = options.rowHeight || 22;
    var rulerHeight = options.rulerHeight || 24;
    var darkMode = !!options.darkMode;
    // options.colWidth: pixels per alignment column - defaults to
    // COL_WIDTH (the main panel's fixed size); the Concat Select group
    // preview passes its own to zoom in/out (js/scripts.js's
    // setGroupPreviewColWidth). May be fractional and well under 1px when
    // zoomed far out - residue letters are only drawn once a column is
    // wide enough to read them (MIN_TEXT_COL_WIDTH), below that each
    // column is just its color fill.
    var colWidth = options.colWidth > 0 ? options.colWidth : COL_WIDTH;
    var fontPx = Math.max(6, Math.min(Math.round(colWidth * 0.85), Math.round(rowHeight * 0.7)));
    var seqFont = colWidth === COL_WIDTH ? FONT : fontPx + 'px monospace';
    var drawText = colWidth >= MIN_TEXT_COL_WIDTH;
    var rulerInterval = pickRulerInterval(colWidth);
    var bgColor = darkMode ? '#1e1e1e' : '#fff';
    var textColor = darkMode ? '#e4e4e7' : '#000';
    var paralogColor = darkMode ? '#7aa2f7' : 'blue';
    // Distinct from textColor so the two live edge ticks (below) can never
    // be mistaken for the fixed every-10th ones, even when they happen to
    // land close together - the same green the rest of the toolbar uses.
    var edgeColor = darkMode ? '#34d399' : '#10b981';

    var scrollEl = els.scrollEl, namesEl = els.namesEl,
        rulerScrollEl = els.rulerScrollEl, rulerSpacerEl = els.rulerSpacerEl;

    scrollEl.innerHTML = '';
    namesEl.innerHTML = '';
    rulerScrollEl.innerHTML = '';

    var maxLen = 0;
    rows.forEach(function (r) {
      var seq = seqMap.get(r.name);
      if (seq) maxLen = Math.max(maxLen, seq.length);
    });

    if (maxLen === 0) {
      var sourceLabel = options.sourceLabel || '.final';
      var empty = document.createElement('div');
      empty.className = 'alignment-empty';
      empty.textContent = seqMap.size === 0
        // emptyMessage overrides the "no <source> alignment for this gene"
        // wording below, which assumes a project source (.final/.aln) and a
        // gene - standalone mode (js/scripts.js's renderAlignmentPanel) has
        // neither, just a single user-picked file that may not be loaded yet.
        ? (options.emptyMessage || 'No ' + sourceLabel + ' alignment available for this gene.')
        : 'None of this tree\'s tips were found in the alignment.';
      scrollEl.appendChild(empty);
      rulerScrollEl.style.height = '0px';
      rulerSpacerEl.style.width = '0px';
      return {width: 0, height: 0};
    }

    var maxY = rows.reduce(function (m, r) { return Math.max(m, r.y); }, 0);
    var height = maxY + rowHeight / 2 + 4;
    var seqWidth = maxLen * colWidth;

    // rulerScrollEl's own content (below) is all position:absolute, which
    // doesn't contribute to a parent's height - without this, both it and
    // the sticky #alignment-ruler-row around it would collapse to 0px tall.
    rulerScrollEl.style.height = rulerHeight + 'px';

    // --- sequence canvas: scrolls inside scrollEl. seqSpacer is a plain,
    // unpainted div (cheap - just a layout box, no backing bitmap) that
    // holds scrollEl's scrollable range open to the alignment's full
    // width/height; scrollEl needs position:relative (see CSS) for that and
    // for seqCanvas's own positioning below to anchor to it rather than
    // some further-out ancestor. seqCanvas itself is only ever sized to
    // roughly what's on screen (see paintSeqWindow) and repositioned to
    // track it, instead of being sized to the full alignment like seqSpacer
    // is - that's the whole point of windowing it. ---
    var seqSpacer = document.createElement('div');
    seqSpacer.className = 'alignment-seq-spacer';
    seqSpacer.style.width = seqWidth + 'px';
    seqSpacer.style.height = height + 'px';
    scrollEl.appendChild(seqSpacer);

    var seqCanvas = document.createElement('canvas');
    seqCanvas.className = 'alignment-canvas';
    seqCanvas.style.position = 'absolute';
    seqCanvas.style.top = '0';
    seqCanvas.style.backgroundColor = bgColor;
    scrollEl.appendChild(seqCanvas);
    var sctx = seqCanvas.getContext('2d');

    // The window currently painted into seqCanvas, in content pixels (i.e.
    // the same coordinate space as seqWidth) - null until the first paint.
    var paintedStartPx = null, paintedWidthPx = 0;

    function paintSeqWindow() {
      var viewWidth = scrollEl.clientWidth;
      if (viewWidth <= 0) return;
      var scrollLeft = scrollEl.scrollLeft;

      if (paintedStartPx !== null &&
          scrollLeft >= paintedStartPx &&
          scrollLeft + viewWidth <= paintedStartPx + paintedWidthPx) {
        return; // the current window still covers what's visible
      }

      // A tile 3 viewports wide (clamped to the alignment's actual width),
      // centered on the viewport - a small alignment ends up with one tile
      // covering everything, same as before windowing; only a wide one
      // actually gets split into tiles. Re-centering (rather than just
      // sliding by the overflow amount) leaves a full extra viewport's
      // buffer on whichever side you scroll toward, before the next
      // repaint is needed.
      var tileWidthPx = Math.min(seqWidth, viewWidth * 3, MAX_CANVAS_DIM);
      var startPx = scrollLeft - (tileWidthPx - viewWidth) / 2;
      startPx = Math.max(0, Math.min(startPx, seqWidth - tileWidthPx));

      var colStart = Math.floor(startPx / colWidth);
      var colEnd = Math.min(maxLen, Math.ceil((startPx + tileWidthPx) / colWidth));
      paintedStartPx = colStart * colWidth;
      paintedWidthPx = (colEnd - colStart) * colWidth;
      var canvasPx = Math.ceil(paintedWidthPx);

      // Assigning .width/.height - even to a value equal to the current
      // one - clears both the bitmap and all context state, so font/
      // alignment need resetting on every repaint, not just the first.
      seqCanvas.width = canvasPx;
      seqCanvas.height = height;
      seqCanvas.style.width = canvasPx + 'px';
      seqCanvas.style.height = height + 'px';
      seqCanvas.style.left = paintedStartPx + 'px';
      sctx.font = seqFont;
      sctx.textAlign = 'center';
      sctx.textBaseline = 'middle';

      rows.forEach(function (r) {
        var seq = seqMap.get(r.name);
        if (!seq) return;
        var boxTop = r.y - rowHeight / 2;
        var end = Math.min(colEnd, seq.length);

        for (var i = colStart; i < end; i++) {
          var ch = seq.charAt(i);
          var color = window.Alignment.colorFor(ch);
          // Local to this window, not the full alignment - seqCanvas only
          // ever spans [paintedStartPx, paintedStartPx + paintedWidthPx).
          // Snapped to whole pixels (and at least 1 wide) so a fractional
          // colWidth doesn't leave antialiased seams between cells, or
          // drop columns entirely when zoomed out past 1px per column.
          var x = Math.floor((i - colStart) * colWidth);
          var w = Math.max(1, Math.floor((i + 1 - colStart) * colWidth) - x);

          if (color) {
            sctx.fillStyle = color;
            sctx.fillRect(x, boxTop, w, rowHeight);
            // A real residue-group fill is its own (non-theme) color, same
            // as a taxon's tree_colors.tsv background - black has always
            // read fine on it, on either theme.
            sctx.fillStyle = '#000';
          } else {
            // A gap ("-"), drawn with no fill behind it, directly against
            // the (theme-aware) canvas background instead.
            sctx.fillStyle = textColor;
          }
          // Gaps render as the literal "-" from the alignment, same as
          // every other column, rather than being left blank.
          if (drawText) sctx.fillText(ch.toUpperCase(), x + colWidth / 2, r.y);
        }
      });

      // Highlights in their own pass after every residue is painted, so a
      // neighboring cell's fill can't paint over an outline - matters once
      // zoomed out far enough that a column is only a pixel or two wide.
      rows.forEach(function (r) {
        if (!r.highlightCols) return;
        var boxTop = r.y - rowHeight / 2;
        r.highlightCols.forEach(function (_v, i) {
          if (i < colStart || i >= colEnd) return;
          var x = Math.floor((i - colStart) * colWidth);

          // r.highlightCols: an optional Set of 0-based column indices to
          // outline distinctly, on top of the normal fill/text above - only
          // the Concat Select group-merge preview (js/scripts.js's
          // onGroupPreviewClick) sets this, to flag columns where members
          // disagreed and the priority rule silently picked a winner
          // (Alignment.mergeGroupSequence's conflicts). Unused by the main
          // panel's own rows. A Map (column -> CSS color) instead of a Set
          // picks each column's outline color (a falsy value falls back
          // to the default orange) - the preview uses that to set apart
          // columns the user has already resolved by hand.
          var hl = (r.highlightCols instanceof Map && r.highlightCols.get(i)) || '#f59e0b';
          if (colWidth < 6) {
            // Too narrow for an outline to read - a solid bar instead, at
            // least 2px wide so it stays visible zoomed all the way out.
            sctx.fillStyle = hl;
            sctx.fillRect(x, boxTop, Math.max(2, Math.ceil(colWidth)), rowHeight);
          } else {
            sctx.save();
            sctx.strokeStyle = hl;
            sctx.lineWidth = 2;
            sctx.strokeRect(x + 1, boxTop + 1, colWidth - 2, rowHeight - 2);
            sctx.restore();
          }
        });
      });
    }

    // --- ruler: 1-based column position numbers, on its own canvas inside
    // rulerScrollEl (#alignment-ruler-row - sticky, see index.html) rather
    // than sharing seqCanvas above: that's what lets it stay in view when
    // the page scrolls down past row 0 instead of scrolling away with the
    // rest of the alignment. Sized to the viewport and redrawn on scroll,
    // same as the edge ticks just below - not sized to the full alignment
    // width the way this canvas used to be, since a wide untrimmed
    // alignment can push that past the ~65,535px limit noted above (MAX_
    // CANVAS_DIM) well before its own content, a handful of short tick
    // marks, would otherwise be any real cost to redraw on every scroll. ---
    var rulerCanvas = document.createElement('canvas');
    rulerCanvas.className = 'alignment-ruler-canvas';
    rulerCanvas.style.position = 'absolute';
    rulerCanvas.style.top = '0';
    rulerCanvas.style.left = '0';
    rulerScrollEl.appendChild(rulerCanvas);

    // rulerBase sits near the bottom of the (much shorter) ruler canvas -
    // not tied to row 0's position in seqCanvas, since the two canvases
    // don't share a coordinate space.
    var rulerBase = rulerHeight - 1;
    var rctx = rulerCanvas.getContext('2d');

    function drawFixedTicks() {
      // Sized exactly like drawEdgeTicks's own canvas just below (see its
      // comment for why) so the two always match, with no gap between them
      // where a tick could show through uncovered or get cut off early.
      var viewWidth = scrollEl.clientWidth;
      var canvasWidth = Math.max(viewWidth, rulerScrollEl.clientWidth);
      var scrollLeft = scrollEl.scrollLeft;
      if (viewWidth <= 0) return;

      rulerCanvas.width = canvasWidth;
      rulerCanvas.height = rulerHeight;
      rulerCanvas.style.width = canvasWidth + 'px';
      rulerCanvas.style.height = rulerHeight + 'px';
      rctx.clearRect(0, 0, canvasWidth, rulerHeight);

      rctx.strokeStyle = darkMode ? '#3a3b3f' : '#ddd';
      rctx.lineWidth = 1;
      rctx.beginPath();
      rctx.moveTo(0, rulerBase + 0.5);
      rctx.lineTo(canvasWidth, rulerBase + 0.5);
      rctx.stroke();

      rctx.font = RULER_FONT;
      rctx.textAlign = 'center';
      rctx.textBaseline = 'bottom';
      rctx.strokeStyle = textColor;
      rctx.fillStyle = textColor;

      // Starts from the first multiple of RULER_INTERVAL at or before
      // what's scrolled into view, not column 1 every time - on a huge
      // alignment, redrawing every tick from the very start just to skip
      // past nearly all of them would be wasted work on every scroll.
      var firstVisibleCol = Math.max(1, Math.floor(scrollLeft / colWidth) + 1);
      var startCol = Math.max(rulerInterval, Math.floor(firstVisibleCol / rulerInterval) * rulerInterval);
      for (var col = startCol; col <= maxLen; col += rulerInterval) {
        // col is the 1-based position being labeled; (col - 1) is its
        // 0-based column index, centered the same way the residues
        // themselves are - then shifted by scrollLeft, since this canvas
        // is viewport-relative now rather than sharing the full
        // alignment's own coordinate space.
        var localX = (col - 1) * colWidth + colWidth / 2 - scrollLeft;
        if (localX < -20) continue; // scrolled past on the left - later ticks (below) are still ahead
        if (localX > canvasWidth + 20) break; // past the right edge - every later tick is even further right
        rctx.beginPath();
        rctx.moveTo(localX, rulerBase - 6);
        rctx.lineTo(localX, rulerBase);
        rctx.stroke();
        rctx.fillText(String(col), localX, rulerBase - 8);
      }
    }

    // --- edge ticks: the lowest and highest column currently scrolled into
    // view - the fixed ticks above land on whatever's a multiple of 10, not
    // necessarily on whatever you've actually scrolled to, so these give an
    // exact reading of your current range instead. A second small overlay
    // on top of rulerCanvas, sized and redrawn on scroll the same way. ---
    var edgeCanvas = document.createElement('canvas');
    edgeCanvas.className = 'alignment-edge-ticks';
    edgeCanvas.style.position = 'absolute';
    edgeCanvas.style.top = '0';
    edgeCanvas.style.left = '0';
    edgeCanvas.style.pointerEvents = 'none';
    rulerScrollEl.appendChild(edgeCanvas);
    var ectx = edgeCanvas.getContext('2d');

    function drawEdgeTicks() {
      // viewWidth is what's actually visible in the scrolling body below -
      // what firstCol/lastCol need to reflect, and where the right tick
      // itself belongs. canvasWidth is rulerScrollEl's own width, which can
      // come out a bit wider: it has no scrollbar of its own (overflow:
      // hidden, see CSS) to eat into it the way scrollEl's real one does,
      // even though both are sized off the same flex-basis otherwise. Sized
      // to the wider of the two so there's no gap where rulerCanvas's fixed
      // ticks could show through uncovered.
      var viewWidth = scrollEl.clientWidth;
      var canvasWidth = Math.max(viewWidth, rulerScrollEl.clientWidth);
      var scrollLeft = scrollEl.scrollLeft;
      if (viewWidth <= 0) return;

      edgeCanvas.width = canvasWidth;
      edgeCanvas.height = rulerHeight;
      edgeCanvas.style.width = canvasWidth + 'px';
      edgeCanvas.style.height = rulerHeight + 'px';
      ectx.clearRect(0, 0, canvasWidth, rulerHeight);

      var firstCol = Math.max(1, Math.floor(scrollLeft / colWidth) + 1);
      var lastCol = Math.min(maxLen, Math.ceil((scrollLeft + viewWidth) / colWidth));

      // Blanks out anything past the body's own true right edge, so a fixed
      // tick that happens to land in that gap - real width to rulerScrollEl's
      // wider one - doesn't show through with nothing covering it.
      if (canvasWidth > viewWidth) {
        ectx.fillStyle = bgColor;
        ectx.fillRect(viewWidth, 0, canvasWidth - viewWidth, rulerHeight);
      }

      ectx.font = RULER_FONT;
      ectx.textBaseline = 'bottom';
      ectx.lineWidth = 1;

      // A fixed every-10th tick (drawn separately, on rulerCanvas
      // underneath) can legitimately fall at or right next to either edge -
      // an opaque backdrop behind each number, painted before it, guarantees
      // the edge tick reads cleanly on top instead of the two blending into
      // illegible overlapping text. Covers the ruler's *entire* height above
      // the baseline (not just a box estimated to fit the text) rather than
      // guessing at this font's exact glyph ascent/descent - cheap, and
      // this strip has nothing else worth keeping visible so close to an
      // edge anyway. Leaves the baseline row itself (rulerBase itself, just
      // below) alone, since that's a deliberate, continuous rule meant to
      // show through everywhere, edge tick or not.
      var textTop = 0, textHeight = rulerBase;

      // Left edge: tick right at the viewport's left boundary, number
      // growing rightward from it so it isn't clipped by that same edge.
      ectx.textAlign = 'left';
      var leftText = String(firstCol);
      var leftWidth = ectx.measureText(leftText).width;
      ectx.fillStyle = bgColor;
      ectx.fillRect(-2, textTop, leftWidth + 6, textHeight);
      ectx.fillStyle = edgeColor;
      ectx.strokeStyle = edgeColor;
      ectx.beginPath();
      ectx.moveTo(0.5, rulerBase - 6);
      ectx.lineTo(0.5, rulerBase);
      ectx.stroke();
      ectx.fillText(leftText, 3, rulerBase - 8);

      // Right edge: same, mirrored, positioned at viewWidth (the body's own
      // true edge) rather than canvasWidth, so it lines up with where the
      // sequence panel below actually ends even when this canvas is a
      // little wider than that.
      ectx.textAlign = 'right';
      var rightText = String(lastCol);
      var rightWidth = ectx.measureText(rightText).width;
      ectx.fillStyle = bgColor;
      ectx.fillRect(viewWidth - rightWidth - 4, textTop, rightWidth + 6, textHeight);
      ectx.fillStyle = edgeColor;
      ectx.strokeStyle = edgeColor;
      ectx.beginPath();
      ectx.moveTo(viewWidth - 0.5, rulerBase - 6);
      ectx.lineTo(viewWidth - 0.5, rulerBase);
      ectx.stroke();
      ectx.fillText(rightText, viewWidth - 3, rulerBase - 8);
    }

    // render() rebuilds this whole overlay (like everything else here) on
    // every call, so the previous call's own scroll/resize hookups - on
    // scrollEl itself, which *isn't* rebuilt each time - have to be torn
    // down first, or they'd just keep piling up underneath the new one.
    if (scrollEl._alignmentRulerCleanup) scrollEl._alignmentRulerCleanup();
    function onScroll() { drawFixedTicks(); drawEdgeTicks(); paintSeqWindow(); }
    scrollEl.addEventListener('scroll', onScroll);
    function onResize() { drawFixedTicks(); drawEdgeTicks(); paintSeqWindow(); }
    var resizeObserver = new ResizeObserver(onResize);
    resizeObserver.observe(scrollEl);
    resizeObserver.observe(rulerScrollEl); // its own width can change independently - see drawEdgeTicks's own comment
    scrollEl._alignmentRulerCleanup = function () {
      scrollEl.removeEventListener('scroll', onScroll);
      resizeObserver.disconnect();
    };
    // Deferred to next frame rather than painted synchronously here: all
    // three depend on scrollEl's real clientWidth, which isn't reliably
    // settled until layout catches up with the DOM changes above - and
    // scripts.js's renderAlignmentPanel() restores the real scroll
    // position right after this function returns anyway (see its own
    // comment), which a synchronous paint here would run too early to
    // reflect regardless.
    requestAnimationFrame(function () { drawFixedTicks(); drawEdgeTicks(); paintSeqWindow(); });

    // --- names canvas: in namesEl, which never scrolls *vertically* (rows
    // stay lined up with the tree/sequence via the shared row.y values, same
    // as always) but does now scroll horizontally when namesEl's own width -
    // options.namesPaneWidth, dragged via #names-resizer, or this canvas's
    // own full content width by default - is narrower than the longest name. ---
    var namesCanvas = document.createElement('canvas');
    var nctx = namesCanvas.getContext('2d');
    // Measure with the real font before sizing the canvas - setting
    // canvas.width/height resets all context state (font included), so
    // this has to happen first.
    nctx.font = FONT;
    var maxNameWidth = 0;
    rows.forEach(function (r) {
      maxNameWidth = Math.max(maxNameWidth, nctx.measureText(r.displayName || r.name).width);
    });
    var namesWidth = maxNameWidth + NAME_PADDING * 2;

    namesCanvas.className = 'alignment-names-canvas';
    namesCanvas.width = namesWidth;
    namesCanvas.height = height;
    namesCanvas.style.width = namesWidth + 'px';
    namesCanvas.style.height = height + 'px';
    namesCanvas.style.backgroundColor = bgColor;
    namesEl.appendChild(namesCanvas);

    // The pane itself (namesEl) can be narrower or wider than the canvas -
    // defaults to an exact fit (today's look) until the user drags
    // #names-resizer, same convention as treePaneWidthPx for the tree pane.
    var namesPaneWidth = options.namesPaneWidth != null ? options.namesPaneWidth : namesWidth;
    namesEl.style.width = namesPaneWidth + 'px';

    nctx.font = FONT;
    nctx.textBaseline = 'middle';
    nctx.textAlign = 'left';
    // r.displayName (set by scripts.js from displayLabelMap) is the same
    // "<Long Name>_<coverage>@<Unique ID...>" text the tree itself shows
    // for established database taxa and their paralogs - r.name (the raw
    // tip name) stays the key into seqMap above, unaffected by which text
    // is drawn here. A paralog row (displayKind === 'paralog') draws in
    // blue (paralogColor), matching TreeRenderer's styling for the same tip.
    rows.forEach(function (r) {
      nctx.fillStyle = r.displayKind === 'paralog' ? paralogColor : textColor;
      nctx.fillText(r.displayName || r.name, NAME_PADDING, r.y);
    });

    // Keeps the ruler row's spacer (the blank stretch over the names
    // column) the same width as the names pane's own actual rendered width -
    // not namesWidth (the canvas's full content width), which is only the
    // same thing while the pane's at its default size - so the ruler's
    // ticks stay lined up with the sequence columns below regardless of how
    // #names-resizer has been dragged.
    rulerSpacerEl.style.width = namesPaneWidth + 'px';

    return {width: seqWidth, height: height, namesWidth: namesWidth, colWidth: colWidth};
  }

  // The fixed ticks' spacing for a given column width: every 10 columns
  // at the default width (unchanged from before zoom existed), widening
  // to 20/50/100/... as columns shrink, so the position numbers never
  // crowd into each other.
  function pickRulerInterval(colWidth) {
    var steps = [10, 20, 50, 100, 200, 500, 1000, 2000, 5000, 10000, 20000, 50000];
    for (var k = 0; k < steps.length; k++) {
      if (steps[k] * colWidth >= 45) return steps[k];
    }
    return steps[steps.length - 1];
  }

  return {render: render, COL_WIDTH: COL_WIDTH};
})();
