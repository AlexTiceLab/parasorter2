'use strict';

// Renders the taxonomy panel: one row per tree leaf, showing its "[Higher
// Lower]" taxonomy label (see Project.buildTaxonomyLabelMap), drawn at the
// exact same vertical position TreeRenderer draws that same leaf at (see
// TreeRenderer's own py()), so this panel stays lined up with both the tree
// and the alignment panel that sits to its right.
//
// This text used to be drawn directly inside the tree's own SVG, in a
// fixed-width right-aligned column - it's its own panel now instead, so the
// tree isn't stretched wide just to make room for it, and the taxonomy
// column can be resized (or scrolled past) independently.
//
// Drawn on a single <canvas>, same convention as AlignmentRenderer's own
// (much simpler here - no viewport windowing needed since this is just one
// short line of text per row, not per-column data across possibly
// thousands of columns).

window.TaxonomyRenderer = (function () {
  var PADDING = 8; // left/right padding around the text
  var FONT = '11px monospace';
  var STRIPE_WIDTH = 6; // same as TreeRenderer's own

  // containerEl: the pane's own element (#taxonomy-panel) - rebuilt from
  // scratch on every call, same as TreeRenderer/AlignmentRenderer.
  // rows: [{name, y, color, label?, stripes?}] (label/stripes only on a
  // collapsed clade's row - its text, and its colors when it has more
  // than one), y already in the same pixel space
  // TreeRenderer renders in (TOP_MARGIN + RULER_HEIGHT + node.y *
  // ROW_HEIGHT, scaled by treeScale) - see renderTaxonomyPanel in
  // scripts.js. color is the same tree_colors.tsv-derived taxon color (or
  // null) TreeRenderer paints that leaf's own row with - see its own
  // "Taxon color renders as a solid box" comment; drawn here the same way,
  // as a full-row background behind the text, so a row reads as the same
  // taxon whether you're looking at the tree, this panel, or the alignment.
  // 45° stripes cycling through `colors` across one row - the canvas
  // counterpart of TreeRenderer's stripe <pattern> for a mixed-color
  // collapsed clade. Stripes are anchored to the canvas origin rather
  // than the row, so they line up across the panel the way an SVG
  // userSpaceOnUse pattern does.
  function fillStripes(ctx, colors, top, width, height) {
    var period = STRIPE_WIDTH * Math.SQRT2; // horizontal width of one 45° stripe
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, top, width, height);
    ctx.clip();
    var bottom = top + height;
    var start = Math.floor((top - height) / period) - 1;
    for (var k = start; k * period - bottom <= width; k++) {
      var x0 = k * period - top; // where this stripe's left edge crosses y = top, sloping down-left
      ctx.fillStyle = colors[((k % colors.length) + colors.length) % colors.length];
      ctx.beginPath();
      ctx.moveTo(x0, top);
      ctx.lineTo(x0 + period, top);
      ctx.lineTo(x0 + period - height, bottom);
      ctx.lineTo(x0 - height, bottom);
      ctx.closePath();
      ctx.fill();
    }
    ctx.restore();
  }

  function render(containerEl, rows, taxonomyLabelMap, options) {
    options = options || {};
    var rowHeight = options.rowHeight || 22;
    var darkMode = !!options.darkMode;
    var bgColor = darkMode ? '#1e1e1e' : '#fff';
    var textColor = darkMode ? '#e4e4e7' : '#000';

    containerEl.innerHTML = '';

    var height = rows.reduce(function (m, r) { return Math.max(m, r.y + rowHeight / 2 + 4); }, 0);

    var canvas = document.createElement('canvas');
    var ctx = canvas.getContext('2d');
    // Measure with the real font before sizing the canvas - setting
    // canvas.width/height resets all context state (font included), so
    // this has to happen first (same gotcha as AlignmentRenderer's own
    // names canvas).
    ctx.font = FONT;
    // r.label overrides the map lookup - a collapsed clade's row (see
    // renderTaxonomyPanel in scripts.js) has no single tip name to look up.
    var texts = rows.map(function (r) { return r.label != null ? r.label : (taxonomyLabelMap.get(r.name) || ''); });
    var maxTextWidth = 0;
    texts.forEach(function (t) { maxTextWidth = Math.max(maxTextWidth, ctx.measureText(t).width); });
    var contentWidth = maxTextWidth + PADDING * 2;

    canvas.className = 'taxonomy-canvas';
    canvas.width = contentWidth;
    canvas.height = height;
    canvas.style.width = contentWidth + 'px';
    canvas.style.height = height + 'px';
    canvas.style.backgroundColor = bgColor;
    containerEl.appendChild(canvas);

    // The pane itself (containerEl) can be narrower or wider than the
    // canvas - defaults to an exact fit until the user drags
    // #taxonomy-resizer, same convention as namesPaneWidth in
    // AlignmentRenderer.
    var paneWidth = options.paneWidth != null ? options.paneWidth : contentWidth;
    containerEl.style.width = paneWidth + 'px';

    ctx.font = FONT;
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'left';
    rows.forEach(function (r, i) {
      // Full-row background, same convention as TreeRenderer's own
      // highlight box (no gap against neighboring rows, colored or not) -
      // black text has always read fine on a real data color, on either
      // theme, so only an otherwise-uncolored row's text needs to flip for
      // contrast against the (theme-aware) canvas background instead.
      if (r.stripes) {
        fillStripes(ctx, r.stripes, r.y - rowHeight / 2, contentWidth, rowHeight);
      } else if (r.color) {
        ctx.fillStyle = r.color;
        ctx.fillRect(0, r.y - rowHeight / 2, contentWidth, rowHeight);
      }
      if (texts[i]) {
        var onBg = !!(r.color || r.stripes);
        if (r.stripes) {
          // Same white halo TreeRenderer gives a striped collapsed label.
          ctx.lineWidth = 3;
          ctx.lineJoin = 'round';
          ctx.strokeStyle = '#fff';
          ctx.strokeText(texts[i], PADDING, r.y);
        }
        ctx.fillStyle = onBg ? '#000' : textColor;
        ctx.fillText(texts[i], PADDING, r.y);
      }
    });

    return {width: contentWidth, height: height};
  }

  return {render: render};
})();
