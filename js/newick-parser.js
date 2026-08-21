'use strict';

// Parses Newick (and simple NEXUS-wrapped Newick) tree files into a nested
// node structure: { name, length, support, label, children: [] }
//
// - `name` is set for leaf (tip) nodes.
// - `label` is set for internal nodes that have a non-numeric label.
// - `support` is set for internal nodes whose label is purely numeric
//   (bootstrap/posterior support values written as an internal node "name").
// - `length` is the branch length leading to this node from its parent
//   (null if not specified in the file).

window.NewickParser = (function () {

  function parseNewick(str) {
    str = String(str);
    let pos = 0;

    function isWhitespace(ch) {
      return ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r';
    }

    function skipWhitespace() {
      while (pos < str.length && isWhitespace(str[pos])) pos++;
    }

    function skipComments() {
      skipWhitespace();
      while (str[pos] === '[') {
        let depth = 1;
        pos++;
        while (pos < str.length && depth > 0) {
          if (str[pos] === '[') depth++;
          else if (str[pos] === ']') depth--;
          pos++;
        }
        skipWhitespace();
      }
    }

    function parseQuotedName() {
      pos++; // opening quote
      let chars = '';
      while (pos < str.length) {
        if (str[pos] === "'") {
          if (str[pos + 1] === "'") { chars += "'"; pos += 2; continue; }
          pos++; // closing quote
          break;
        }
        chars += str[pos];
        pos++;
      }
      return chars;
    }

    function parseUnquotedName() {
      const start = pos;
      while (pos < str.length && ",():;[".indexOf(str[pos]) === -1 && !isWhitespace(str[pos])) {
        pos++;
      }
      if (pos === start) return null;
      return str.slice(start, pos);
    }

    function parseName() {
      skipWhitespace();
      if (str[pos] === "'") return parseQuotedName();
      return parseUnquotedName();
    }

    function parseLength() {
      skipWhitespace();
      if (str[pos] !== ':') return null;
      pos++;
      skipWhitespace();
      const start = pos;
      while (pos < str.length && /[0-9eE+\-.]/.test(str[pos])) pos++;
      const numStr = str.slice(start, pos);
      const value = parseFloat(numStr);
      return isNaN(value) ? null : value;
    }

    function parseSubtree() {
      skipComments();
      const node = { name: null, label: null, support: null, length: null, children: [] };

      if (str[pos] === '(') {
        pos++;
        node.children.push(parseSubtree());
        skipWhitespace();
        while (str[pos] === ',') {
          pos++;
          node.children.push(parseSubtree());
          skipWhitespace();
        }
        if (str[pos] !== ')') {
          throw new Error('Malformed Newick tree: expected ")" at position ' + pos);
        }
        pos++;
      }

      skipComments();
      const name = parseName();
      skipComments();
      const length = parseLength();
      skipComments();

      if (node.children.length > 0) {
        if (name !== null) {
          if (/^-?\d+(\.\d+)?([eE][+\-]?\d+)?$/.test(name)) {
            node.support = parseFloat(name);
          } else {
            node.label = name;
          }
        }
      } else {
        node.name = name;
      }

      node.length = length;

      return node;
    }

    skipComments();
    const root = parseSubtree();
    skipWhitespace();
    if (str[pos] === ';') pos++;

    return root;
  }

  // Extracts the first tree definition from raw file text. Supports plain
  // Newick files and basic NEXUS files (`tree NAME = (...);` statements).
  function extractFirstTreeString(text) {
    const trimmed = String(text).trim();

    if (/^#nexus/i.test(trimmed)) {
      const match = trimmed.match(/tree\s+\S+\s*=\s*(?:\[[^\]]*\]\s*)?(\(.*?;)/is);
      if (match) return match[1];
      throw new Error('Could not find a tree statement in this NEXUS file.');
    }

    const firstStatement = trimmed.split(';')[0];
    return firstStatement + ';';
  }

  function parseTreeFile(text) {
    const treeString = extractFirstTreeString(text);
    return parseNewick(treeString);
  }

  return { parseNewick, parseTreeFile };
})();
