const { app, BrowserWindow, ipcMain, dialog } = require('electron')
const menu = require('./js/menu.js')
const { showAbout } = require('./js/about.js')
const path = require('path')
const fs = require('fs')

process.env['ELECTRON_DISABLE_SECURITY_WARNINGS'] = true

function createWindow () {
  let win = new BrowserWindow({
    width: 1100,
    height: 750,
    minWidth: 800,
    minHeight: 600,
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      sandbox: false,
      contextIsolation: true,
    }
  })

  win.once('ready-to-show', () => {
    win.maximize()
    win.show()
  })

  menu.build_menu()

  win.loadFile('index.html')

  return win
}

app.on('ready', createWindow)

app.on('window-all-closed', () => {
  app.quit()
})

// Events

ipcMain.handle('parasorter:open_project_dialog', async () => {
  // A project is a single .sqlite/.sqlite3/.db database, read and written
  // directly via node:sqlite (see preload.js's sqliteApi and README.md's
  // "Project databases" section) - js/project-source.js opens it.
  const result = await dialog.showOpenDialog({
    properties: ['openFile'],
    filters: [
      { name: 'Project database', extensions: ['sqlite', 'sqlite3', 'db'] },
      { name: 'All files', extensions: ['*'] }
    ],
    title: 'Open Project'
  })

  if (result.canceled || result.filePaths.length === 0) {
    return null
  }

  return result.filePaths[0]
})

// Standalone mode's two file pickers (see js/scripts.js's loadStandaloneTree/
// loadStandaloneAlignment) - unlike Open Project, these read a single plain
// file directly off disk (no sqlite/node:sqlite involved) and hand its text
// content back in the same round trip, since there's no persistent "source"
// object for the renderer to hold onto the way ProjectSource is for a
// project database.
ipcMain.handle('parasorter:open_tree_dialog', async () => {
  const result = await dialog.showOpenDialog({
    properties: ['openFile'],
    filters: [
      // Every common Newick/NEXUS suffix this app's own parser (Newick +
      // basic NEXUS - js/newick-parser.js) can actually read, from this
      // project's own convention (treefile/support - see "Project
      // databases" in README.md) through the usual output suffixes of
      // RAxML/RAxML-NG, IQ-TREE, FastTree, and generic Newick tools - not
      // an exhaustive format list, just what a tree file is commonly named.
      // "All files" below still covers anything this misses.
      { name: 'Tree file', extensions: ['treefile', 'support', 'nwk', 'newick', 'tree', 'tre', 'con', 'contree', 'nhx', 'ph', 'dnd', 'nex', 'nexus'] },
      { name: 'All files', extensions: ['*'] }
    ],
    title: 'Load Tree'
  })

  if (result.canceled || result.filePaths.length === 0) {
    return null
  }

  const filePath = result.filePaths[0]
  return { path: filePath, content: fs.readFileSync(filePath, 'utf8') }
})

ipcMain.handle('parasorter:open_alignment_dialog', async () => {
  const result = await dialog.showOpenDialog({
    properties: ['openFile'],
    filters: [
      // Every common suffix a FASTA file actually goes by - this project's
      // own convention (final/trimmed/aln) plus the usual FASTA/multi-FASTA
      // suffixes. Deliberately NOT Phylip/Stockholm/NEXUS-alignment suffixes
      // despite also being common alignment formats: js/alignment.js's
      // parseFasta only understands '>'-header FASTA, so listing those would
      // offer a file this app would silently mis-parse. "All files" below
      // still covers anything this misses.
      { name: 'Alignment file', extensions: ['final', 'trimmed', 'aln', 'fasta', 'fa', 'fna', 'faa', 'fas', 'afa', 'mfa'] },
      { name: 'All files', extensions: ['*'] }
    ],
    title: 'Load Alignment'
  })

  if (result.canceled || result.filePaths.length === 0) {
    return null
  }

  const filePath = result.filePaths[0]
  return { path: filePath, content: fs.readFileSync(filePath, 'utf8') }
})

