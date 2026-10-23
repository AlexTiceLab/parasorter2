const { BrowserWindow } = require('electron')
const path = require('path')

let shortcutsWindow = null

// Help > Keyboard Shortcuts - a static reference page (shortcuts.html)
// listing js/menu.js's accelerators alongside the mouse actions that have
// no menu item at all. Same single-instance pattern as js/about.js.
function showShortcuts(parent) {
    if (shortcutsWindow) { shortcutsWindow.focus(); return }

    parent = parent || BrowserWindow.getFocusedWindow()

    shortcutsWindow = new BrowserWindow({
        width: 520,
        height: 900,
        minimizable: false,
        maximizable: false,
        title: 'Keyboard Shortcuts',
        parent: parent,
        show: false
    })

    // The page has no preload/IPC, so the platform (for Cmd vs Ctrl key
    // names) rides along in the URL.
    shortcutsWindow.loadFile(path.join(__dirname, '../shortcuts.html'), {
        query: { platform: process.platform }
    })
    shortcutsWindow.setMenuBarVisibility(false)
    shortcutsWindow.once('ready-to-show', () => shortcutsWindow.show())
    shortcutsWindow.on('closed', () => { shortcutsWindow = null })
}

module.exports = { showShortcuts }
