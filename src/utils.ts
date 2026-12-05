import type { CapturePoint, ExportSampleMode, Segment } from './types'

export function formatTime(seconds: number, withMs = true): string {
  if (!Number.isFinite(seconds) || seconds < 0) seconds = 0
  const h = Math.floor(seconds / 3600)
  const m = Math.floor((seconds % 3600) / 60)
  const s = Math.floor(seconds % 60)
  const ms = Math.floor((seconds % 1) * 1000)
  const base =
    h > 0
      ? `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`
      : `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`
  return withMs ? `${base}.${String(ms).padStart(3, '0')}` : base
}

/** 用于文件名的片内时间戳：00-01-23-456 */
export function formatTimeForFilename(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) seconds = 0
  const h = Math.floor(seconds / 3600)
  const m = Math.floor((seconds % 3600) / 60)
  const s = Math.floor(seconds % 60)
  const ms = Math.floor((seconds % 1) * 1000)
  const parts = [
    String(h).padStart(2, '0'),
    String(m).padStart(2, '0'),
    String(s).padStart(2, '0'),
    String(ms).padStart(3, '0'),
  ]
  return parts.join('-')
}

/** 导出时刻墙钟：20251205-211530-847，避免互相覆盖 */
export function formatExportStamp(date = new Date()): string {
  const y = date.getFullYear()
  const mo = String(date.getMonth() + 1).padStart(2, '0')
  const d = String(date.getDate()).padStart(2, '0')
  const h = String(date.getHours()).padStart(2, '0')
  const mi = String(date.getMinutes()).padStart(2, '0')
  const s = String(date.getSeconds()).padStart(2, '0')
  const ms = String(date.getMilliseconds()).padStart(3, '0')
  return `${y}${mo}${d}-${h}${mi}${s}-${ms}`
}

export function sanitizeFilenamePart(value: string): string {
  return value
    .trim()
    .replace(/[\\/:*?"<>|]/g, '_')
    .replace(/\s+/g, '_')
    .slice(0, 64)
}

export function createSegmentId(): string {
  return `seg_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`
}

export function clamp(n: number, min: number, max: number) {
  return Math.min(max, Math.max(min, n))
}

/** 根据采样模式，从已打标签的段生成截图时间点 */
export function buildCapturePoints(
  segments: Segment[],
  mode: ExportSampleMode,
  intervalSec: number,
): CapturePoint[] {
  const points: CapturePoint[] = []
  const tagged = segments.filter((s) => s.tag && s.end > s.start)

  for (const seg of tagged) {
    const tag = seg.tag!
    const duration = seg.end - seg.start

    if (mode === 'middle') {
      points.push({ segmentId: seg.id, tag, time: seg.start + duration / 2 })
      continue
    }

    if (mode === 'triple') {
      const times =
        duration < 0.05
          ? [seg.start]
          : [seg.start, seg.start + duration / 2, seg.end]
      for (const time of times) {
        points.push({ segmentId: seg.id, tag, time })
      }
      continue
    }

    // interval
    const step = Math.max(0.1, intervalSec)
    if (duration < step) {
      points.push({ segmentId: seg.id, tag, time: seg.start + duration / 2 })
    } else {
      for (let t = seg.start; t <= seg.end + 1e-6; t += step) {
        points.push({
          segmentId: seg.id,
          tag,
          time: Math.min(t, seg.end),
        })
      }
    }
  }

  // 去重：同一标签同一时间只保留一次
  const seen = new Set<string>()
  return points.filter((p) => {
    const key = `${p.tag}|${p.time.toFixed(3)}`
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
}

export function seekVideo(video: HTMLVideoElement, time: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const target = clamp(time, 0, Number.isFinite(video.duration) ? video.duration : time)

    const onSeeked = () => {
      cleanup()
      resolve()
    }
    const onError = () => {
      cleanup()
      reject(new Error('视频定位失败'))
    }
    const cleanup = () => {
      video.removeEventListener('seeked', onSeeked)
      video.removeEventListener('error', onError)
    }

    video.addEventListener('seeked', onSeeked)
    video.addEventListener('error', onError)

    if (Math.abs(video.currentTime - target) < 0.001) {
      cleanup()
      resolve()
      return
    }
    video.currentTime = target
  })
}

export function captureFrame(video: HTMLVideoElement, quality = 0.92): string {
  const canvas = document.createElement('canvas')
  canvas.width = video.videoWidth || 1280
  canvas.height = video.videoHeight || 720
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('无法创建画布')
  ctx.drawImage(video, 0, 0, canvas.width, canvas.height)
  const dataUrl = canvas.toDataURL('image/jpeg', quality)
  const base64 = dataUrl.split(',')[1]
  if (!base64) throw new Error('截图编码失败')
  return base64
}
