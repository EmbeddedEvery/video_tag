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
}

interface Window {
  api: WindowApi
}
