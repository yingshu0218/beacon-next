const { contextBridge, ipcRenderer } = require('electron')
contextBridge.exposeInMainWorld('beacon', (action, body) => ipcRenderer.invoke('beacon', action, body))
