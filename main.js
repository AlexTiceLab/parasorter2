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
    icon: path.join(__dirname, 'img', 'icon.png'),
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

app.on('ready', () => {
  // Packaged builds take their icon from build/icon.png; this covers the
  // dock while running unpackaged (npm start) on macOS.
  if (process.platform === 'darwin' && app.dock) app.dock.setIcon(path.join(__dirname, 'img', 'icon.png'))
  createWindow()
})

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

// Standalone mode's "Save tree" / "Save alignment" (js/scripts.js's
// saveStandaloneTree/saveStandaloneAlignment) - the renderer has already
// built the file's text, so this just asks where to put it and writes it.
// Resolves to the saved path, or null if the dialog was canceled.
ipcMain.handle('parasorter:save_text_file', async (event, { title, defaultPath, filterName, extensions, content }) => {
  const result = await dialog.showSaveDialog(BrowserWindow.fromWebContents(event.sender), {
    title: title,
    defaultPath: defaultPath,
    filters: [
      { name: filterName, extensions: extensions },
      { name: 'All files', extensions: ['*'] }
    ]
  })
  if (result.canceled || !result.filePath) return null
  fs.writeFileSync(result.filePath, content, 'utf8')
  return result.filePath
})

// Renders a standalone HTML page (just `body`, no app chrome) in a hidden
// window and prints it to a single PDF page of exactly width x height CSS
// pixels (at CSS's 96px/inch) - shared by Export as PDF and Print Screen
// below.
async function writeSinglePagePdf(body, width, height, filePath) {
  const html = '<!doctype html><html><head><meta charset="utf-8"><style>' +
    '@page { margin: 0; } html, body { margin: 0; padding: 0; } svg, img { display: block; }' +
    '</style></head><body>' + body + '</body></html>'

  const pdfWin = new BrowserWindow({
    show: false,
    width: Math.ceil(width),
    height: Math.ceil(height),
    webPreferences: { sandbox: true, contextIsolation: true, javascript: false }
  })

  // Loaded from a temp file, not a data: URL - a real tree's SVG (or a
  // full-resolution screenshot) easily blows past Chromium's ~2MB URL limit.
  const tmpPath = path.join(app.getPath('temp'), 'parasorter-pdf-' + process.pid + '-' + Date.now() + '.html')
  fs.writeFileSync(tmpPath, html)

  try {
    await pdfWin.loadFile(tmpPath)
    const pdf = await pdfWin.webContents.printToPDF({
      printBackground: true,
      // +1px of slack per side so rounding never spills the last row onto
      // a second, nearly blank page.
      pageSize: { width: (width + 1) / 96, height: (height + 1) / 96 },
      margins: { marginType: 'none' }
    })
    fs.writeFileSync(filePath, pdf)
  } finally {
    pdfWin.destroy()
    fs.rmSync(tmpPath, { force: true })
  }
}

async function askPdfPath(parent, title, defaultName) {
  const result = await dialog.showSaveDialog(parent, {
    title: title,
    defaultPath: (defaultName || 'tree') + '.pdf',
    filters: [{ name: 'PDF', extensions: ['pdf'] }]
  })
  return (result.canceled || !result.filePath) ? null : result.filePath
}

// "Export as PDF" (js/scripts.js's exportTreePdf) - the renderer hands over
// the tree's own serialized <svg> and its native pixel size, and this
// prints just that SVG to a page sized to fit it exactly, rather than
// printing the app window itself, which would capture the toolbar and only
// whatever part of a large tree happens to be scrolled into view. The
// result stays vector (text/lines, not a screenshot), so it zooms cleanly
// in a PDF viewer.
ipcMain.handle('parasorter:export_pdf', async (event, { svg, width, height, defaultName }) => {
  const filePath = await askPdfPath(BrowserWindow.fromWebContents(event.sender), 'Export as PDF', defaultName)
  if (!filePath) return null
  await writeSinglePagePdf(svg, width, height, filePath)
  return filePath
})

// "Print Screen" (js/scripts.js's printScreenPdf) - the opposite of Export
// as PDF: only what's on screen right now, at the current zoom and scroll.
// `rect` (CSS pixels, viewport-relative) is the part of the window the
// renderer wants - the panes below the toolbar, with or without the
// alignment. Captured before the save dialog opens so the dialog can't end
// up in the shot. This one is a raster image (at the display's full
// resolution), since it's a picture of the window, not a redraw of the tree.
ipcMain.handle('parasorter:print_screen', async (event, { rect, defaultName }) => {
  const image = await event.sender.capturePage(rect)
  const filePath = await askPdfPath(BrowserWindow.fromWebContents(event.sender), 'Print Screen to PDF', defaultName)
  if (!filePath) return null
  const img = '<img src="' + image.toDataURL() + '" style="width:' + rect.width + 'px;height:' + rect.height + 'px">'
  await writeSinglePagePdf(img, rect.width, rect.height, filePath)
  return filePath
})
