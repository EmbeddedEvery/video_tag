import { app, BrowserWindow, dialog, ipcMain, protocol, shell } from 'electron'
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { createReadStream, existsSync } from 'node:fs'
import fs from 'node:fs/promises'
import path from 'node:path'
import { Readable } from 'node:stream'

const VIDEO_EXTS = new Set([
  '.mp4',
  '.mov',
  '.mkv',
  '.avi',
  '.webm',
  '.m4v',
  '.wmv',
  '.flv',
])

const TAG_RE = /^\[([^\]]+)\]/

const DEFAULT_TAGS = ['阳光', '阴天', '室内', '夜景']

type VideoFile = {
  name: string
  path: string
  tags: string[]
  /** 已导出过截图（旁路 JSON 含 lastExport） */
  collected: boolean
}

type AppConfig = {
  tags: string[]
  tagUsage: Record<string, number>
  lastFolder: string | null
  lastExportFolder: string | null
  lastModelPath: string | null
  pythonPath: string | null
  analyzeIntervalSec: number
  analyzeMinConf: number
  /** 看当前视频时，后台预分析列表中的下一支 */
  prefetchNextEnabled: boolean
}

let analyzeChild: ChildProcessWithoutNullStreams | null = null

function yoloTrainRoot() {
  // dist-electron/main.js → ../../yolo_train_model
  return path.resolve(__dirname, '..', '..', 'yolo_train_model')
}

function defaultPythonPath() {
  const venvPy = path.join(yoloTrainRoot(), '.venv', 'bin', 'python')
  if (existsSync(venvPy)) return venvPy
  return process.platform === 'win32' ? 'python' : 'python3'
}

function autoSegmentScriptPath() {
  return path.join(yoloTrainRoot(), 'scripts', 'auto_segment_video.py')
}

type SegmentData = {
  id: string
  start: number
  end: number
  tag: string | null
  confidence?: number
}

type SegmentExportRecord = {
  segmentId: string
  tag: string
  time: number
  filename: string
  path: string
}

type SegmentExportMeta = {
  exportedAt: string
  exportFolder: string
  sampleMode: string
  intervalSec: number
  byTagFolder: boolean
  screenshotCount: number
  screenshots: SegmentExportRecord[]
}

protocol.registerSchemesAsPrivileged([
  {
    scheme: 'media',
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      stream: true,
      bypassCSP: true,
      corsEnabled: true,
    },
  },
])

const MIME_BY_EXT: Record<string, string> = {
  '.mp4': 'video/mp4',
  '.m4v': 'video/mp4',
  '.mov': 'video/quicktime',
  '.webm': 'video/webm',
  '.mkv': 'video/x-matroska',
  '.avi': 'video/x-msvideo',
  '.wmv': 'video/x-ms-wmv',
  '.flv': 'video/x-flv',
}

function mediaPathFromUrl(requestUrl: string): string {
  const url = new URL(requestUrl)
  const filePath = url.searchParams.get('path')
  if (!filePath) throw new Error('invalid media url')
  return filePath
}

function parseByteRange(
  rangeHeader: string | null,
  size: number,
): { start: number; end: number } | null {
  if (!rangeHeader || !rangeHeader.startsWith('bytes=')) return null
  const spec = rangeHeader.slice('bytes='.length).split(',')[0]?.trim()
  if (!spec) return null

  if (spec.startsWith('-')) {
    const suffix = Number(spec.slice(1))
    if (!Number.isFinite(suffix) || suffix <= 0) return null
    const length = Math.min(suffix, size)
    return { start: size - length, end: size - 1 }
  }

  const [startRaw, endRaw] = spec.split('-')
  const start = Number(startRaw)
  if (!Number.isFinite(start) || start < 0) return null
  const end =
    endRaw === undefined || endRaw === ''
      ? size - 1
      : Math.min(Number(endRaw), size - 1)
  if (!Number.isFinite(end) || end < start) return null
  return { start, end }
}

async function serveMediaFile(request: Request): Promise<Response> {
  let filePath: string
  try {
    filePath = mediaPathFromUrl(request.url)
  } catch {
    return new Response('Bad Request', { status: 400 })
  }

  let stat
  try {
    stat = await fs.stat(filePath)
  } catch {
    return new Response('Not Found', { status: 404 })
  }
  if (!stat.isFile()) {
    return new Response('Not Found', { status: 404 })
  }

  const size = stat.size
  const mime =
    MIME_BY_EXT[path.extname(filePath).toLowerCase()] ?? 'application/octet-stream'
  const range = parseByteRange(request.headers.get('range'), size)

  if (request.method === 'HEAD') {
    if (range) {
      const { start, end } = range
      if (start >= size) {
        return new Response(null, {
          status: 416,
          headers: {
            'Content-Range': `bytes */${size}`,
            'Accept-Ranges': 'bytes',
          },
        })
      }
      return new Response(null, {
        status: 206,
        headers: {
          'Content-Type': mime,
          'Content-Length': String(end - start + 1),
          'Content-Range': `bytes ${start}-${end}/${size}`,
          'Accept-Ranges': 'bytes',
        },
      })
    }
    return new Response(null, {
      status: 200,
      headers: {
        'Content-Type': mime,
        'Content-Length': String(size),
        'Accept-Ranges': 'bytes',
      },
    })
  }

  if (range) {
    const { start, end } = range
    if (start >= size) {
      return new Response(null, {
        status: 416,
        headers: {
          'Content-Range': `bytes */${size}`,
          'Accept-Ranges': 'bytes',
        },
      })
    }
    const stream = createReadStream(filePath, { start, end })
    return new Response(Readable.toWeb(stream) as ReadableStream, {
      status: 206,
      headers: {
        'Content-Type': mime,
        'Content-Length': String(end - start + 1),
        'Content-Range': `bytes ${start}-${end}/${size}`,
        'Accept-Ranges': 'bytes',
      },
    })
  }

  const stream = createReadStream(filePath)
  return new Response(Readable.toWeb(stream) as ReadableStream, {
    status: 200,
    headers: {
      'Content-Type': mime,
      'Content-Length': String(size),
      'Accept-Ranges': 'bytes',
    },
  })
}

function configPath() {
  return path.join(app.getPath('userData'), 'config.json')
}

function normalizeTagUsage(
  tags: string[],
  raw: unknown,
): Record<string, number> {
  const usage: Record<string, number> = {}
  const source =
    raw && typeof raw === 'object' && !Array.isArray(raw)
      ? (raw as Record<string, unknown>)
      : {}
  for (const tag of tags) {
    const n = source[tag]
    usage[tag] = typeof n === 'number' && Number.isFinite(n) && n > 0 ? n : 0
  }
  return usage
}

function sortTagsByUsage(tags: string[], tagUsage: Record<string, number>) {
  return [...tags].sort((a, b) => {
    const diff = (tagUsage[b] ?? 0) - (tagUsage[a] ?? 0)
    if (diff !== 0) return diff
    return a.localeCompare(b, 'zh-CN')
  })
}

async function readConfig(): Promise<AppConfig> {
  try {
    const raw = await fs.readFile(configPath(), 'utf8')
    const parsed = JSON.parse(raw) as Partial<AppConfig>
    const tags =
      Array.isArray(parsed.tags) && parsed.tags.length > 0
        ? parsed.tags.filter((t) => typeof t === 'string' && t.trim())
        : [...DEFAULT_TAGS]
    return {
      tags,
      tagUsage: normalizeTagUsage(tags, parsed.tagUsage),
      lastFolder:
        typeof parsed.lastFolder === 'string' ? parsed.lastFolder : null,
      lastExportFolder:
        typeof parsed.lastExportFolder === 'string'
          ? parsed.lastExportFolder
          : null,
      lastModelPath:
        typeof parsed.lastModelPath === 'string' ? parsed.lastModelPath : null,
      pythonPath:
        typeof parsed.pythonPath === 'string' ? parsed.pythonPath : null,
      analyzeIntervalSec:
        typeof parsed.analyzeIntervalSec === 'number' &&
        parsed.analyzeIntervalSec > 0
          ? parsed.analyzeIntervalSec
          : 1,
      analyzeMinConf:
        typeof parsed.analyzeMinConf === 'number' &&
        parsed.analyzeMinConf >= 0 &&
        parsed.analyzeMinConf <= 1
          ? parsed.analyzeMinConf
          : 0.35,
      prefetchNextEnabled: Boolean(parsed.prefetchNextEnabled),
    }
  } catch {
    return {
      tags: [...DEFAULT_TAGS],
      tagUsage: normalizeTagUsage(DEFAULT_TAGS, {}),
      lastFolder: null,
      lastExportFolder: null,
      lastModelPath: null,
      pythonPath: null,
      analyzeIntervalSec: 1,
      analyzeMinConf: 0.35,
      prefetchNextEnabled: false,
    }
  }
}

function segmentsSidecarPath(videoPath: string) {
  return `${videoPath}.segments.json`
}

function sanitizeFilenamePart(value: string) {
  return value
    .trim()
    .replace(/[\\/:*?"<>|]/g, '_')
    .replace(/\s+/g, '_')
    .slice(0, 64)
}

async function renameSidecar(oldVideoPath: string, newVideoPath: string) {
  if (oldVideoPath === newVideoPath) return
  const oldSide = segmentsSidecarPath(oldVideoPath)
  const newSide = segmentsSidecarPath(newVideoPath)
  try {
    await fs.access(oldSide)
  } catch {
    return
  }
  try {
    await fs.rename(oldSide, newSide)
  } catch {
    /* ignore sidecar rename errors */
  }
}

async function writeConfig(config: AppConfig) {
  await fs.mkdir(path.dirname(configPath()), { recursive: true })
  await fs.writeFile(configPath(), JSON.stringify(config, null, 2), 'utf8')
}

function parseTags(filename: string): { tags: string[]; baseName: string } {
  const tags: string[] = []
  let rest = filename
  while (true) {
    const match = rest.match(TAG_RE)
    if (!match) break
    tags.push(match[1])
    rest = rest.slice(match[0].length)
  }
  return { tags, baseName: rest }
}

function buildTaggedName(tags: string[], baseName: string) {
  const prefix = tags.map((t) => `[${t}]`).join('')
  return `${prefix}${baseName}`
}

async function isCollected(videoPath: string): Promise<boolean> {
  try {
    const raw = await fs.readFile(segmentsSidecarPath(videoPath), 'utf8')
    const parsed = JSON.parse(raw) as {
      lastExport?: { screenshotCount?: number; screenshots?: unknown[] }
    }
    const le = parsed.lastExport
    if (!le) return false
    if (typeof le.screenshotCount === 'number' && le.screenshotCount > 0) {
      return true
    }
    return Array.isArray(le.screenshots) && le.screenshots.length > 0
  } catch {
    return false
  }
}

async function toVideoFile(filePath: string): Promise<VideoFile> {
  const name = path.basename(filePath)
  const { tags } = parseTags(name)
  return {
    name,
    path: filePath,
    tags,
    collected: await isCollected(filePath),
  }
}

function createWindow() {
  const win = new BrowserWindow({
    width: 1280,
    height: 840,
    minWidth: 960,
    minHeight: 640,
    title: '视频标签配置系统',
    backgroundColor: '#12141a',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  })

  if (process.env.VITE_DEV_SERVER_URL) {
    win.loadURL(process.env.VITE_DEV_SERVER_URL)
  } else {
    win.loadFile(path.join(__dirname, '../dist/index.html'))
  }
}

app.whenReady().then(() => {
  protocol.handle('media', (request) => serveMediaFile(request))

  createWindow()

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})

ipcMain.handle('select-folder', async () => {
  const result = await dialog.showOpenDialog({
    properties: ['openDirectory'],
  })
  if (result.canceled || result.filePaths.length === 0) return null
  return result.filePaths[0]
})

ipcMain.handle('select-export-folder', async () => {
  const config = await readConfig()
  const result = await dialog.showOpenDialog({
    properties: ['openDirectory', 'createDirectory'],
    defaultPath: config.lastExportFolder ?? undefined,
  })
  if (result.canceled || result.filePaths.length === 0) return null
  const folder = result.filePaths[0]
  config.lastExportFolder = folder
  await writeConfig(config)
  return folder
})

ipcMain.handle('list-videos', async (_event, folderPath: string) => {
  const entries = await fs.readdir(folderPath, { withFileTypes: true })
  const paths: string[] = []

  for (const entry of entries) {
    if (!entry.isFile()) continue
    const ext = path.extname(entry.name).toLowerCase()
    if (!VIDEO_EXTS.has(ext)) continue
    paths.push(path.join(folderPath, entry.name))
  }

  const videos = await Promise.all(paths.map((p) => toVideoFile(p)))
  videos.sort((a, b) =>
    a.name.localeCompare(b.name, 'zh-CN', { numeric: true }),
  )
  return videos
})

ipcMain.handle('apply-tag', async (_event, filePath: string, tag: string) => {
  const cleanTag = tag.trim()
  if (!cleanTag) return { ok: false, error: '标签不能为空' }
  if (/[\[\]]/.test(cleanTag)) {
    return { ok: false, error: '标签不能包含方括号' }
  }

  try {
    const dir = path.dirname(filePath)
    const currentName = path.basename(filePath)
    const { tags, baseName } = parseTags(currentName)

    if (tags.includes(cleanTag)) {
      return { ok: true, file: await toVideoFile(filePath) }
    }

    const nextTags = [...tags, cleanTag]
    const nextName = buildTaggedName(nextTags, baseName)
    const nextPath = path.join(dir, nextName)

    await fs.rename(filePath, nextPath)
    await renameSidecar(filePath, nextPath)

    const config = await readConfig()
    if (!config.tags.includes(cleanTag)) {
      config.tags = [...config.tags, cleanTag]
    }
    config.tagUsage = normalizeTagUsage(config.tags, config.tagUsage)
    config.tagUsage[cleanTag] = (config.tagUsage[cleanTag] ?? 0) + 1
    config.tags = sortTagsByUsage(config.tags, config.tagUsage)
    await writeConfig(config)

    return {
      ok: true,
      file: await toVideoFile(nextPath),
      tags: config.tags,
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    return { ok: false, error: message }
  }
})

ipcMain.handle('remove-tag', async (_event, filePath: string, tag: string) => {
  try {
    const dir = path.dirname(filePath)
    const currentName = path.basename(filePath)
    const { tags, baseName } = parseTags(currentName)
    const nextTags = tags.filter((t) => t !== tag)
    const nextName = buildTaggedName(nextTags, baseName)
    const nextPath = path.join(dir, nextName)

    if (nextPath === filePath) {
      return { ok: true, file: await toVideoFile(filePath) }
    }

    await fs.rename(filePath, nextPath)
    await renameSidecar(filePath, nextPath)
    return { ok: true, file: await toVideoFile(nextPath) }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    return { ok: false, error: message }
  }
})

ipcMain.handle('get-tags', async () => {
  const config = await readConfig()
  return sortTagsByUsage(config.tags, config.tagUsage)
})

ipcMain.handle('save-tags', async (_event, tags: string[]) => {
  const cleaned = [
    ...new Set(
      tags
        .map((t) => t.trim())
        .filter((t) => t && !/[\[\]]/.test(t)),
    ),
  ]
  const config = await readConfig()
  const nextTags = cleaned.length > 0 ? cleaned : [...DEFAULT_TAGS]
  config.tagUsage = normalizeTagUsage(nextTags, config.tagUsage)
  config.tags = sortTagsByUsage(nextTags, config.tagUsage)
  await writeConfig(config)
  return config.tags
})

ipcMain.handle('get-last-folder', async () => {
  const config = await readConfig()
  if (!config.lastFolder) return null
  try {
    const stat = await fs.stat(config.lastFolder)
    return stat.isDirectory() ? config.lastFolder : null
  } catch {
    return null
  }
})

ipcMain.handle('set-last-folder', async (_event, folderPath: string) => {
  const config = await readConfig()
  config.lastFolder = folderPath
  await writeConfig(config)
})

ipcMain.handle('to-file-url', async (_event, filePath: string) => {
  return `media://local/?path=${encodeURIComponent(filePath)}`
})

ipcMain.handle('trash-video', async (_event, filePath: string) => {
  try {
    await fs.access(filePath)
    await shell.trashItem(filePath)
    const sidecar = segmentsSidecarPath(filePath)
    try {
      await fs.access(sidecar)
      await shell.trashItem(sidecar)
    } catch {
      /* no sidecar */
    }
    return { ok: true as const }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    return { ok: false as const, error: message }
  }
})

ipcMain.handle(
  'load-segments',
  async (_event, videoPath: string): Promise<SegmentData[]> => {
    try {
      const raw = await fs.readFile(segmentsSidecarPath(videoPath), 'utf8')
      const parsed = JSON.parse(raw) as { segments?: unknown }
      if (!Array.isArray(parsed.segments)) return []
      return parsed.segments
        .filter((s): s is SegmentData => {
          if (!s || typeof s !== 'object') return false
          const seg = s as Partial<SegmentData>
          return (
            typeof seg.id === 'string' &&
            typeof seg.start === 'number' &&
            typeof seg.end === 'number' &&
            (seg.tag === null || typeof seg.tag === 'string')
          )
        })
        .map((s) => ({
          id: s.id,
          start: s.start,
          end: s.end,
          tag: s.tag,
          confidence:
            typeof s.confidence === 'number' ? s.confidence : undefined,
        }))
    } catch {
      return []
    }
  },
)

ipcMain.handle(
  'save-segments',
  async (
    _event,
    videoPath: string,
    segments: SegmentData[],
    exportMeta?: SegmentExportMeta | null,
  ) => {
    const cleaned = segments
      .filter(
        (s) =>
          s &&
          typeof s.id === 'string' &&
          typeof s.start === 'number' &&
          typeof s.end === 'number' &&
          s.end > s.start,
      )
      .map((s) => ({
        id: s.id,
        start: s.start,
        end: s.end,
        tag: typeof s.tag === 'string' && s.tag.trim() ? s.tag.trim() : null,
        ...(typeof s.confidence === 'number'
          ? { confidence: s.confidence }
          : {}),
      }))

    const sidecar = segmentsSidecarPath(videoPath)
    let previousExport: SegmentExportMeta | null = null
    try {
      const raw = await fs.readFile(sidecar, 'utf8')
      const parsed = JSON.parse(raw) as { lastExport?: SegmentExportMeta }
      if (parsed.lastExport && typeof parsed.lastExport === 'object') {
        previousExport = parsed.lastExport
      }
    } catch {
      /* no previous sidecar */
    }

    const payload = {
      videoPath,
      videoName: path.basename(videoPath),
      updatedAt: new Date().toISOString(),
      segments: cleaned,
      lastExport: exportMeta ?? previousExport,
    }
    await fs.writeFile(sidecar, JSON.stringify(payload, null, 2), 'utf8')
    return { segments: cleaned, path: sidecar }
  },
)

ipcMain.handle(
  'clear-unexported-model-labels',
  async (_event, folderPath: string) => {
    if (!folderPath || typeof folderPath !== 'string') {
      return { ok: false as const, error: '文件夹无效', cleared: 0, skipped: 0 }
    }
    try {
      const entries = await fs.readdir(folderPath, { withFileTypes: true })
      let cleared = 0
      let skipped = 0
      for (const entry of entries) {
        if (!entry.isFile()) continue
        const ext = path.extname(entry.name).toLowerCase()
        if (!VIDEO_EXTS.has(ext)) continue
        const videoPath = path.join(folderPath, entry.name)
        if (await isCollected(videoPath)) {
          skipped += 1
          continue
        }
        const sidecar = segmentsSidecarPath(videoPath)
        let hadAuto = false
        try {
          const raw = await fs.readFile(sidecar, 'utf8')
          const parsed = JSON.parse(raw) as {
            segments?: SegmentData[]
            lastExport?: unknown
          }
          const segs = Array.isArray(parsed.segments) ? parsed.segments : []
          // 自动识别：带 confidence 的片段，或任意已打标片段
          hadAuto =
            segs.length > 0 &&
            segs.some(
              (s) =>
                typeof s.confidence === 'number' ||
                (typeof s.tag === 'string' && s.tag.trim().length > 0),
            )
          if (!hadAuto) {
            skipped += 1
            continue
          }
          const payload = {
            videoPath,
            videoName: path.basename(videoPath),
            updatedAt: new Date().toISOString(),
            segments: [] as SegmentData[],
            lastExport: null,
            clearedAutoLabelsAt: new Date().toISOString(),
          }
          await fs.writeFile(sidecar, JSON.stringify(payload, null, 2), 'utf8')
          cleared += 1
        } catch {
          skipped += 1
        }
      }
      return { ok: true as const, cleared, skipped }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      return { ok: false as const, error: message, cleared: 0, skipped: 0 }
    }
  },
)

ipcMain.handle(
  'save-screenshot',
  async (
    _event,
    payload: {
      folder: string
      filename: string
      base64: string
      tagSubfolder?: string | null
    },
  ) => {
    try {
      const safeName = path.basename(payload.filename)
      if (!safeName.toLowerCase().endsWith('.jpg')) {
        return { ok: false as const, error: '仅支持 jpg' }
      }
      let dir = payload.folder
      if (payload.tagSubfolder) {
        dir = path.join(dir, sanitizeFilenamePart(payload.tagSubfolder))
      }
      await fs.mkdir(dir, { recursive: true })
      const outPath = path.join(dir, safeName)
      await fs.writeFile(outPath, Buffer.from(payload.base64, 'base64'))
      return { ok: true as const, path: outPath }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      return { ok: false as const, error: message }
    }
  },
)

ipcMain.handle(
  'undo-export-screenshots',
  async (_event, videoPath: string) => {
    try {
      const sidecar = segmentsSidecarPath(videoPath)
      let parsed: {
        videoPath?: string
        videoName?: string
        updatedAt?: string
        segments?: SegmentData[]
        lastExport?: SegmentExportMeta | null
      }
      try {
        const raw = await fs.readFile(sidecar, 'utf8')
        parsed = JSON.parse(raw) as typeof parsed
      } catch {
        return { ok: false as const, error: '没有导出记录可撤销' }
      }

      const lastExport = parsed.lastExport
      if (
        !lastExport ||
        !Array.isArray(lastExport.screenshots) ||
        lastExport.screenshots.length === 0
      ) {
        return { ok: false as const, error: '没有导出记录可撤销' }
      }

      let deleted = 0
      let missing = 0
      const parentDirs = new Set<string>()

      for (const shot of lastExport.screenshots) {
        if (!shot || typeof shot.path !== 'string') continue
        const filePath = shot.path
        try {
          await fs.unlink(filePath)
          deleted += 1
          parentDirs.add(path.dirname(filePath))
        } catch {
          missing += 1
        }
      }

      // 尝试删除因此变空的标签子目录（不删导出根目录）
      const exportRoot = lastExport.exportFolder
      for (const dir of parentDirs) {
        if (!exportRoot || dir === exportRoot) continue
        try {
          const entries = await fs.readdir(dir)
          if (entries.length === 0) await fs.rmdir(dir)
        } catch {
          /* ignore */
        }
      }

      parsed.lastExport = null
      parsed.updatedAt = new Date().toISOString()
      await fs.writeFile(sidecar, JSON.stringify(parsed, null, 2), 'utf8')

      return {
        ok: true as const,
        deleted,
        missing,
        exportFolder: exportRoot,
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      return { ok: false as const, error: message }
    }
  },
)

ipcMain.handle('get-model-path', async () => {
  const config = await readConfig()
  if (!config.lastModelPath) return null
  try {
    await fs.access(config.lastModelPath)
    return config.lastModelPath
  } catch {
    return null
  }
})

ipcMain.handle('select-model', async () => {
  const config = await readConfig()
  const result = await dialog.showOpenDialog({
    properties: ['openFile'],
    filters: [{ name: 'YOLO Weights', extensions: ['pt'] }],
    defaultPath: config.lastModelPath ?? undefined,
  })
  if (result.canceled || result.filePaths.length === 0) return null
  const modelPath = result.filePaths[0]
  config.lastModelPath = modelPath
  await writeConfig(config)
  return modelPath
})

ipcMain.handle('get-analyze-settings', async () => {
  const config = await readConfig()
  return {
    modelPath: config.lastModelPath,
    pythonPath: config.pythonPath ?? defaultPythonPath(),
    intervalSec: config.analyzeIntervalSec,
    minConf: config.analyzeMinConf,
    prefetchNextEnabled: config.prefetchNextEnabled,
    scriptPath: autoSegmentScriptPath(),
  }
})

ipcMain.handle(
  'set-analyze-settings',
  async (
    _event,
    partial: {
      intervalSec?: number
      minConf?: number
      pythonPath?: string | null
      prefetchNextEnabled?: boolean
    },
  ) => {
    const config = await readConfig()
    if (typeof partial.intervalSec === 'number' && partial.intervalSec > 0) {
      config.analyzeIntervalSec = partial.intervalSec
    }
    if (typeof partial.minConf === 'number') {
      config.analyzeMinConf = Math.min(1, Math.max(0, partial.minConf))
    }
    if (partial.pythonPath !== undefined) {
      config.pythonPath = partial.pythonPath
    }
    if (typeof partial.prefetchNextEnabled === 'boolean') {
      config.prefetchNextEnabled = partial.prefetchNextEnabled
    }
    await writeConfig(config)
    return {
      modelPath: config.lastModelPath,
      pythonPath: config.pythonPath ?? defaultPythonPath(),
      intervalSec: config.analyzeIntervalSec,
      minConf: config.analyzeMinConf,
      prefetchNextEnabled: config.prefetchNextEnabled,
      scriptPath: autoSegmentScriptPath(),
    }
  },
)

ipcMain.handle('cancel-analyze-video', async () => {
  if (analyzeChild) {
    analyzeChild.kill('SIGTERM')
    analyzeChild = null
  }
  return { ok: true as const }
})

ipcMain.handle('is-collected', async (_event, videoPath: string) => {
  if (!videoPath || typeof videoPath !== 'string') return false
  return isCollected(videoPath)
})

ipcMain.handle(
  'analyze-video',
  async (
    event,
    payload: {
      videoPath: string
      modelPath?: string | null
      intervalSec?: number
      minConf?: number
      device?: string | null
    },
  ) => {
    const config = await readConfig()
    const modelPath = payload.modelPath || config.lastModelPath
    if (!modelPath) {
      return { ok: false as const, error: '请先导入 YOLO-cls 模型 (.pt)' }
    }
    try {
      await fs.access(modelPath)
    } catch {
      return { ok: false as const, error: `模型不存在: ${modelPath}` }
    }
    try {
      await fs.access(payload.videoPath)
    } catch {
      return { ok: false as const, error: `视频不存在: ${payload.videoPath}` }
    }
    // 已采集（已导出截图）一律不再分析
    if (await isCollected(payload.videoPath)) {
      return {
        ok: false as const,
        error: '该视频已导出采集过，跳过分析',
      }
    }

    const script = autoSegmentScriptPath()
    if (!existsSync(script)) {
      return {
        ok: false as const,
        error: `找不到分析脚本: ${script}（请确认与 video_tag 同级的 yolo_train_model）`,
      }
    }

    const python = config.pythonPath || defaultPythonPath()
    const interval = payload.intervalSec ?? config.analyzeIntervalSec
    const minConf = payload.minConf ?? config.analyzeMinConf

    if (analyzeChild) {
      analyzeChild.kill('SIGTERM')
      analyzeChild = null
    }

    const args = [
      script,
      '--video',
      payload.videoPath,
      '--weights',
      modelPath,
      '--interval',
      String(interval),
      '--min-conf',
      String(minConf),
    ]
    if (payload.device) {
      args.push('--device', payload.device)
    } else if (process.platform === 'darwin') {
      args.push('--device', 'mps')
    }

    return await new Promise<{
      ok: boolean
      error?: string
      segments?: Array<{
        id: string
        start: number
        end: number
        tag: string | null
        confidence?: number
      }>
      classNames?: string[]
      duration?: number
    }>((resolve) => {
      let settled = false
      let resultPayload: {
        segments?: Array<{
          id: string
          start: number
          end: number
          tag: string | null
          confidence?: number
        }>
        classNames?: string[]
        duration?: number
      } | null = null
      let stderrBuf = ''

      const child = spawn(python, args, {
        cwd: yoloTrainRoot(),
        env: { ...process.env },
      })
      analyzeChild = child

      const finish = (value: {
        ok: boolean
        error?: string
        segments?: Array<{
          id: string
          start: number
          end: number
          tag: string | null
          confidence?: number
        }>
        classNames?: string[]
        duration?: number
      }) => {
        if (settled) return
        settled = true
        if (analyzeChild === child) analyzeChild = null
        resolve(value)
      }

      let lineBuf = ''
      child.stdout.on('data', (chunk: Buffer) => {
        lineBuf += chunk.toString('utf8')
        const parts = lineBuf.split('\n')
        lineBuf = parts.pop() ?? ''
        for (const line of parts) {
          const trimmed = line.trim()
          if (!trimmed) continue
          try {
            const msg = JSON.parse(trimmed) as {
              type: string
              message?: string
              current?: number
              total?: number
              time?: number
              label?: string | null
              conf?: number
              segments?: Array<{
                id: string
                start: number
                end: number
                tag: string | null
                confidence?: number
              }>
              classNames?: string[]
              duration?: number
            }
            if (msg.type === 'progress') {
              event.sender.send('analyze-progress', {
                current: msg.current,
                total: msg.total,
                time: msg.time,
                label: msg.label,
                conf: msg.conf,
              })
            } else if (msg.type === 'result') {
              resultPayload = {
                segments: msg.segments,
                classNames: msg.classNames,
                duration: msg.duration,
              }
            } else if (msg.type === 'error') {
              finish({ ok: false, error: msg.message ?? '分析失败' })
            }
          } catch {
            /* ignore non-json lines */
          }
        }
      })

      child.stderr.on('data', (chunk: Buffer) => {
        stderrBuf += chunk.toString('utf8')
      })

      child.on('error', (err) => {
        finish({
          ok: false,
          error: `无法启动 Python（${python}）: ${err.message}`,
        })
      })

      child.on('close', (code) => {
        if (settled) return
        if (resultPayload?.segments) {
          // 把模型类名并入预设标签
          void (async () => {
            if (resultPayload?.classNames?.length) {
              const cfg = await readConfig()
              const merged = [
                ...new Set([...cfg.tags, ...resultPayload.classNames]),
              ]
              cfg.tagUsage = normalizeTagUsage(merged, cfg.tagUsage)
              cfg.tags = sortTagsByUsage(merged, cfg.tagUsage)
              cfg.lastModelPath = modelPath
              await writeConfig(cfg)
            }
            finish({
              ok: true,
              segments: resultPayload.segments,
              classNames: resultPayload.classNames,
              duration: resultPayload.duration,
            })
          })()
          return
        }
        const errTail = stderrBuf.trim().slice(-500)
        finish({
          ok: false,
          error:
            code === 0
              ? '分析未返回结果'
              : `分析进程退出 code=${code}${errTail ? `: ${errTail}` : ''}`,
        })
      })
    })
  },
)
