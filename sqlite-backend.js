// The .sqlite/.sqlite3/.db project-database backend, split out of
// preload.js so it's plain, testable CommonJS with no Electron/
// contextBridge machinery of its own - preload.js just wraps
// createSqliteApi()'s return value with contextBridge.exposeInMainWorld.
// See README.md's "Project databases" section for the schema this reads/
// writes: the `files` table whatever builds a project directly writes
// (its `content` column is gzip-compressed - see filesRead/filesWrite
// below for why and exactly how), and the `tagging`/`concat_groups`/
// `concat_sequences` tables this module owns itself.
//
// Every function here takes/returns only plain data (numbers, strings,
// booleans, arrays/objects of those) - never a live DatabaseSync instance
// or an object with its own methods - so the object createSqliteApi()
// returns is safe to hand straight to contextBridge.exposeInMainWorld:
// every open database lives in the registry below instead, addressed from
// the renderer only by an opaque numeric id, the same "plain function,
// plain data" shape preload.js's other exposed calls already use.
'use strict';

function createSqliteApi(deps) {
    const sqliteModule = (deps && deps.sqliteModule) || safeRequireSqlite();
    const fs = (deps && deps.fs) || require('fs');
    const zlib = (deps && deps.zlib) || require('zlib');

    const openDatabases = new Map(); // id -> DatabaseSync
    let nextDatabaseId = 1;

    const TAGGING_TABLE_SQL = `CREATE TABLE IF NOT EXISTS tagging (
  gene_id TEXT NOT NULL,
  kind    TEXT NOT NULL CHECK (kind IN ('unparsed', 'parsed')),
  tip     TEXT NOT NULL,
  class   TEXT NOT NULL DEFAULT '',
  mode    TEXT NOT NULL CHECK (mode IN ('o', 'p', 'd')),
  PRIMARY KEY (gene_id, kind, tip)
)`;

    // Which same-taxon tips a gene's Concat Select mode has grouped
    // together, marked to be collapsed into one composite sequence
    // (js/scripts.js's onConcatTipClick) - the merged sequence itself
    // lives in `concat_sequences` below. One live record per
    // gene (unlike `tagging`, there's no unparsed/parsed distinction
    // here) - group_id only needs to be unique within a gene, not across
    // the whole project. `mode` is which slot the group's eventual merged
    // sequence is destined for in the main PhyloFisher database ('o'/'p',
    // js/scripts.js's onGroupModeClick) - every row sharing a group_id
    // always carries the same mode, so it's stored per-row (not in a
    // separate one-row-per-group table) purely to keep this schema as
    // simple as `tagging`'s.
    const CONCAT_GROUPS_TABLE_SQL = `CREATE TABLE IF NOT EXISTS concat_groups (
  gene_id  TEXT NOT NULL,
  tip      TEXT NOT NULL,
  group_id INTEGER NOT NULL,
  mode     TEXT NOT NULL DEFAULT 'o' CHECK (mode IN ('o', 'p')),
  PRIMARY KEY (gene_id, tip)
)`;

    // Each concat group's merged sequence (js/alignment.js's
    // mergeGroupSequence against the gene's untrimmed .aln alignment,
    // ungapped), rewritten by js/scripts.js's saveConcatSequences
    // whenever a gene's groups change - this is what downstream tools
    // (PhyloFisher's parasorter_compat.py to_tsv) put into the database.
    // `tips` is the newline-joined member list, in priority order, the
    // sequence was merged from, so a reader can tell a row is stale if it
    // no longer matches the group's rows in `concat_groups`.
    const CONCAT_SEQUENCES_TABLE_SQL = `CREATE TABLE IF NOT EXISTS concat_sequences (
  gene_id  TEXT NOT NULL,
  group_id INTEGER NOT NULL,
  tips     TEXT NOT NULL,
  sequence TEXT NOT NULL,
  PRIMARY KEY (gene_id, group_id)
)`;

    // Residues the user picked by hand for a concat group's conflict
    // columns - columns where members disagreed and mergeGroupSequence's
    // automatic rule picked a winner (js/scripts.js's showGroupPreview
    // lets the user override that, including with 'X'). `col` is the
    // 0-based column in the gene's untrimmed .aln alignment, the same
    // numbering mergeGroupSequence's conflicts use. Rewritten wholesale
    // per gene alongside concat_groups, so a deleted group's choices go
    // with it.
    const CONCAT_RESIDUE_CHOICES_TABLE_SQL = `CREATE TABLE IF NOT EXISTS concat_residue_choices (
  gene_id  TEXT NOT NULL,
  group_id INTEGER NOT NULL,
  col      INTEGER NOT NULL,
  residue  TEXT NOT NULL,
  PRIMARY KEY (gene_id, group_id, col)
)`;

    // Genes the user has explicitly marked "complete" (js/scripts.js's
    // Mark complete button) - one row per completed gene, absent
    // otherwise. Combined with `tagging`, a gene is in one of three states:
    // unparsed (no 'parsed' rows), parsed-incomplete ('parsed' rows, no
    // row here), or parsed-complete (a row here). Next tree skips
    // completed genes.
    const COMPLETED_GENES_TABLE_SQL = `CREATE TABLE IF NOT EXISTS completed_genes (
  gene_id TEXT NOT NULL PRIMARY KEY
)`;

    function requireDb(id) {
        const db = openDatabases.get(id);
        if (!db) throw new Error('No open project database for id ' + id + ' (already closed?)');
        return db;
    }

    // concat_groups grew its `mode` column after some databases may
    // already have the table without it (CREATE TABLE IF NOT EXISTS
    // above is a no-op on those) - add it on open() if it's missing, so
    // an existing project's table gets upgraded in place instead of
    // erroring the next time this app touches it.
    function ensureConcatGroupsModeColumn(db) {
        const hasModeColumn = db.prepare("SELECT 1 FROM pragma_table_info('concat_groups') WHERE name = 'mode'").get();
        if (!hasModeColumn) {
            db.exec("ALTER TABLE concat_groups ADD COLUMN mode TEXT NOT NULL DEFAULT 'o' CHECK (mode IN ('o', 'p'))");
        }
    }

    return {
        // Opens dbPath read-write and returns an opaque id for every other
        // call here. Throws (not returns null) on a missing file or a file
        // that isn't a ParaSorter project database - callers (js/project-
        // source.js's makeSqliteSource) already expect to catch and
        // alert() on that.
        open(dbPath) {
            if (!sqliteModule) {
                throw new Error('This build of Electron has no node:sqlite - cannot open a .sqlite project.');
            }
            if (!fs.existsSync(dbPath)) {
                throw new Error('File not found: ' + dbPath);
            }
            const db = new sqliteModule.DatabaseSync(dbPath, { open: true, readOnly: false });
            const hasFilesTable = !!db.prepare(
                "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'files'"
            ).get();
            if (!hasFilesTable) {
                db.close();
                throw new Error('Not a ParaSorter project database (no "files" table) in ' + dbPath);
            }
            db.exec(TAGGING_TABLE_SQL); // self-provisioned - see README.md
            db.exec(CONCAT_GROUPS_TABLE_SQL); // self-provisioned, same as TAGGING_TABLE_SQL above
            ensureConcatGroupsModeColumn(db); // upgrades a table from before `mode` existed
            db.exec(CONCAT_SEQUENCES_TABLE_SQL); // self-provisioned, same as TAGGING_TABLE_SQL above
            db.exec(CONCAT_RESIDUE_CHOICES_TABLE_SQL); // self-provisioned, same as TAGGING_TABLE_SQL above
            db.exec(COMPLETED_GENES_TABLE_SQL); // self-provisioned, same as TAGGING_TABLE_SQL above

            const id = nextDatabaseId++;
            openDatabases.set(id, db);
            return id;
        },

        close(id) {
            const db = openDatabases.get(id);
            if (!db) return;
            db.close();
            openDatabases.delete(id);
        },

        // True for an exact file match (relPath is a file), OR for any
        // path nested under it (relPath is a "directory" - there's no
        // literal row for one, since a plain files-by-relative-path table
        // has no reason to synthesize them). Both meanings are genuinely
        // needed by callers:
        // js/scripts.js's openProject() checks a directory ("trees") to
        // validate the project, and a file ("metadata.tsv") to decide
        // whether to load it.
        filesExists(id, relPath) {
            const childPrefix = relPath + '/';
            const upper = childPrefix + String.fromCharCode(0xffff);
            return !!requireDb(id).prepare(
                'SELECT 1 FROM files WHERE path = ? OR (path >= ? AND path < ?) LIMIT 1'
            ).get(relPath, childPrefix, upper);
        },

        // Returns the file's content decoded as a plain string (never a
        // Buffer/Uint8Array), since every reader downstream (NewickParser,
        // Alignment.parseFasta, Project.parse*Tsv, ...) expects that. null
        // if there's no row at that path (also used for files a gene might
        // not have, e.g. a missing .aln).
        //
        // `content` is stored gzip-compressed (RFC 1952 - the same
        // container format Python's stdlib gzip module and Node's own
        // zlib.gzipSync produce, so whatever builds a project directly
        // doesn't need this module to do it), not plain text: a real
        // project's .aln files (the pre-trim/raw alignments, only used
        // when a gene's alignment source is switched to "Untrimmed") can
        // individually run into the hundreds of MB of highly repetitive
        // sequence text, which is exactly what gzip is good at - the
        // difference between an unusably large single-file database and
        // one that stays close to the underlying text's own compressed size.
        filesRead(id, relPath) {
            const row = requireDb(id).prepare('SELECT content FROM files WHERE path = ?').get(relPath);
            if (!row) return null;
            return zlib.gunzipSync(row.content).toString('utf8');
        },

        // The inverse of filesRead's decompression - not used by the app
        // itself (ParaSorter never writes to `files`, only `tagging` - see
        // js/scripts.js's TaggingStore), only by whatever builds a project
        // directly into this format. Exposed here anyway as the one place
        // that format is actually implemented, rather than leaving "gzip
        // it yourself, somehow compatibly" as a README-only instruction.
        filesWrite(id, relPath, text) {
            const compressed = zlib.gzipSync(Buffer.from(text, 'utf8'));
            requireDb(id).prepare('INSERT INTO files (path, content) VALUES (?, ?)').run(relPath, compressed);
        },

        // Every path in `files` that starts with `prefix` (e.g. "trees/") -
        // a plain >=/< range scan on the primary key rather than LIKE, so a
        // literal "%"/"_" in a real path (unlikely, but gene ids are
        // whatever the upstream pipeline named them) can't be misread as a
        // wildcard. js/project-source.js turns this flat list into one path
        // segment each.
        filesListWithPrefix(id, prefix) {
            const upper = prefix + String.fromCharCode(0xffff);
            const rows = requireDb(id).prepare(
                'SELECT path FROM files WHERE path >= ? AND path < ? ORDER BY path'
            ).all(prefix, upper);
            return rows.map((r) => r.path);
        },

        taggingHas(id, geneId, kind) {
            return !!requireDb(id).prepare(
                'SELECT 1 FROM tagging WHERE gene_id = ? AND kind = ? LIMIT 1'
            ).get(geneId, kind);
        },

        // [{tip, class, mode}, ...] for this gene/kind - [] if nothing saved yet.
        taggingGet(id, geneId, kind) {
            const rows = requireDb(id).prepare(
                'SELECT tip, class, mode FROM tagging WHERE gene_id = ? AND kind = ?'
            ).all(geneId, kind);
            return rows.map((r) => ({ tip: r.tip, class: r.class, mode: r.mode }));
        },

        // Wholesale replaces this gene/kind's rows with `rows` ([{tip,
        // class, mode}, ...]) inside one transaction, so a save is
        // all-or-nothing - no other gene/kind is touched. Mirrors the file
        // backend's "this record now says exactly this" semantics (see
        // js/scripts.js's makeFileTaggingStore/makeSqliteTaggingStore).
        taggingSet(id, geneId, kind, rows) {
            const db = requireDb(id);
            db.exec('BEGIN');
            try {
                db.prepare('DELETE FROM tagging WHERE gene_id = ? AND kind = ?').run(geneId, kind);
                const insert = db.prepare(
                    'INSERT INTO tagging (gene_id, kind, tip, class, mode) VALUES (?, ?, ?, ?, ?)'
                );
                rows.forEach((r) => insert.run(geneId, kind, r.tip, r.class || '', r.mode));
                db.exec('COMMIT');
            } catch (err) {
                try { db.exec('ROLLBACK'); } catch (_e2) { /* nothing to roll back */ }
                throw err;
            }
        },

        // Every completed gene id, as an array - js/scripts.js loads this
        // once per project into a Set rather than querying per gene.
        completedGenesList(id) {
            return requireDb(id).prepare('SELECT gene_id FROM completed_genes').all().map((r) => r.gene_id);
        },

        // Marks (complete = true) or unmarks a gene as complete.
        completedGenesSet(id, geneId, complete) {
            const db = requireDb(id);
            if (complete) {
                db.prepare('INSERT OR IGNORE INTO completed_genes (gene_id) VALUES (?)').run(geneId);
            } else {
                db.prepare('DELETE FROM completed_genes WHERE gene_id = ?').run(geneId);
            }
        },

        // [{tip, group_id, mode}, ...] for this gene - [] if nothing's grouped yet.
        concatGroupsGet(id, geneId) {
            const rows = requireDb(id).prepare(
                'SELECT tip, group_id, mode FROM concat_groups WHERE gene_id = ?'
            ).all(geneId);
            return rows.map((r) => ({ tip: r.tip, group_id: r.group_id, mode: r.mode }));
        },

        // Wholesale replaces this gene's groups with `rows` ([{tip,
        // group_id, mode}, ...]) inside one transaction - same "this now
        // says exactly this" semantics as taggingSet.
        concatGroupsSet(id, geneId, rows) {
            const db = requireDb(id);
            db.exec('BEGIN');
            try {
                db.prepare('DELETE FROM concat_groups WHERE gene_id = ?').run(geneId);
                const insert = db.prepare(
                    'INSERT INTO concat_groups (gene_id, tip, group_id, mode) VALUES (?, ?, ?, ?)'
                );
                rows.forEach((r) => insert.run(geneId, r.tip, r.group_id, r.mode));
                db.exec('COMMIT');
            } catch (err) {
                try { db.exec('ROLLBACK'); } catch (_e2) { /* nothing to roll back */ }
                throw err;
            }
        },

        // [{group_id, col, residue}, ...] for this gene - [] if none chosen.
        concatChoicesGet(id, geneId) {
            const rows = requireDb(id).prepare(
                'SELECT group_id, col, residue FROM concat_residue_choices WHERE gene_id = ?'
            ).all(geneId);
            return rows.map((r) => ({ group_id: r.group_id, col: r.col, residue: r.residue }));
        },

        // Wholesale replaces this gene's residue choices with `rows`
        // ([{group_id, col, residue}, ...]) - same semantics as concatGroupsSet.
        concatChoicesSet(id, geneId, rows) {
            const db = requireDb(id);
            db.exec('BEGIN');
            try {
                db.prepare('DELETE FROM concat_residue_choices WHERE gene_id = ?').run(geneId);
                const insert = db.prepare(
                    'INSERT INTO concat_residue_choices (gene_id, group_id, col, residue) VALUES (?, ?, ?, ?)'
                );
                rows.forEach((r) => insert.run(geneId, r.group_id, r.col, r.residue));
                db.exec('COMMIT');
            } catch (err) {
                try { db.exec('ROLLBACK'); } catch (_e2) { /* nothing to roll back */ }
                throw err;
            }
        },

        // Wholesale replaces this gene's merged sequences with `rows`
        // ([{group_id, tips: [tip, ...], sequence}, ...]) inside one
        // transaction - same semantics as concatGroupsSet.
        concatSequencesSet(id, geneId, rows) {
            const db = requireDb(id);
            db.exec('BEGIN');
            try {
                db.prepare('DELETE FROM concat_sequences WHERE gene_id = ?').run(geneId);
                const insert = db.prepare(
                    'INSERT INTO concat_sequences (gene_id, group_id, tips, sequence) VALUES (?, ?, ?, ?)'
                );
                rows.forEach((r) => insert.run(geneId, r.group_id, r.tips.join('\n'), r.sequence));
                db.exec('COMMIT');
            } catch (err) {
                try { db.exec('ROLLBACK'); } catch (_e2) { /* nothing to roll back */ }
                throw err;
            }
        },
    };
}

function safeRequireSqlite() {
    try {
        return require('node:sqlite');
    } catch (err) {
        // Left null - open() above throws a clear error instead of a
        // cryptic "Cannot read properties of null" if this ever runs on a
        // Node/Electron build old enough not to have node:sqlite.
        return null;
    }
}

module.exports = { createSqliteApi };
