const { shell, BrowserWindow, Menu } = require("electron")
const { showAbout } = require('./about')
const { showShortcuts } = require('./shortcuts')

function sendToFocusedWindow(channel, payload) {
  const win = BrowserWindow.getFocusedWindow();
  if (win && !win.isDestroyed()) {
    win.webContents.send(channel, payload);
  }
}

const help_menu = {
  label: 'Help',
  role: 'help',
  submenu: [
    {
      label: 'Online Documentation',
      click: function () { shell.openExternal('https://thebrownlab.github.io/phylofisher-pages/') }
    },
    {
      id: 'keyboard-shortcuts',
      label: 'Keyboard Shortcuts',
      accelerator: 'CmdOrCtrl+/',
      click: (menuItem, browserWindow) => showShortcuts(browserWindow)
    }
  ]
}

const about_item = {
  label: 'About ParaSorter',
  click: (menuItem, browserWindow) => showAbout(browserWindow)
}

if (process.platform !== 'darwin') {
  help_menu.submenu.unshift(about_item)
}

const template = [
  {
    label: 'File',
    submenu: [
      {
        id: "open-project",
        label: "Open Project…",
        accelerator: "CmdOrCtrl+O",
        click: () => sendToFocusedWindow('menu:open-project')
      },
      {
        id: "export-pdf",
        label: "Export as PDF…",
        accelerator: "CmdOrCtrl+E",
        click: () => sendToFocusedWindow('menu:export-pdf')
      },
      {
        id: "print-screen",
        label: "Print Screen to PDF…",
        accelerator: "CmdOrCtrl+Shift+E",
        click: () => sendToFocusedWindow('menu:print-screen')
      }
    ]
  },
  {
    label: 'Edit',
    submenu: [
      {
        id: "find",
        label: 'Find',
        accelerator: 'CmdOrCtrl+F',
        click: () => sendToFocusedWindow('menu:find')
      },
      {
        type: 'separator'
      },
      {
        label: "Cut",
        accelerator: "CmdOrCtrl+X",
        role: "cut"
      },
      {
        label: 'Copy',
        accelerator: 'CmdOrCtrl+C',
        role: "copy"
      },
      {
        label: "Paste",
        accelerator: "CmdOrCtrl+V",
        role: "paste"
      },
      {
        label: "Select All",
        role: 'selectAll',
        accelerator: "CmdOrCtrl+A"
      },
    ]
  },
  {
    label: 'Tree',
    submenu: [
      {
        id: "root-midpoint",
        label: "Root at Midpoint",
        accelerator: "CmdOrCtrl+Shift+M",
        click: () => sendToFocusedWindow('menu:root-midpoint')
      },
      {
        id: "reroot-mode",
        label: "Reroot on Branch (click a branch)",
        type: "checkbox",
        accelerator: "CmdOrCtrl+R",
        click: () => sendToFocusedWindow('menu:toggle-reroot-mode')
      },
      {
        id: "concat-select-mode",
        label: "Select Leaves for Concatenation (click same-taxon tips)",
        type: "checkbox",
        accelerator: "CmdOrCtrl+G",
        click: () => sendToFocusedWindow('menu:toggle-concat-select-mode')
      },
      {
        type: 'separator'
      },
      {
        label: "Order Nodes",
        submenu: [
          {
            id: "order-nodes-asc",
            label: "Increasing Node Order",
            click: () => sendToFocusedWindow('menu:order-nodes-asc')
          },
          {
            id: "order-nodes-desc",
            label: "Decreasing Node Order",
            click: () => sendToFocusedWindow('menu:order-nodes-desc')
          },
          {
            type: 'separator'
          },
          {
            id: "order-nodes-none",
            label: "Original Order",
            click: () => sendToFocusedWindow('menu:order-nodes-none')
          }
        ]
      },
      {
        type: 'separator'
      },
      {
        id: "expand-all",
        label: "Expand All Collapsed Clades",
        accelerator: "CmdOrCtrl+Shift+X",
        click: () => sendToFocusedWindow('menu:expand-all')
      }
    ]
  },
  {
    label: 'View',
    submenu: [
      {
        label: 'Reload',
        accelerator: 'CmdOrCtrl+Alt+R',
        click: function(item, focusedWindow) {
          if (focusedWindow)
            focusedWindow.reload();
        }
      },
      {
        label: 'Toggle Full Screen',
        accelerator: (function() {
          if (process.platform === 'darwin')
            return 'Ctrl+Command+F';
          else
            return 'F11';
        })(),
        click: function(item, focusedWindow) {
          if (focusedWindow)
            focusedWindow.setFullScreen(!focusedWindow.isFullScreen());
        }
      },
      {
        label: 'Toggle Developer Tools',
        accelerator: (function() {
          if (process.platform === 'darwin')
            return 'Alt+Command+I';
          else
            return 'Ctrl+Shift+I';
        })(),
        click: function(item, focusedWindow) {
          if (focusedWindow)
            focusedWindow.toggleDevTools();
        }
      },
    ]
  },
  {
    label: 'Window',
    role: 'window',
    submenu: [
      {
        label: 'Minimize',
        accelerator: 'CmdOrCtrl+M',
        role: 'minimize'
      }
    ]
  },
  help_menu
];


if (process.platform === 'darwin') {
  template.unshift({
    label: "ParaSorter",
    submenu: [
      about_item,
      {
        type: 'separator'
      },
      {
        label: 'Services',
        role: 'services',
        submenu: []
      },
      {
        type: 'separator'
      },
      {
        label: 'Hide ParaSorter',
        accelerator: 'Command+H',
        role: 'hide'
      },
      {
        label: 'Hide Others',
        accelerator: 'Command+Shift+H',
        role: 'hideothers'
      },
      {
        label: 'Show All',
        role: 'unhide'
      },
      {
        type: 'separator'
      },
      {

        label: 'Quit',
        id: 'quit',
        accelerator: 'Command+Q',
        role: 'quit'
      },
    ]
  });
}

function build_menu() {
  const menu = Menu.buildFromTemplate(template);

  menu.disableItemById = function(id){
    var item = menu.getMenuItemById(id);
    item.enabled = false;
  }

  menu.enableItemById = function(id){
    var item = menu.getMenuItemById(id);
    item.enabled = true;
  }

  Menu.setApplicationMenu(menu);
}

module.exports = { build_menu: build_menu };
