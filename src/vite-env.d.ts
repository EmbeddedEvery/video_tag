/// <reference types="vite/client" />

interface VideoFile {
  name: string
  path: string
  tags: string[]
  collected?: boolean
}

interface TagResult {
  ok: boolean
  error?: string
  file?: VideoFile
  tags?: string[]
}

interface TrashResult {
  ok: boolean
  error?: string
}

interface SegmentData {
  id: string
  start: number
  end: number
  tag: string | null
  confidence?: number
}

interface SegmentExportRecord {
  segmentId: string
  tag: string
  time: number
  filename: string
  path: string
}

interface SegmentExportMeta {
  exportedAt: string
  exportFolder: string
  sampleMode: string
  intervalSec: number
  byTagFolder: boolean
  screenshotCount: number
  screenshots: SegmentExportRecord[]
}

interface SaveSegmentsResult {
  segments: SegmentData[]
  path: string
}

interface SaveScreenshotResult {
  ok: boolean
  error?: string
  path?: string
}

interface AnalyzeProgress {
  current?: number
  total?: number
  time?: number
  label?: string | null
  conf?: number
}

interface AnalyzeSettings {
  modelPath: string | null
  pythonPath: string
  intervalSec: number
  minConf: number
  prefetchNextEnabled: boolean
  scriptPath: string
}

interface AnalyzeResult {
  ok: boolean
  error?: string
  segments?: SegmentData[]
  classNames?: string[]
  duration?: number
}

interface WindowApi {
  selectFolder: () => Promise<string | null>
  selectExportFolder: () => Promise<string | null>
  listVideos: (folderPath: string) => Promise<VideoFile[]>
  applyTag: (filePath: string, tag: string) => Promise<TagResult>
  removeTag: (filePath: string, tag: string) => Promise<TagResult>
  getTags: () => Promise<string[]>
  saveTags: (tags: string[]) => Promise<string[]>
  getLastFolder: () => Promise<string | null>
  setLastFolder: (folderPath: string) => Promise<void>
  toFileUrl: (filePath: string) => Promise<string>
  trashVideo: (filePath: string) => Promise<TrashResult>
  loadSegments: (videoPath: string) => Promise<SegmentData[]>
  isCollected: (videoPath: string) => Promise<boolean>
  saveSegments: (
    videoPath: string,
    segments: SegmentData[],
    exportMeta?: SegmentExportMeta | null,
  ) => Promise<SaveSegmentsResult>
  saveScreenshot: (payload: {
    folder: string
    filename: string
    base64: string
    tagSubfolder?: string | null
  }) => Promise<SaveScreenshotResult>
  undoExportScreenshots: (videoPath: string) => Promise<{
    ok: boolean
    error?: string
    deleted?: number
    missing?: number
    exportFolder?: string
  }>
  clearUnexportedModelLabels: (folderPath: string) => Promise<{
    ok: boolean
    error?: string
    cleared: number
    skipped: number
  }>
  getModelPath: () => Promise<string | null>
  selectModel: () => Promise<string | null>
  getAnalyzeSettings: () => Promise<AnalyzeSettings>
  setAnalyzeSettings: (partial: {
    intervalSec?: number
    minConf?: number
    pythonPath?: string | null
    prefetchNextEnabled?: boolean
  }) => Promise<AnalyzeSettings>
  analyzeVideo: (payload: {
    videoPath: string
    modelPath?: string | null
    intervalSec?: number
    minConf?: number
    device?: string | null
  }) => Promise<AnalyzeResult>
  cancelAnalyzeVideo: () => Promise<{ ok: boolean }>
  onAnalyzeProgress: (handler: (progress: AnalyzeProgress) => void) => () => void
}

interface Window {
  api: WindowApi
}
