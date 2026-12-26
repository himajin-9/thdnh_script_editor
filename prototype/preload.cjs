const { contextBridge, ipcRenderer, webUtils } = require('electron')

// Picker files and registered IDs select targets. Diagnostics are checked by the main process.
contextBridge.exposeInMainWorld('ph3', {
  linked: process.argv.some(arg=>['--ph3-linked-run','--ph3-linked-check'].includes(arg)) ? {
    canRun: process.argv.includes('--ph3-linked-run'),
    folders: (action,id) => ipcRenderer.invoke('run-folders',action,id),
    start: (drafts,check,folderId) => ipcRenderer.invoke('start-run',drafts,check,folderId),
    diagnostic: (id,name) => ipcRenderer.invoke('diagnostic-source',id,name),
    poll: id => ipcRenderer.invoke('poll-run',id),
    stop: id => ipcRenderer.invoke('stop-run',id)
  } : undefined,
  readLogUpdate: (file,cursor) => ipcRenderer.invoke('read-log-update',webUtils.getPathForFile(file),cursor),
  queryEngine: () => ipcRenderer.invoke('inspect-engine', true),
  inspectEngine: () => ipcRenderer.invoke('inspect-engine'),
  saveCopy: (bytes, ids) => ipcRenderer.invoke('save-copy', bytes, ids),
  pickerRoot: file => {
    const path = webUtils.getPathForFile(file).replaceAll('\\','/')
    const suffix = file.webkitRelativePath.slice(file.webkitRelativePath.indexOf('/'))
    return suffix && path.endsWith(suffix) ? path.slice(0,-suffix.length) + '/' : ''
  },
  verifyExportFile: (file,id) => ipcRenderer.invoke('verify-export-file',webUtils.getPathForFile(file),id),
  exportAnalysis: (bytes,ids,versions) => ipcRenderer.invoke('export-analysis',bytes,ids,versions),
  identify: file => ipcRenderer.invoke('identify', webUtils.getPathForFile(file)),
  stamp: id => ipcRenderer.invoke('stamp', id),
  overwrite: (id, original, bytes, keep) => ipcRenderer.invoke('overwrite', id, original, bytes, keep),
  backup: () => ipcRenderer.invoke('backup')
})
