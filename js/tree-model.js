'use strict';

// An unrooted tree graph representation that supports re-rooting.
//
// graph.nodes[i] = {
//   idx, name (leaf only), label (internal only), support (internal only),
//   isLeaf, neighbors: [{ idx, length }, ...]
// }
// graph.rootIdx is just the node currently used as the display root - the
// rooted parent/child directions are derived on demand, so re-rooting never
// requires mutating the rest of the graph.

window.TreeModel = (function () {

  function buildGraphFromNested(nestedRoot) {
    const nodes = [];

    function addNode(partial) {
      const idx = nodes.length;
      nodes.push(Object.assign({ idx, neighbors: [] }, partial));
      return idx;
    }

    function connect(aIdx, bIdx, length) {
      const len = (length == null || isNaN(length)) ? 0 : length;
      nodes[aIdx].neighbors.push({ idx: bIdx, length: len });
      nodes[bIdx].neighbors.push({ idx: aIdx, length: len });
    }

    function visit(n) {
      const isLeaf = !n.children || n.children.length === 0;
      const idx = addNode({
        name: isLeaf ? n.name : null,
        label: isLeaf ? null : n.label,
        support: isLeaf ? null : n.support,
        isLeaf: isLeaf
      });

      if (!isLeaf) {
        for (const child of n.children) {
          const childIdx = visit(child);
          connect(idx, childIdx, child.length);
        }
      }

      return idx;
    }

    const rootIdx = visit(nestedRoot);
    return { nodes, rootIdx };
  }

  // Builds a rooted tree (parent -> children, with branch lengths) by
  // walking the graph outward from `rootIdx`. Does not mutate the graph.
  function getRootedTree(graph, rootIdx) {
    const nodes = graph.nodes;
    const visited = new Array(nodes.length).fill(false);

    function build(idx, incomingLength) {
      visited[idx] = true;
      const n = nodes[idx];
      const node = {
        idx,
        name: n.name,
        label: n.label,
        support: n.support,
        length: incomingLength,
        children: []
      };

      for (const nb of n.neighbors) {
        if (!visited[nb.idx]) {
          node.children.push(build(nb.idx, nb.length));
        }
      }

      return node;
    }

    return build(rootIdx, 0);
  }

  // Splits the edge between nodeAIdx and nodeBIdx, inserting a new node
  // `lengthFromA` away from nodeAIdx, and makes that new node the root.
  // Returns the new node's index.
  function rerootOnEdge(graph, nodeAIdx, nodeBIdx, lengthFromA) {
    const nodes = graph.nodes;
    const nodeA = nodes[nodeAIdx];
    const edgeIdx = nodeA.neighbors.findIndex(nb => nb.idx === nodeBIdx);

    if (edgeIdx === -1) {
      throw new Error('rerootOnEdge: nodes are not adjacent');
    }

    const totalLength = nodeA.neighbors[edgeIdx].length;
    const lenA = Math.max(0, Math.min(totalLength, lengthFromA));
    const lenB = totalLength - lenA;

    // If the split point is (near) an existing endpoint, just root there
    // instead of creating a degenerate zero-length node.
    if (lenA <= 1e-9) { graph.rootIdx = nodeAIdx; return nodeAIdx; }
    if (lenB <= 1e-9) { graph.rootIdx = nodeBIdx; return nodeBIdx; }

    nodeA.neighbors.splice(edgeIdx, 1);
    const nodeB = nodes[nodeBIdx];
    const backEdgeIdx = nodeB.neighbors.findIndex(nb => nb.idx === nodeAIdx);
    nodeB.neighbors.splice(backEdgeIdx, 1);

    const newIdx = nodes.length;
    nodes.push({ idx: newIdx, name: null, label: null, support: null, isLeaf: false, neighbors: [] });

    nodes[newIdx].neighbors.push({ idx: nodeAIdx, length: lenA });
    nodeA.neighbors.push({ idx: newIdx, length: lenA });

    nodes[newIdx].neighbors.push({ idx: nodeBIdx, length: lenB });
    nodeB.neighbors.push({ idx: newIdx, length: lenB });

    graph.rootIdx = newIdx;
    return newIdx;
  }

  // Weighted single-source traversal over the tree (there is exactly one
  // path between any two nodes, so a simple DFS/BFS gives true distances).
  function farthestNode(graph, fromIdx) {
    const nodes = graph.nodes;
    const dist = new Array(nodes.length).fill(-1);
    const parent = new Array(nodes.length).fill(-1);

    dist[fromIdx] = 0;
    const stack = [fromIdx];
    let farIdx = fromIdx;

    while (stack.length) {
      const cur = stack.pop();
      for (const nb of nodes[cur].neighbors) {
        if (dist[nb.idx] === -1) {
          dist[nb.idx] = dist[cur] + nb.length;
          parent[nb.idx] = cur;
          if (dist[nb.idx] > dist[farIdx]) farIdx = nb.idx;
          stack.push(nb.idx);
        }
      }
    }

    return { farIdx, dist, parent };
  }

  // Classic tree-diameter midpoint rooting: find one end of the diameter (A)
  // by traversing from an arbitrary leaf, find the other end (B) by
  // traversing from A, then root at the midpoint (by branch length) of the
  // A-B path. Returns the new root node index.
  function midpointRoot(graph) {
    const nodes = graph.nodes;
    if (nodes.length < 3) return graph.rootIdx;

    const anyLeafIdx = nodes.findIndex(n => n.isLeaf);
    const startIdx = anyLeafIdx === -1 ? 0 : anyLeafIdx;

    const pass1 = farthestNode(graph, startIdx);
    const A = pass1.farIdx;
    const pass2 = farthestNode(graph, A);
    const B = pass2.farIdx;
    const total = pass2.dist[B];
    const half = total / 2;

    // Reconstruct the A -> B path.
    const path = [];
    let cur = B;
    while (cur !== -1) {
      path.push(cur);
      cur = pass2.parent[cur];
    }
    path.reverse(); // now A ... B

    let acc = 0;
    for (let i = 0; i < path.length - 1; i++) {
      const segLen = pass2.dist[path[i + 1]] - pass2.dist[path[i]];
      if (acc + segLen >= half) {
        const lengthFromA = half - acc;
        return rerootOnEdge(graph, path[i], path[i + 1], lengthFromA);
      }
      acc += segLen;
    }

    graph.rootIdx = B;
    return B;
  }

  // Ladderizes a rooted tree in place - the same "Order nodes" display
  // option FigTree and Pear Tree offer, sorting every node's children by
  // descendant tip count instead of leaving them in file/graph order.
  // direction 'asc' puts each node's smallest clade first (top), so the
  // tree fans out into the classic ladder shape reading top-to-bottom
  // small-to-large; 'desc' reverses that, largest clade first. Only
  // reorders `root.children` (recursively) - it's given a tree freshly
  // built by getRootedTree, so there's no underlying graph state to keep
  // in sync, and the caller (js/scripts.js's renderFromGraph) re-applies
  // it on every render for exactly that reason: a fresh getRootedTree call
  // would otherwise forget the ordering the next time anything re-renders
  // (re-rooting, toggling branch lengths, etc).
  function ladderize(root, direction) {
    const sign = direction === 'desc' ? -1 : 1;
    const tipCounts = new Map();

    function visit(node) {
      if (!node.children || node.children.length === 0) {
        tipCounts.set(node, 1);
        return 1;
      }
      node.children.forEach(visit);
      node.children.sort((a, b) => sign * (tipCounts.get(a) - tipCounts.get(b)));
      const total = node.children.reduce((sum, c) => sum + tipCounts.get(c), 0);
      tipCounts.set(node, total);
      return total;
    }

    visit(root);
  }

  // Gives every internal node of a rooted tree a `cladeKey` - its sorted
  // descendant tip names, joined - and every node a `leafNames` array.
  // Keyed on the tip set rather than node.idx so a collapsed clade (see
  // js/scripts.js's collapsedClades) stays collapsed across anything that
  // rebuilds the rooted tree without changing that clade's membership:
  // ladderizing, the branch-lengths toggle, and re-rooting outside it.
  function annotateCladeKeys(root) {
    (function visit(node) {
      if (!node.children || node.children.length === 0) {
        node.leafNames = [node.name];
        return;
      }
      node.children.forEach(visit);
      node.leafNames = [].concat.apply([], node.children.map(c => c.leafNames));
      node.cladeKey = node.leafNames.slice().sort().join('\n');
    })(root);
  }

  // Returns a NEW graph with every leaf named in `names` (a Set) removed,
  // keeping the current display root (graph.rootIdx) as the root. An
  // internal node left with a single child is dissolved into that child,
  // the two branch lengths summed - the usual "prune" operation (what
  // ete3's prune / nw_prune do) - so no unary nodes are left behind. That
  // child keeps its own support/label; the dissolved node's is dropped,
  // since it no longer describes any split. A root left with one child
  // hands the root role to that child (the root's own branch length
  // means nothing). Returns null if nothing would be left.
  function pruneLeaves(graph, names) {
    function prune(node) {
      if (!node.children || node.children.length === 0) {
        return names.has(node.name) ? null : node;
      }
      const kept = node.children.map(prune).filter(Boolean);
      if (kept.length === 0) return null;
      if (kept.length === 1) {
        const only = kept[0];
        return Object.assign({}, only, { length: (node.length || 0) + (only.length || 0) });
      }
      return Object.assign({}, node, { children: kept });
    }

    const pruned = prune(getRootedTree(graph, graph.rootIdx));
    if (!pruned) return null;
    pruned.length = 0;
    return buildGraphFromNested(pruned);
  }

  // Newick text for the graph, rooted at its current display root (so any
  // rerooting the user did is what gets written). Branch lengths are
  // written only if the tree has at least one nonzero one - the graph
  // stores a missing length as 0 (see buildGraphFromNested's connect), so
  // a cladogram would otherwise come back out with ":0" on every branch.
  // Internal nodes get their support value, or failing that their label.
  function toNewick(graph) {
    const rooted = getRootedTree(graph, graph.rootIdx);
    let anyLength = false;
    (function scan(node) {
      if (node.length) anyLength = true;
      node.children.forEach(scan);
    })(rooted);

    // Unquoted Newick names can't contain whitespace or any of ()[]':;,
    // - anything that does gets single-quoted, with embedded quotes
    // doubled, per the Newick spec.
    function quote(name) {
      if (name == null || name === '') return '';
      return /[\s()[\]':;,]/.test(name) ? "'" + name.replace(/'/g, "''") + "'" : name;
    }

    function write(node, isRoot) {
      let s;
      if (node.children.length === 0) {
        s = quote(node.name);
      } else {
        s = '(' + node.children.map(c => write(c, false)).join(',') + ')';
        if (node.support != null) s += node.support;
        else if (node.label) s += quote(node.label);
      }
      if (anyLength && !isRoot) s += ':' + node.length;
      return s;
    }

    return write(rooted, true) + ';\n';
  }

  return {
    buildGraphFromNested,
    pruneLeaves,
    toNewick,
    getRootedTree,
    rerootOnEdge,
    midpointRoot,
    ladderize,
    annotateCladeKeys
  };
})();
