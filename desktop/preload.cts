const { contextBridge, ipcRenderer } = require('electron');
const invoke = (action: string        , input: undefined           ) => ipcRenderer.invoke('tot:desktop', { action, input });
contextBridge.exposeInMainWorld('totDesktop', {
  getState: () => invoke('state'),
  createPreview: (input) => invoke('create', input),
  command: (input) => invoke('command', input),
  setPreviewBounds: (input) => invoke('bounds', input),
  capturePreview: (input) => invoke('capture', input),
  openExternal: (input) => invoke('external', input),
  subscribe: (listener) => {
    const handler = (_event, state) => listener(state);
    ipcRenderer.on('tot:desktop-state', handler);
    return () => ipcRenderer.removeListener('tot:desktop-state', handler);
  },
});
