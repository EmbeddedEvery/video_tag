import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron'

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
  isCollected: (videoPath: string) =>
    ipcRenderer.invoke('is-collected', videoPath),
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
  undoExportScreenshots: (videoPath: string) =>
    ipcRenderer.invoke('undo-export-screenshots', videoPath),
  clearUnexportedModelLabels: (folderPath: string) =>
    ipcRenderer.invoke('clear-unexported-model-labels', folderPath),
  getModelPath: () => ipcRenderer.invoke('get-model-path'),
  selectModel: () => ipcRenderer.invoke('select-model'),
  getAnalyzeSettings: () => ipcRenderer.invoke('get-analyze-settings'),
  setAnalyzeSettings: (partial: {
    intervalSec?: number
    minConf?: number
    pythonPath?: string | null
    prefetchNextEnabled?: boolean
  }) => ipcRenderer.invoke('set-analyze-settings', partial),
  analyzeVideo: (payload: {
    videoPath: string
    modelPath?: string | null
    intervalSec?: number
    minConf?: number
    device?: string | null
  }) => ipcRenderer.invoke('analyze-video', payload),
  cancelAnalyzeVideo: () => ipcRenderer.invoke('cancel-analyze-video'),
  onAnalyzeProgress: (
    handler: (progress: {
      current?: number
      total?: number
      time?: number
      label?: string | null
      conf?: number
    }) => void,
  ) => {
    const listener = (
      _event: IpcRendererEvent,
      progress: {
        current?: number
        total?: number
        time?: number
        label?: string | null
        conf?: number
      },
    ) => handler(progress)
    ipcRenderer.on('analyze-progress', listener)
    return () => ipcRenderer.removeListener('analyze-progress', listener)
  },
})
