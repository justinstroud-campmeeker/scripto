'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('scripto', {
  loadInitial: () => ipcRenderer.invoke('project:load-initial'),
  save: (file, data) => ipcRenderer.invoke('project:save', file, data),
  saveSync: (file, data) => ipcRenderer.sendSync('project:save-sync', file, data),
  open: () => ipcRenderer.invoke('project:open'),
  adopt: (file) => ipcRenderer.invoke('project:adopt', file),
  saveAs: (data, opts) => ipcRenderer.invoke('project:save-as', data, opts),
  exportText: (opts) => ipcRenderer.invoke('export:text', opts),
  exportPdf: (opts) => ipcRenderer.invoke('export:pdf', opts),
  onMenu: (callback) => ipcRenderer.on('menu', (_event, action) => callback(action)),
});
