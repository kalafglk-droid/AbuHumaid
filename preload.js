'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('abuHumaid', {
  getInfo: () => ipcRenderer.invoke('app:get-info'),
  getSettings: () => ipcRenderer.invoke('settings:get'),
  saveSettings: (settings) => ipcRenderer.invoke('settings:save', settings),
  getHistory: () => ipcRenderer.invoke('history:get'),
  saveHistory: (history) => ipcRenderer.invoke('history:save', history),
  pickFiles: () => ipcRenderer.invoke('files:pick'),
  sendToModel: (payload) => ipcRenderer.invoke('model:chat', payload)
});
