const { contextBridge, ipcRenderer, webUtils, webFrame } = require('electron')

contextBridge.exposeInMainWorld('api', {
  getConfig: () => ipcRenderer.invoke('get-config'),
  setLang: (lang) => ipcRenderer.invoke('set-lang', lang),
  setFolderColor: (dir, color) => ipcRenderer.invoke('set-folder-color', dir, color),
  setInbox: (name) => ipcRenderer.invoke('set-inbox', name),
  chooseRoot: () => ipcRenderer.invoke('choose-root'),
  // ⚠ chooseRoot とは別物。こちらはパスを返すだけでワークスペース（_inboxの置き場）を変えない
  chooseFolder: (defaultPath) => ipcRenderer.invoke('choose-folder', defaultPath),
  readDir: (p) => ipcRenderer.invoke('read-dir', p),
  searchStart: (request) => ipcRenderer.invoke('search-start', request),
  searchCancel: (id) => ipcRenderer.invoke('search-cancel', id),
  onSearchEvent: (callback) => {
    const listener = (_event, payload) => callback(payload)
    ipcRenderer.on('search-event', listener)
    return () => ipcRenderer.removeListener('search-event', listener)
  },
  readFile: (p) => ipcRenderer.invoke('read-file', p),
  writeFile: (p, content) => ipcRenderer.invoke('write-file', p, content),
  resolveTarget: (input) => ipcRenderer.invoke('resolve-target', input),
  listWorktrees: () => ipcRenderer.invoke('list-worktrees'),
  pollFs: (req) => ipcRenderer.invoke('poll-fs', req),
  getWatch: () => ipcRenderer.invoke('get-watch'),
  probeWatch: (dir, browseRoot) => ipcRenderer.invoke('probe-watch', dir, browseRoot),
  setWatch: (dir, on) => ipcRenderer.invoke('set-watch', dir, on),
  markRead: (p) => ipcRenderer.invoke('mark-read', p),
  dropFiles: (paths) => ipcRenderer.invoke('drop-files', paths),
  pasteClipboard: () => ipcRenderer.invoke('paste-clipboard'),
  clipList: () => ipcRenderer.invoke('clip-list'),
  clipRecord: (on) => ipcRenderer.invoke('clip-record', on),
  clipCopy: (id) => ipcRenderer.invoke('clip-copy', id),
  clipRemove: (id) => ipcRenderer.invoke('clip-remove', id),
  clipClear: () => ipcRenderer.invoke('clip-clear'),
  onClipChanged: (callback) => { ipcRenderer.on('clip-changed', () => callback()) },
  getDropLog: () => ipcRenderer.invoke('get-drop-log'),
  dragStart: (p) => ipcRenderer.send('drag-start', p),
  tearOffTab: (tab) => ipcRenderer.send('tear-off-tab', tab),
  editorUndo: () => ipcRenderer.send('editor-undo'),
  editorRedo: () => ipcRenderer.send('editor-redo'),
  openPath: (p) => ipcRenderer.invoke('open-path', p),
  showInFolder: (p) => ipcRenderer.invoke('show-in-folder', p),
  pathForFile: (file) => webUtils.getPathForFile(file),
  setZoom: (factor) => webFrame.setZoomFactor(factor),
})
