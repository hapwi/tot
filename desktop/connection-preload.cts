const { contextBridge, ipcRenderer } = require('electron');
const channel = `tot:connection:${ipcRenderer.sendSync('tot:connection-id')}`;
contextBridge.exposeInMainWorld('totConnection', {
  read: () => ipcRenderer.invoke(channel),
  save: (origin) => ipcRenderer.invoke(channel, origin),
});
