'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('abuHumaid', {
  getInfo: () => ipcRenderer.invoke('app:get-info'),
  getSettings: () => ipcRenderer.invoke('settings:get'),
  saveSettings: (settings) => ipcRenderer.invoke('settings:save', settings),
  getHistory: () => ipcRenderer.invoke('history:get'),
  saveHistory: (history) => ipcRenderer.invoke('history:save', history),
  exportConversation: (conversation) => ipcRenderer.invoke('conversation:export', conversation),
  getMemories: () => ipcRenderer.invoke('memory:get'),
  saveMemory: (memory) => ipcRenderer.invoke('memory:save', memory),
  deleteMemory: (id) => ipcRenderer.invoke('memory:delete', id),
  suggestMemories: (messages) => ipcRenderer.invoke('memory:suggest', messages),
  autoSaveMemories: (messages) => ipcRenderer.invoke('memory:auto-save', messages),
  pickFiles: () => ipcRenderer.invoke('files:pick'),
  pickBackground: () => ipcRenderer.invoke('files:pick-background'),
  listScreenSources: () => ipcRenderer.invoke('screen:list-sources'),
  selectDisplaySource: (sourceId) => ipcRenderer.sendSync('screen:select-source-sync', sourceId),
  getCursorPosition: () => ipcRenderer.invoke('screen:get-cursor'),
  transcribeAudio: (wavBytes) => ipcRenderer.invoke('audio:transcribe', wavBytes),
  sendToModel: (payload) => ipcRenderer.invoke('model:chat', payload),
  checkForUpdates: () => ipcRenderer.invoke('updates:check'),
  downloadUpdate: () => ipcRenderer.invoke('updates:download'),
  installUpdate: () => ipcRenderer.invoke('updates:install'),
  startVoice: () => ipcRenderer.invoke('voice:start'),
  stopVoice: () => ipcRenderer.invoke('voice:stop'),
  controlVoice: (command) => ipcRenderer.invoke('voice:control', command),
  onUpdateEvent: (callback) => {
    if (typeof callback !== 'function') throw new TypeError('Update event callback must be a function.');
    const listener = (_event, payload) => callback(payload);
    ipcRenderer.on('updates:event', listener);
    return () => ipcRenderer.removeListener('updates:event', listener);
  },
  onPerformanceEvent: (callback) => {
    if (typeof callback !== 'function') throw new TypeError('Performance event callback must be a function.');
    const listener = (_event, payload) => callback(payload);
    ipcRenderer.on('performance:event', listener);
    return () => ipcRenderer.removeListener('performance:event', listener);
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
