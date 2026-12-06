const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('petAPI', {
  dragStart: (sx, sy) => ipcRenderer.send('drag-start', sx, sy),
  dragMove: () => ipcRenderer.send('drag-move'),
  dragEnd: () => ipcRenderer.send('drag-end'),
  toggleTop: () => ipcRenderer.send('toggle-top'),
  openGame: () => ipcRenderer.send('open-game'),
  quit: () => ipcRenderer.send('quit'),
  getWeather: () => ipcRenderer.invoke('pet:weather'),
});