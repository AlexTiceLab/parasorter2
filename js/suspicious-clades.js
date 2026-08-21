'use strict';

// Ports PhyloFisher's forest.py suspicious_clades() (lines 72-103) to find
// well-supported clades that mix taxa from more than one Higher Taxonomy
// group - a red flag for contamination, HGT, or a misplaced sequence.
//
// Faithful to the original:
//   - the tree is always analyzed on a MIDPOINT-ROOTED copy, independent of
//     whatever rooting is currently displayed (forest.py always does
//     `t.get_midpoint_outgroup(); t.set_outgroup(R)` first);
//   - a clade qualifies if its defining node has support >= 70 AND fewer
//     leaves than the rest of the tree ("encompasses less than half of all
//     organisms") AND more than one leaf;
//   - it's flagged "suspicious" if its leaves resolve to more than one
//     distinct Higher Taxonomy.
//
// Unlike forest.py's naive `org.split('..')[0]` / `org.split('_')[0]`
// (which doesn't validate against real IDs), this uses Project.resolveTip
// - already the more accurate implementation of the same convention.

window.SuspiciousClades = (function () {

  function cloneGraph(graph) {
    return {
      rootIdx: graph.rootIdx,
      nodes: graph.nodes.map(function (n) {
        return {
          idx: n.idx,
          name: n.name,
          label: n.label,
          support: n.support,
          isLeaf: n.isLeaf,
          neighbors: n.neighbors.map(function (nb) { return {idx: nb.idx, length: nb.length}; })
        };
      })
    };
  }

  function countLeaves(node) {
    if (!node.children || node.children.length === 0) return 1;
    var total = 0;
    node.children.forEach(function (c) { total += countLeaves(c); });
    return total;
  }

  function collectLeafNames(node, out) {
    if (!node.children || node.children.length === 0) { out.push(node.name); return out; }
    node.children.forEach(function (c) { collectLeafNames(c, out); });
    return out;
  }

  // Returns [{ leaves: [name, ...], groups: [taxonomy, ...] }, ...] for the
  // given graph - a fresh clone is midpoint-rooted internally, so this
  // never disturbs the graph's (or the display's) current rooting, and
  // gives the same answer regardless of how the tree is currently rooted
  // on screen.
  function findSuspiciousClades(graph, dbTaxa, inputTaxa) {
    if (!graph || graph.nodes.length < 3) return [];

    var clone = cloneGraph(graph);
    window.TreeModel.midpointRoot(clone);
    var rooted = window.TreeModel.getRootedTree(clone, clone.rootIdx);
    var totalLeaves = countLeaves(rooted);

    var supportedClades = [];
    (function walk(node, isRoot) {
      var isLeaf = !node.children || node.children.length === 0;
      if (!isRoot && !isLeaf) {
        var leafNames = collectLeafNames(node, []);
        if (node.support != null && node.support >= 70 && leafNames.length < (totalLeaves - leafNames.length)) {
          if (leafNames.length > 1) supportedClades.push(leafNames);
        }
      }
      (node.children || []).forEach(function (c) { walk(c, false); });
    })(rooted, true);

    var suspicious = [];
    supportedClades.forEach(function (leafNames) {
      var groups = new Set();
      leafNames.forEach(function (name) {
        var resolved = window.Project.resolveTip(name, dbTaxa, inputTaxa);
        if (resolved && resolved.info.higherTaxonomy) groups.add(resolved.info.higherTaxonomy);
      });
      if (groups.size > 1) {
        suspicious.push({leaves: leafNames, groups: Array.from(groups)});
      }
    });

    return suspicious;
  }

  return {findSuspiciousClades: findSuspiciousClades};
})();
