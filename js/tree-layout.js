'use strict';

// Computes a simple rectangular layout over a rooted tree (as produced by
// TreeModel.getRootedTree). Mutates each node with `x` and `y` fields.
//
// x: cumulative distance from the root (branch lengths if useBranchLengths,
//    otherwise one unit per tree level - a cladogram).
// y: vertical slot, tips are evenly spaced integers, internal nodes are the
//    midpoint of their children.

window.TreeLayout = (function () {

  function computeLayout(root, options) {
    options = options || {};
    const useBranchLengths = options.useBranchLengths !== false;

    let nextY = 0;

    function assignY(node) {
      if (!node.children || node.children.length === 0) {
        node.y = nextY;
        nextY += 1;
        return;
      }

      node.children.forEach(assignY);
      const ys = node.children.map(c => c.y);
      node.y = (Math.min(...ys) + Math.max(...ys)) / 2;
    }

    function assignX(node, parentX) {
      const rawLength = node.length;
      const step = useBranchLengths
        ? (rawLength == null || isNaN(rawLength) ? 0 : rawLength)
        : (node.idx === root.idx ? 0 : 1);
      node.x = parentX + step;
      (node.children || []).forEach(c => assignX(c, node.x));
    }

    assignY(root);
    assignX(root, 0);

    let maxX = 0;
    let tipCount = 0;
    (function walk(node) {
      maxX = Math.max(maxX, node.x);
      if (!node.children || node.children.length === 0) tipCount += 1;
      (node.children || []).forEach(walk);
    })(root);

    return { root, tipCount, maxX, maxY: Math.max(0, tipCount - 1) };
  }

  return { computeLayout };
})();
