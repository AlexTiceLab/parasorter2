'use strict';

// Renders a laid-out tree (see TreeLayout) into an SVG using Snap.svg, and
// attaches the same ortholog/paralog/delete TypeSelector markers ParaSorter
// has always used next to each tip label.

window.TypeSelector = function TypeSelector() {
  var me = {
    MODES: [null, 'o', 'p', 'd'],

    // x/y is the top-left corner of the first (ortholog) box - the caller
    // (render(), below) derives it from this row's own label so the boxes
    // sit right after the tip's name. afterEl is a DOM insertion anchor
    // (also this row's own label) - draw() inserts the boxes right after
    // it, so they paint on top of it in the same z-order as before.
    init: function (svg, x, y, size, mode, afterEl) {
      mode = mode == null ? null : mode.replace(/\*/g, '');

      if (!me.MODES.includes(mode)) {
        console.log("error with mode: " + mode);
      }

      me.size = size;
      me.svg = svg;
      me.x = x;
      me.y = y;
      me.afterEl = afterEl;

      me.ort_box = null;
      me.par_box = null;
      me.del_box = null;

      me.mode = mode;

      return me;
    },

    draw: function () {
      var w = me.x;
      var h = me.y;

      var text_w = w + 1;
      var text_h = h + 8;

      var checkmark_text_attrs = {
        "font-size"   : 12,
        "fill"        : 'black',
        "stroke"      : 'none',
        "font-weight" : 'bold',
        "cursor"      : "pointer"
      };

      me.ort_box = me.svg.rect(w, h, me.size, me.size);
      me.ort_box.attr({class: "checkmark", fill: "#a3ffb8", cursor: "pointer"});
      me.ort_mark = me.svg.text(text_w, text_h, 'o');
      me.ort_mark.attr(checkmark_text_attrs);
      me.ort_shape = me.svg.group(me.ort_box, me.ort_mark);
      me.afterEl.after(me.ort_shape);

      w = w + me.ort_box.getBBox().width + 5;
      text_w = w + 1;
      me.par_box = me.svg.rect(w, h, me.size, me.size);
      me.par_box.attr({class: "checkmark", fill: "#f1f49c", cursor: "pointer"});
      me.par_mark = me.svg.text(text_w, text_h, 'p');
      me.par_mark.attr(checkmark_text_attrs);
      me.par_shape = me.svg.group(me.par_box, me.par_mark);
      me.ort_shape.after(me.par_shape);

      w = w + me.par_box.getBBox().width + 5;
      text_w = w + 1;
      me.del_box = me.svg.rect(w, h, me.size, me.size);
      me.del_box.attr({class: "checkmark", fill: "#f7b08a", cursor: "pointer"});
      me.del_mark = me.svg.text(text_w, text_h, 'd');
      me.del_mark.attr(checkmark_text_attrs);
      me.del_shape = me.svg.group(me.del_box, me.del_mark);
      me.par_shape.after(me.del_shape);

      me.ort_shape.click(function () { me.changeMode('o'); });
      me.par_shape.click(function () { me.changeMode('p'); });
      me.del_shape.click(function () { me.changeMode('d'); });

      me.redrawMark();
    },

    redrawMark: function () {
      me.ort_mark.attr({opacity: 0});
      me.par_mark.attr({opacity: 0});
      me.del_mark.attr({opacity: 0});

      switch (me.mode) {
        case 'o': me.ort_mark.attr({opacity: 1}); break;
        case 'p': me.par_mark.attr({opacity: 1}); break;
        case 'd': me.del_mark.attr({opacity: 1}); break;
      }
    },

    changeMode: function (new_mode) {
      if (!me.MODES.includes(new_mode)) {
        console.log("error with mode: " + new_mode);
        return;
      }

      me.mode = new_mode;
      me.redrawMark();

      if (typeof window.onTaxonModeChanged === 'function') {
        window.onTaxonModeChanged();
      }
    },

    remove: function () {
      me.ort_box.remove();
      me.ort_mark.remove();
      me.ort_shape.remove();

      me.par_box.remove();
      me.par_mark.remove();
      me.par_shape.remove();

      me.del_box.remove();
      me.del_mark.remove();
      me.del_shape.remove();
    }
  };

  return me;
};

window.TreeRenderer = (function () {
  var LEFT_MARGIN = 20;
  var TOP_MARGIN = 20;
  var RIGHT_LABEL_SPACE = 400;
  var ROW_HEIGHT = 22;
  var MAX_X_UNIT_WIDTH = 900;
  // Size of the suspicious-clade warning triangle. Module-level rather than
  // local to the clade pass that draws it, because the support values are
  // drawn earlier (in draw()) at the very same node and need to know how
  // much room the triangle will take.
  var FLAG_HALF_WIDTH = 12;
  var FLAG_HEIGHT = 22;
  // Blank strip reserved directly above row 0, on top of TOP_MARGIN - the
  // tree itself draws nothing in it. AlignmentRenderer's column-position
  // ruler lives in its own element now (#alignment-ruler-row, sticky, so it
  // stays in view when the page scrolls down - see its own comment), sized
  // to this same height, so this blank strip is what keeps the tree's row 0
  // lined up with the alignment's despite the two panels getting to that
  // row via different means (a blank margin here, a separate sticky
  // element's height there).
  var RULER_HEIGHT = 24;

  // PhyloFisher hit-naming convention: "<UniqueID>_<n>_<method>_q<tier><n|c>".
  // Quality tier 1 ("_q1n" / "_q1c") is the search's best guess at a true
  // ortholog for that taxon - bold those labels to flag them.
  var PUTATIVE_ORTHOLOG_RE = /_q1[nc]$/i;

  function render(containerEl, layout, options) {
    options = options || {};
    var colorMap = options.colorMap || new Map();
    var tooltipMap = options.tooltipMap || new Map();
    var displayLabelMap = options.displayLabelMap || new Map();
    var suspiciousClades = options.suspiciousClades || [];
    var onBranchClick = options.onBranchClick || function () {};
    // Concat Select mode's per-tip visuals - tip name -> {color, groupId,
    // mode, dimmed}. `color`/`groupId`/`mode` mark a tip already in a
    // concat group (its own highlight color, one per group, plus the
    // group's current o/p destination, shown in its outline box's
    // tooltip only - the actual o/p control lives once per group in
    // js/scripts.js's #concat-groups-panel, not repeated on every member
    // tip here); `dimmed` marks a tip that's currently ineligible to join
    // whichever group is "open" (a different taxon) - see
    // js/scripts.js's buildConcatVisualMap for how this gets built. Tips
    // with none of these get drawn exactly as before. onTipClick fires
    // for ANY leaf-label click when enableTagging is on, the same
    // unconditional-wiring/handler-checks-the-mode pattern onBranchClick
    // already uses for rerootMode.
    var concatVisual = options.concatVisual || new Map();
    var onTipClick = options.onTipClick || function () {};
    var darkMode = !!options.darkMode;
    // Standalone mode has no project database to save ortholog/paralog/
    // delete decisions into (js/scripts.js only ever passes false there),
    // so it skips drawing the TypeSelector markers entirely rather than
    // show clickable controls with nowhere for their answer to go.
    var enableTagging = options.enableTagging !== false;

    // The tree's own drawn colors (Snap.svg attrs, not CSS) - text and the
    // default (uncolored) branch color need a light-on-dark palette in
    // dark mode; a colorMap-driven taxon background (a real data color, not
    // a theme choice) and the suspicious-clade/warning colors stay the same
    // either way, already legible on both.
    var textColor = darkMode ? '#e4e4e7' : '#000';
    var paralogColor = darkMode ? '#7aa2f7' : 'blue';
    var branchDefaultColor = darkMode ? '#8a8a8e' : '#555';

    var xUnitWidth = layout.maxX > 0 ? Math.max(MAX_X_UNIT_WIDTH / layout.maxX, 20) : 40;
    var width = LEFT_MARGIN * 2 + layout.maxX * xUnitWidth + RIGHT_LABEL_SPACE;
    var height = TOP_MARGIN * 2 + RULER_HEIGHT + layout.maxY * ROW_HEIGHT;

    var svgEl = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svgEl.setAttribute('width', width);
    svgEl.setAttribute('height', height);
    svgEl.setAttribute('viewBox', '0 0 ' + width + ' ' + height);
    svgEl.style.backgroundColor = darkMode ? '#1e1e1e' : '#fff';
    containerEl.innerHTML = '';
    containerEl.appendChild(svgEl);

    var svg = Snap(svgEl);
    var elements = {};
    var leafY = {}; // tip name -> row-center pixel y, for the suspicious-clade pass below

    function px(node) { return LEFT_MARGIN + node.x * xUnitWidth; }
    function py(node) { return TOP_MARGIN + RULER_HEIGHT + node.y * ROW_HEIGHT; }

    // Computes the shared tip color for each subtree bottom-up (a node gets
    // a color only if every tip below it maps to that same color), so whole
    // monophyletic clades get painted in one pass instead of recomputing per node.
    function computeColors(node) {
      if (!node.children || node.children.length === 0) {
        node._color = colorMap.get(node.name) || null;
        return node._color;
      }
      var common;
      for (var i = 0; i < node.children.length; i++) {
        var c = computeColors(node.children[i]);
        if (i === 0) common = c;
        else if (common !== c) common = null;
      }
      node._color = common || null;
      return node._color;
    }

    computeColors(layout.root);

    function draw(node, parent) {
      var x = px(node), y = py(node);
      var color = node._color || branchDefaultColor;

      if (parent) {
        var parentX = px(parent);
        var line = svg.line(parentX, y, x, y);
        line.attr({stroke: color, strokeWidth: 1.5});
        line.node.classList.add('branch-line');
        line.click(function () { onBranchClick(parent, node); });
      }

      if (node.children && node.children.length) {
        var childYs = node.children.map(py);
        svg.line(x, Math.min.apply(null, childYs), x, Math.max.apply(null, childYs))
          .attr({stroke: color, strokeWidth: 1.5});

        if (node.support != null) {
          // Centered on the node's own branch line (y), not sitting above
          // it - dominant-baseline: middle centers the glyph on the given
          // y itself rather than treating y as its (bottom) baseline.
          // If this node anchors a suspicious clade, the ⚠ flag gets drawn
          // centered on (x, y) later and would bury the number underneath
          // it, so start the text clear of the triangle's right edge instead.
          var supportX = x + 3 + (flaggedNodes.has(node) ? FLAG_HALF_WIDTH : 0);
          svg.text(supportX, y, String(node.support))
            .attr({fontSize: 9, fill: textColor, fontWeight: 'bold', 'dominant-baseline': 'middle'});
        }

        node.children.forEach(function (child) { draw(child, node); });
      } else {
        // The rendered text is node.name's own display label when it has
        // one (an established database taxon, one of its paralogs, or a
        // candidate hit for a newly-added taxon - see
        // Project.buildDisplayLabelMap) and just node.name otherwise; every
        // lookup below (tooltip, taxonomy, elements/leafY, the type
        // selector) still keys off the raw node.name, which stays the
        // tip's identity regardless of what's drawn on screen. Only the
        // 'paralog' kind gets special styling below - 'ortholog' and
        // 'addition' both just render like any other tip (black, normal
        // colorMap-driven background, if any).
        var displayEntry = displayLabelMap.get(node.name);
        var labelText = displayEntry ? displayEntry.text : node.name;
        // A paralog's display label always renders in blue with no
        // background box, matching forest.py's own para_from_meta()
        // styling - regardless of whatever colorMap/node._color would
        // otherwise say for this tip.
        var isParalogDisplay = !!displayEntry && displayEntry.kind === 'paralog';
        // A colored highlight box (below) is a real data color, not a
        // theme choice, and doesn't change between light/dark mode -
        // black has always read fine on it (see every tree_colors.tsv
        // color used so far), so text sitting on one stays black
        // regardless of theme; only an otherwise-uncolored tip's text
        // needs to flip for contrast against the (theme-aware) page
        // background instead.
        var onColoredBg = !!node._color && !isParalogDisplay;

        // Concat Select mode's own visuals for this tip, if any - see the
        // concatVisual option comment above.
        var concatInfo = concatVisual.get(node.name) || null;
        var concatGrouped = !!(concatInfo && concatInfo.color);

        var label = svg.text(x + 6, y + 4, labelText);
        label.attr({fontSize: 12, fill: isParalogDisplay ? paralogColor : (onColoredBg ? '#000' : textColor), fontFamily: 'monospace'});
        label.node.classList.add('tip-label');
        if (isParalogDisplay) label.node.classList.add('paralog-display-label');
        if (PUTATIVE_ORTHOLOG_RE.test(node.name)) {
          label.attr({fontWeight: 'bold'});
          label.node.classList.add('putative-ortholog');
        }
        if (enableTagging) label.click(function () { onTipClick(node.name); });

        // Taxon color renders as a solid box behind the label rather than
        // as the label's own font color, so the tip name stays legible.
        // The box spans from the branch tip all the way to the right edge
        // of the tree area (like a full-row highlight), not just tightly
        // around the text, and fills the full row height with no gap at
        // all against neighboring rows, colored or not.
        var highlight = null;
        if (node._color && !isParalogDisplay) {
          highlight = svg.rect(x + 4, y - ROW_HEIGHT / 2, Math.max(width - LEFT_MARGIN - (x + 4), 0), ROW_HEIGHT);
          highlight.attr({fill: node._color});
          highlight.node.classList.add('tip-label-bg');
          label.before(highlight);
        }

        // Dimmed = this tip is currently ineligible to join whichever
        // concat group is "open" (a different taxon, or unresolvable at
        // all) - visually rules out a mismatched click rather than
        // rejecting it after the fact. Never applies to a tip already IN
        // a group (concatGrouped) - removing it from that group by
        // clicking it again is always valid, regardless of taxon.
        if (concatInfo && concatInfo.dimmed) {
          label.attr({opacity: 0.35});
          label.node.classList.add('concat-dimmed');
          if (highlight) highlight.attr({opacity: 0.35});
        }

        var tooltip = tooltipMap.get(node.name);
        if (tooltip) {
          var titleEl = document.createElementNS('http://www.w3.org/2000/svg', 'title');
          titleEl.textContent = tooltip;
          label.node.appendChild(titleEl);
        }

        // A stroked (unfilled) outline around just the label - not the
        // full-row band the taxon-color highlight above uses - so a
        // concat group's own color reads as "this tip" rather than being
        // mistaken for another taxon-color row. One color per group (see
        // buildConcatVisualMap), so several groups in one gene tree stay
        // visually distinct from each other.
        if (concatGrouped) {
          var gBBox = label.getBBox();
          var groupBox = svg.rect(gBBox.x - 3, gBBox.y - 2, gBBox.width + 6, gBBox.height + 4);
          groupBox.attr({fill: 'none', stroke: concatInfo.color, strokeWidth: 2, rx: 3});
          groupBox.node.classList.add('concat-group-box');
          var groupTooltip = document.createElementNS('http://www.w3.org/2000/svg', 'title');
          groupTooltip.textContent = 'Marked to collapse into one sequence with its group, destined for the '
            + (concatInfo.mode === 'p' ? 'paralog' : 'ortholog') + ' (' + concatInfo.mode + ') slot.';
          groupBox.node.appendChild(groupTooltip);
          label.after(groupBox);
        }

        // Right after this tip's own label - however far right that ends
        // up being, so the boxes always sit immediately next to the name
        // they belong to, wherever the user has scrolled to read it. A
        // grouped tip gets none of these at all - its own o/p/d checkmark
        // no longer applies (elements[node.name].type_selector stays
        // null for it, same as standalone mode's tips - js/scripts.js
        // guards every .type_selector access against that already), and
        // its group's o/p DESTINATION isn't set here per-tip either -
        // that's the one control in js/scripts.js's #concat-groups-panel,
        // not repeated on every member tip (the outline box above still
        // carries it in its tooltip, for a quick per-tip hover check).
        var typeSelector = null;
        if (!concatGrouped && enableTagging) {
          var labelBBox = label.getBBox();
          var typeSelectorX = labelBBox.x + labelBBox.width + 5;
          var typeSelectorY = labelBBox.y + labelBBox.height / 2 - 5;
          typeSelector = window.TypeSelector().init(svg, typeSelectorX, typeSelectorY, 10, null, label);
          typeSelector.draw();
        }

        elements[node.name] = {element: label, type_selector: typeSelector, klass: ''};
        leafY[node.name] = y;
      }
    }

    // Suspicious clades (see js/suspicious-clades.js) are just leaf-name
    // sets - independent of rooting - so mapping one onto THIS render
    // means finding the node in THIS layout whose full set of descendant
    // leaves matches it exactly: that's the clade's anchor here, and
    // that node's own parent tells us where the branch leading to it
    // starts. Returns null if the current rooting happens to split the
    // clade across the root (rare - only if the user rerooted inside it).
    function findCladeAnchor(root, leafNameSet) {
      var found = null;

      function walk(node, parent) {
        var isLeaf = !node.children || node.children.length === 0;
        if (isLeaf) {
          var self = new Set();
          if (leafNameSet.has(node.name)) self.add(node.name);
          return self;
        }
        var merged = new Set();
        node.children.forEach(function (child) {
          walk(child, node).forEach(function (name) { merged.add(name); });
        });
        // merged only ever gains names already confirmed to be in
        // leafNameSet, so reaching the same size means merged === leafNameSet -
        // and since this check happens bottom-up, the first node to reach
        // it is the smallest (deepest) one, i.e. the true anchor.
        if (!found && merged.size === leafNameSet.size) found = {node: node, parent: parent};
        return merged;
      }

      walk(root, null);
      return found;
    }

    // Anchors are resolved before anything is drawn: draw() has to know
    // which nodes end up under a ⚠ so it can shift those nodes' support
    // values out from under it. Clades whose anchor is null (split across
    // the current root) drop out here, and so are skipped by the drawing
    // pass below as well.
    var cladeAnchors = suspiciousClades.map(function (clade) {
      return {clade: clade, anchor: findCladeAnchor(layout.root, new Set(clade.leaves))};
    }).filter(function (entry) { return entry.anchor; });
    var flaggedNodes = new Set(cladeAnchors.map(function (entry) { return entry.anchor.node; }));

    draw(layout.root, null);

    function addTitle(el, text) {
      var t = document.createElementNS('http://www.w3.org/2000/svg', 'title');
      t.textContent = text;
      el.appendChild(t);
    }

    // A translucent gray fill (so the taxon color bands and text
    // underneath both stay legible) plus a dashed outline, starting
    // halfway along the branch leading into the clade rather than at the
    // left edge of the canvas, and a large ⚠ right on the branching node
    // itself - both anchored to the clade's actual position in the tree
    // instead of a fixed spot, so they still make sense after rerooting.
    cladeAnchors.forEach(function (entry) {
      var clade = entry.clade;
      var anchor = entry.anchor;

      var ys = clade.leaves.map(function (name) { return leafY[name]; }).filter(function (y) { return y != null; });
      if (ys.length === 0) return;

      var top = Math.min.apply(null, ys) - ROW_HEIGHT / 2;
      var bottom = Math.max.apply(null, ys) + ROW_HEIGHT / 2;
      var tooltip = 'Suspicious clade: mixes ' + clade.groups.join(', ');

      var nodeX = px(anchor.node);
      var nodeY = py(anchor.node);
      var branchStartX = anchor.parent ? px(anchor.parent) : LEFT_MARGIN;
      var boxLeft = (branchStartX + nodeX) / 2;

      // pointerEvents: 'none' - this box is drawn on top of every tip in
      // its row range (deliberately, so its gray tint dims even an opaque
      // taxon-color highlight underneath), which otherwise swallows every
      // click meant for THOSE tips' own elements - their o/p/d boxes, their
      // branch line, everything - making a suspicious clade's tips
      // impossible to tag or reroot on. This box's own hover tooltip is
      // lost with it, but the ⚠ flag below carries the identical text and
      // stays hoverable (it's small and positioned off to the side, not
      // covering any tip's own controls).
      var box = svg.rect(boxLeft, top + 1, Math.max(width - 2 - boxLeft, 0), bottom - top - 2);
      box.attr({fill: '#808080', fillOpacity: 0.25, stroke: '#e64980', strokeWidth: 2, strokeDasharray: '6,3', pointerEvents: 'none'});
      box.node.classList.add('suspicious-clade-box');

      // Built from plain shapes rather than the "⚠" character: a real
      // emoji glyph is a single-color (or fixed-palette) image as far as
      // SVG is concerned, so `fill` can't recolor just the "!" inside it
      // independently of the triangle - drawing them as separate shapes
      // can.
      var triangle = svg.path(
        'M ' + nodeX + ',' + (nodeY - FLAG_HEIGHT / 2) +
        ' L ' + (nodeX - FLAG_HALF_WIDTH) + ',' + (nodeY + FLAG_HEIGHT / 2) +
        ' L ' + (nodeX + FLAG_HALF_WIDTH) + ',' + (nodeY + FLAG_HEIGHT / 2) + ' Z'
      );
      triangle.attr({fill: '#ffcc00', stroke: '#000', strokeWidth: 1.2, strokeLinejoin: 'round'});

      var bang = svg.text(nodeX, nodeY + 6, '!');
      bang.attr({fontSize: 15, fontWeight: 'bold', fontFamily: 'sans-serif', fill: '#e03131', textAnchor: 'middle'});

      var flag = svg.group(triangle, bang);
      flag.node.classList.add('suspicious-clade-flag');
      addTitle(flag.node, tooltip);
    });

    return {svg: svg, svgEl: svgEl, elements: elements, width: width, height: height};
  }

  // ROW_HEIGHT/TOP_MARGIN/RULER_HEIGHT are exposed so other renderers (the
  // alignment panel) can place their own rows at the exact same pixel
  // position as the matching tree leaf, without duplicating these
  // constants.
  return {render: render, ROW_HEIGHT: ROW_HEIGHT, TOP_MARGIN: TOP_MARGIN, RULER_HEIGHT: RULER_HEIGHT};
})();
