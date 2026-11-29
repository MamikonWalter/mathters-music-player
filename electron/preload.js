const { contextBridge, ipcRenderer } = require('electron')

const api = {
  apiKeyStatus: () => ipcRenderer.invoke('api-key:status'),
  saveApiKey: (key) => ipcRenderer.invoke('api-key:save', key),

  search: (query) => ipcRenderer.invoke('yt:search', query),

  listFavorites: () => ipcRenderer.invoke('fav:list'),
  toggleFavorite: (track) => ipcRenderer.invoke('fav:toggle', track),

  resolveTrack: (videoId) => ipcRenderer.invoke('track:resolve', videoId),

  cacheStats: () => ipcRenderer.invoke('cache:stats'),
  clearCache: () => ipcRenderer.invoke('cache:clear'),
  updateYtDlp: () => ipcRenderer.invoke('ytdlp:update'),

  pickSpotifyFile: () => ipcRenderer.invoke('spotify:pick'),
  importSpotifyTracks: (tracks) => ipcRenderer.invoke('spotify:import', tracks),
  cancelSpotifyImport: () => ipcRenderer.invoke('spotify:cancel'),

  openExternal: (url) => ipcRenderer.invoke('shell:open', url),

  getSyncState: () => ipcRenderer.invoke('sync:getState'),
  configureSync: (config) => ipcRenderer.invoke('sync:configure', config),
  syncNow: () => ipcRenderer.invoke('sync:now'),

  onTrackProgress: (callback) => {
    const handler = (_event, payload) => callback(payload)
    ipcRenderer.on('track:progress', handler)
    return () => ipcRenderer.removeListener('track:progress', handler)
  },

  onSpotifyProgress: (callback) => {
    const handler = (_event, payload) => callback(payload)
    ipcRenderer.on('spotify:progress', handler)
    return () => ipcRenderer.removeListener('spotify:progress', handler)
  },

  onSyncState: (callback) => {
    const handler = (_event, payload) => callback(payload)
    ipcRenderer.on('sync:state', handler)
    return () => ipcRenderer.removeListener('sync:state', handler)
  },
}

contextBridge.exposeInMainWorld('api', api)
