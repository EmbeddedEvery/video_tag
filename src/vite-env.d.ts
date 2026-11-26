/// <reference types="vite/client" />

interface VideoFile {
  name: string
  path: string
  tags: string[]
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

interface WindowApi {
  selectFolder: () => Promise<string | null>
  listVideos: (folderPath: string) => Promise<VideoFile[]>
  applyTag: (filePath: string, tag: string) => Promise<TagResult>
  removeTag: (filePath: string, tag: string) => Promise<TagResult>
  getTags: () => Promise<string[]>
  saveTags: (tags: string[]) => Promise<string[]>
  getLastFolder: () => Promise<string | null>
  setLastFolder: (folderPath: string) => Promise<void>
  toFileUrl: (filePath: string) => Promise<string>
  trashVideo: (filePath: string) => Promise<TrashResult>
}

interface Window {
  api: WindowApi
}
