const {
    contextBridge,
    ipcRenderer
} = require("electron")

contextBridge.exposeInMainWorld("api", {
    openProjectDialog: () => ipcRenderer.invoke('parasorter:open_project_dialog'),
    // Standalone mode - see js/scripts.js's loadStandaloneTree/loadStandaloneAlignment.
    // Each resolves to {path, content} (content already read as UTF-8 text
    // by the main process) or null if the dialog was canceled.
    openTreeDialog: () => ipcRenderer.invoke('parasorter:open_tree_dialog'),
    openAlignmentDialog: () => ipcRenderer.invoke('parasorter:open_alignment_dialog'),
    // Standalone mode's Save tree / Save alignment - see main.js's
    // parasorter:save_text_file. Resolves to the saved path, or null if
    // the dialog was canceled.
    saveTextFile: (opts) => ipcRenderer.invoke('parasorter:save_text_file', opts),
    // Export as PDF - see main.js's parasorter:export_pdf. Resolves to the
    // saved file's path, or null if the save dialog was canceled.
    exportPdf: (opts) => ipcRenderer.invoke('parasorter:export_pdf', opts),
    // Print Screen - see main.js's parasorter:print_screen. Same resolution
    // as exportPdf.
    printScreen: (opts) => ipcRenderer.invoke('parasorter:print_screen', opts),
});

contextBridge.exposeInMainWorld("modules", {
    path: require('path'),
});

// Backend for a .sqlite/.sqlite3/.db project (js/project-source.js's
// makeSqliteSource, and js/scripts.js's sqlite TaggingStore) - the
// single-file format a project is opened from. The implementation lives
// in sqlite-backend.js, as plain, Electron-free CommonJS (so it can be
// exercised directly in a script/test, not just through this
// contextBridge) - every function it returns takes/returns
// only plain data (numbers, strings, booleans, arrays/objects of those),
// never a live DatabaseSync instance or an object with its own methods,
// which is the shape contextBridge reliably proxies. See README.md's
// "Project databases" section for the schema it reads/writes.
//
// node:sqlite (what sqlite-backend.js is built on) is synchronous -
// Electron 43 bundles Node 24, which has it built in, so this needs no
// extra dependency and no native module compile/electron-rebuild step.
contextBridge.exposeInMainWorld("sqliteApi", require('./sqlite-backend.js').createSqliteApi());

contextBridge.exposeInMainWorld('menuApi', {
    onOpenProject: (cb) => ipcRenderer.on('menu:open-project', () => cb()),
    onExportPdf: (cb) => ipcRenderer.on('menu:export-pdf', () => cb()),
    onPrintScreen: (cb) => ipcRenderer.on('menu:print-screen', () => cb()),
    onFind: (cb) => ipcRenderer.on('menu:find', () => cb()),
    onRootMidpoint: (cb) => ipcRenderer.on('menu:root-midpoint', () => cb()),
    onToggleRerootMode: (cb) => ipcRenderer.on('menu:toggle-reroot-mode', () => cb()),
    onToggleConcatSelectMode: (cb) => ipcRenderer.on('menu:toggle-concat-select-mode', () => cb()),
    onOrderNodesAsc: (cb) => ipcRenderer.on('menu:order-nodes-asc', () => cb()),
    onOrderNodesDesc: (cb) => ipcRenderer.on('menu:order-nodes-desc', () => cb()),
    onOrderNodesNone: (cb) => ipcRenderer.on('menu:order-nodes-none', () => cb()),
    onExpandAll: (cb) => ipcRenderer.on('menu:expand-all', () => cb()),
});
