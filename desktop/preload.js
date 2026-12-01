// Exposes window.LudoApp to the web client (same interface as the Android app).
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('LudoApp', {
  platform: 'windows',
  serverUrl: () => ipcRenderer.sendSync('ll:get-server'),
  setServerUrl: (url) => ipcRenderer.send('ll:set-server', String(url || '')),
  reconnect: () => ipcRenderer.send('ll:reconnect'),
  version: () => ipcRenderer.sendSync('ll:version'),
  isFullscreen: () => ipcRenderer.sendSync('ll:is-fullscreen'),
  setFullscreen: (on) => ipcRenderer.send('ll:set-fullscreen', !!on),
});
