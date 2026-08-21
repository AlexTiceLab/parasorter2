'use strict';

// A "project source" is where a project's files actually live: a
// .sqlite/.sqlite3/.db database, read directly via window.sqliteApi
// (js/preload.js, node:sqlite) - see README.md's "Project databases"
// section for its `files` table schema. Exposes a small async interface
// (paths always relative to the project root, with forward slashes) so
// the rest of the app - js/project.js's parsing, js/scripts.js's gene
// loading - doesn't need to think about the database's mechanics at all.

window.ProjectSource = (function () {

  function isSqlitePath(p) {
    return /\.(sqlite3?|db)$/i.test(p);
  }

  // dbId is exposed on the returned object (not just closed over) so
  // js/scripts.js's openProject() can hand the same id to its
  // sqlite-backed TaggingStore without this module needing to know
  // anything about tagging itself.
  async function makeSqliteSource(dbPath) {
    if (!window.sqliteApi) {
      throw new Error('sqlite support is unavailable in this build.');
    }
    const dbId = window.sqliteApi.open(dbPath); // throws with a clear message on a bad path/file

    return {
      rootPath: dbPath,
      dbId: dbId,

      async exists(relPath) {
        return window.sqliteApi.filesExists(dbId, relPath);
      },
      async readFile(relPath) {
        const content = window.sqliteApi.filesRead(dbId, relPath);
        if (content == null) throw new Error('Not found in database: ' + relPath);
        return content;
      },
      async readdir(relPath) {
        const prefix = relPath ? relPath.replace(/\/$/, '') + '/' : '';
        const paths = window.sqliteApi.filesListWithPrefix(dbId, prefix);
        const names = new Set();
        paths.forEach(function (p) {
          const rest = p.slice(prefix.length);
          const slash = rest.indexOf('/');
          names.add(slash === -1 ? rest : rest.slice(0, slash));
        });
        return Array.from(names);
      }
    };
  }

  async function makeSource(path) {
    if (isSqlitePath(path)) return makeSqliteSource(path);
    throw new Error('Not a recognized project file (expected .sqlite/.sqlite3/.db): ' + path);
  }

  return { makeSource, isSqlitePath };
})();
