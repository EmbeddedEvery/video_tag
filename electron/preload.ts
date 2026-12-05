import { contextBridge, ipcRenderer } from 'electron'

contextBridge.exposeInMainWorld('api', {
  selectFolder: () => ipcRenderer.invoke('select-folder'),
  selectExportFolder: () => ipcRenderer.invoke('select-export-folder'),
  listVideos: (folderPath: string) =>
    ipcRenderer.invoke('list-videos', folderPath),
  applyTag: (filePath: string, tag: string) =>
    ipcRenderer.invoke('apply-tag', filePath, tag),
  removeTag: (filePath: string, tag: string) =>
    ipcRenderer.invoke('remove-tag', filePath, tag),
  getTags: () => ipcRenderer.invoke('get-tags'),
  saveTags: (tags: string[]) => ipcRenderer.invoke('save-tags', tags),
  getLastFolder: () => ipcRenderer.invoke('get-last-folder'),
  setLastFolder: (folderPath: string) =>
    ipcRenderer.invoke('set-last-folder', folderPath),
  toFileUrl: (filePath: string) => ipcRenderer.invoke('to-file-url', filePath),
  trashVideo: (filePath: string) => ipcRenderer.invoke('trash-video', filePath),
  loadSegments: (videoPath: string) =>
    ipcRenderer.invoke('load-segments', videoPath),
  saveSegments: (
    videoPath: string,
    segments: unknown,
    exportMeta?: unknown,
  ) => ipcRenderer.invoke('save-segments', videoPath, segments, exportMeta),
  saveScreenshot: (payload: {
    folder: string
    filename: string
    base64: string
    tagSubfolder?: string | null
  }) => ipcRenderer.invoke('save-screenshot', payload),
})
