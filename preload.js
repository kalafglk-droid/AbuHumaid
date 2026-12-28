'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('abuHumaid', {
  getInfo: () => ipcRenderer.invoke('app:get-info'),
  getSettings: () => ipcRenderer.invoke('settings:get'),
  saveSettings: (settings) => ipcRenderer.invoke('settings:save', settings),
  getHistory: () => ipcRenderer.invoke('history:get'),
  saveHistory: (history) => ipcRenderer.invoke('history:save', history),
  getMemories: () => ipcRenderer.invoke('memory:get'),
  saveMemory: (memory) => ipcRenderer.invoke('memory:save', memory),
  deleteMemory: (id) => ipcRenderer.invoke('memory:delete', id),
  suggestMemories: (messages) => ipcRenderer.invoke('memory:suggest', messages),
  pickFiles: () => ipcRenderer.invoke('files:pick'),
  pickBackground: () => ipcRenderer.invoke('files:pick-background'),
  listScreenSources: () => ipcRenderer.invoke('screen:list-sources'),
  selectDisplaySource: (sourceId) => ipcRenderer.send('screen:select-source', sourceId),
  getCursorPosition: () => ipcRenderer.invoke('screen:get-cursor'),
  transcribeAudio: (wavBytes) => ipcRenderer.invoke('audio:transcribe', wavBytes),
  sendToModel: (payload) => ipcRenderer.invoke('model:chat', payload),
  startVoice: () => ipcRenderer.invoke('voice:start'),
  stopVoice: () => ipcRenderer.invoke('voice:stop'),
  controlVoice: (command) => ipcRenderer.invoke('voice:control', command),
  onScreenSelectionError: (callback) => {
    if (typeof callback !== 'function') throw new TypeError('Screen selection callback must be a function.');
    const listener = (_event, payload) => callback(payload);
    ipcRenderer.on('screen:selection-error', listener);
    return () => ipcRenderer.removeListener('screen:selection-error', listener);
  },
  onModelEvent: (callback) => {
    if (typeof callback !== 'function') throw new TypeError('Model event callback must be a function.');
    const listener = (_event, payload) => callback(payload);
    ipcRenderer.on('model:event', listener);
    return () => ipcRenderer.removeListener('model:event', listener);
  },
  onVoiceEvent: (callback) => {
    if (typeof callback !== 'function') throw new TypeError('Voice event callback must be a function.');
    const listener = (_event, payload) => callback(payload);
    ipcRenderer.on('voice:event', listener);
    return () => ipcRenderer.removeListener('voice:event', listener);
  }
});
