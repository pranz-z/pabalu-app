// The page gets a few named desktop actions. No Node, no file access, no generic IPC.
const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('pabaluDesktop', {
  integratedTitleBar: process.platform === 'win32',
  openAppMenu: (x, y) => ipcRenderer.invoke('pabalu:app-menu', x, y),
  setCaptionInk: color => ipcRenderer.send('pabalu:caption-ink', color),
  chooseFolder: () => ipcRenderer.invoke('pabalu:choose-folder'),
  onOpenProject(listener) {
    const handler = (_event, choice) => {
      if (choice?.choice === 'sample') listener({ choice: 'sample' })
      else if (choice?.choice === 'path' && typeof choice.path === 'string') listener({ choice: 'path', path: choice.path })
    }
    ipcRenderer.on('pabalu:open-project', handler)
    return () => ipcRenderer.removeListener('pabalu:open-project', handler)
  },
  onConnectAgent(listener) {
    const handler = () => listener()
    ipcRenderer.on('pabalu:connect-agent', handler)
    return () => ipcRenderer.removeListener('pabalu:connect-agent', handler)
  },
})
