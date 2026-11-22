// The page gets exactly two abilities. No Node, no file access, no generic IPC.
const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('pabaluDesktop', {
  chooseFolder: () => ipcRenderer.invoke('pabalu:choose-folder'),
  onOpenProject(listener) {
    const handler = (_event, choice) => {
      if (choice?.choice === 'sample') listener({ choice: 'sample' })
      else if (choice?.choice === 'path' && typeof choice.path === 'string') listener({ choice: 'path', path: choice.path })
    }
    ipcRenderer.on('pabalu:open-project', handler)
    return () => ipcRenderer.removeListener('pabalu:open-project', handler)
  },
})
