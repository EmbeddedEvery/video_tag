import {
  FormEvent,
  PointerEvent,
  RefObject,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import type { ExportSampleMode, Segment } from './types'
import {
  buildCapturePoints,
  captureFrame,
  clamp,
  createSegmentId,
  formatTime,
  formatTimeForFilename,
  sanitizeFilenamePart,
  seekVideo,
} from './utils'

type Props = {
  videoPath: string | null
  mediaUrl: string | null
  videoRef: RefObject<HTMLVideoElement | null>
  presetTags: string[]
  busy: boolean
  onBusy: (busy: boolean) => void
  onStatus: (msg: string) => void
  onPresetTagsChange: (tags: string[]) => void
  /** 导出截图成功后标记该视频为已采集 */
  onCollected?: (videoPath: string) => void
}

const SEGMENT_COLORS = [
  '#3d8bfd',
  '#3ecf8e',
  '#f0b429',
  '#ff6b7a',
  '#a78bfa',
  '#22d3ee',
  '#fb7185',
  '#84cc16',
]

export default function SegmentPanel({
  videoPath,
  mediaUrl,
  videoRef,
  presetTags,
  busy,
  onBusy,
  onStatus,
  onPresetTagsChange,
  onCollected,
}: Props) {
  const [segments, setSegments] = useState<Segment[]>([])
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [markIn, setMarkIn] = useState<number | null>(null)
  const [duration, setDuration] = useState(0)
  const [currentTime, setCurrentTime] = useState(0)
  const [sampleMode, setSampleMode] = useState<ExportSampleMode>('interval')
  const [intervalSec, setIntervalSec] = useState(1)
  const [byTagFolder, setByTagFolder] = useState(true)
  const [exportFolder, setExportFolder] = useState<string | null>(null)
  const timelineRef = useRef<HTMLDivElement | null>(null)
  const dragging = useRef(false)

  const selected = useMemo(
    () => segments.find((s) => s.id === selectedId) ?? null,
    [segments, selectedId],
  )

  const taggedCount = useMemo(
    () => segments.filter((s) => s.tag).length,
    [segments],
  )

  // 切换视频时加载片段
  useEffect(() => {
    setMarkIn(null)
    setSelectedId(null)
    setCurrentTime(0)
    setDuration(0)

    if (!videoPath) {
      setSegments([])
      return
    }

    let cancelled = false
    void (async () => {
      const loaded = await window.api.loadSegments(videoPath)
      if (cancelled) return
      setSegments(loaded)
      if (loaded[0]) setSelectedId(loaded[0].id)
    })()

    return () => {
      cancelled = true
    }
  }, [videoPath])

  // 监听 video 时间与时长（mediaUrl 变化后 video 节点会重建）
  useEffect(() => {
    const video = videoRef.current
    if (!video || !mediaUrl) return

    const sync = () => {
      setCurrentTime(video.currentTime || 0)
      if (Number.isFinite(video.duration) && video.duration > 0) {
        setDuration(video.duration)
      }
    }

    sync()
    video.addEventListener('timeupdate', sync)
    video.addEventListener('loadedmetadata', sync)
    video.addEventListener('durationchange', sync)
    video.addEventListener('seeked', sync)
    return () => {
      video.removeEventListener('timeupdate', sync)
      video.removeEventListener('loadedmetadata', sync)
      video.removeEventListener('durationchange', sync)
      video.removeEventListener('seeked', sync)
    }
  }, [videoRef, videoPath, mediaUrl])

  const persist = useCallback(
    async (next: Segment[]) => {
      if (!videoPath) return
      await window.api.saveSegments(videoPath, next)
    },
    [videoPath],
  )

  const updateSegments = useCallback(
    (updater: (prev: Segment[]) => Segment[]) => {
      setSegments((prev) => {
        const next = updater(prev)
        void persist(next)
        return next
      })
    },
    [persist],
  )

  const handleMarkIn = useCallback(() => {
    const t = videoRef.current?.currentTime ?? 0
    setMarkIn(t)
    onStatus(`入点 I = ${formatTime(t)}（再按 O 出点即可添加片段）`)
  }, [videoRef, onStatus])

  const handleMarkOut = useCallback(() => {
    const t = videoRef.current?.currentTime ?? 0
    if (markIn === null) {
      onStatus('请先设置入点 I')
      return
    }
    if (markIn >= t) {
      onStatus(`出点需晚于入点（当前入点 ${formatTime(markIn)}）`)
      return
    }

    const start = markIn
    const end = t
    const seg: Segment = {
      id: createSegmentId(),
      start,
      end,
      tag: null,
    }
    updateSegments((prev) =>
      [...prev, seg].sort((a, b) => a.start - b.start || a.end - b.end),
    )
    setSelectedId(seg.id)
    setMarkIn(null)
    onStatus(`已添加片段 ${formatTime(start)} → ${formatTime(end)}`)
  }, [videoRef, markIn, updateSegments, onStatus])

  const removeSelected = useCallback(() => {
    if (!selectedId) {
      onStatus('请先选择一个片段')
      return
    }
    updateSegments((prev) => prev.filter((s) => s.id !== selectedId))
    setSelectedId(null)
    onStatus('已删除片段')
  }, [selectedId, updateSegments, onStatus])

  const assignTag = useCallback(
    (tag: string) => {
      if (!selectedId) {
        onStatus('请先选择一个片段再打标签')
        return
      }
      updateSegments((prev) =>
        prev.map((s) => (s.id === selectedId ? { ...s, tag } : s)),
      )
      onStatus(`片段已标记为 [${tag}]`)
    },
    [selectedId, updateSegments, onStatus],
  )

  const clearSegmentTag = useCallback(() => {
    if (!selectedId) return
    updateSegments((prev) =>
      prev.map((s) => (s.id === selectedId ? { ...s, tag: null } : s)),
    )
    onStatus('已清除片段标签')
  }, [selectedId, updateSegments, onStatus])

  const seekTo = useCallback(
    (time: number) => {
      const video = videoRef.current
      if (!video) return
      video.currentTime = clamp(time, 0, duration || video.duration || time)
    },
    [videoRef, duration],
  )

  const seekFromClientX = (clientX: number) => {
    const el = timelineRef.current
    if (!el || duration <= 0) return
    const rect = el.getBoundingClientRect()
    const ratio = clamp((clientX - rect.left) / rect.width, 0, 1)
    seekTo(ratio * duration)
  }

  const handleTimelinePointerDown = (e: PointerEvent<HTMLDivElement>) => {
    dragging.current = true
    e.currentTarget.setPointerCapture(e.pointerId)
    seekFromClientX(e.clientX)
  }

  const handleTimelinePointerMove = (e: PointerEvent<HTMLDivElement>) => {
    if (!dragging.current) return
    seekFromClientX(e.clientX)
  }

  const handleTimelinePointerUp = (e: PointerEvent<HTMLDivElement>) => {
    dragging.current = false
    try {
      e.currentTarget.releasePointerCapture(e.pointerId)
    } catch {
      /* ignore */
    }
  }

  // 快捷键
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.isContentEditable ||
          target.tagName === 'SELECT')
      ) {
        return
      }
      if (!videoPath || !videoRef.current) return

      const video = videoRef.current
      const key = e.key.toLowerCase()
      const now = video.currentTime || 0

      if (key === 'i') {
        e.preventDefault()
        handleMarkIn()
      } else if (key === 'o') {
        e.preventDefault()
        handleMarkOut()
      } else if (key === 'delete' || key === 'backspace') {
        if (selectedId) {
          e.preventDefault()
          removeSelected()
        }
      } else if (key === ' ' || key === 'k') {
        e.preventDefault()
        if (video.paused) void video.play()
        else video.pause()
      } else if (key === 'arrowleft') {
        e.preventDefault()
        seekTo(now - (e.shiftKey ? 0.1 : 1))
      } else if (key === 'arrowright') {
        e.preventDefault()
        seekTo(now + (e.shiftKey ? 0.1 : 1))
      } else if (key === 'j') {
        e.preventDefault()
        seekTo(now - 5)
      } else if (key === 'l') {
        e.preventDefault()
        seekTo(now + 5)
      }
    }

    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [
    videoPath,
    videoRef,
    selectedId,
    handleMarkIn,
    handleMarkOut,
    removeSelected,
    seekTo,
  ])

  async function pickExportFolder() {
    const folder = await window.api.selectExportFolder()
    if (folder) {
      setExportFolder(folder)
      onStatus(`导出目录：${folder}`)
    }
  }

  async function exportShots() {
    if (!videoPath || !videoRef.current) {
      onStatus('请先选择视频')
      return
    }
    if (taggedCount === 0) {
      onStatus('请先为至少一个片段打上标签')
      return
    }

    let folder = exportFolder
    if (!folder) {
      folder = await window.api.selectExportFolder()
      if (!folder) return
      setExportFolder(folder)
    }

    const points = buildCapturePoints(segments, sampleMode, intervalSec)
    if (points.length === 0) {
      onStatus('没有可导出的截图点')
      return
    }

    const video = videoRef.current
    const wasPlaying = !video.paused
    video.pause()

    onBusy(true)
    const screenshots: Array<{
      segmentId: string
      tag: string
      time: number
      filename: string
      path: string
    }> = []
    try {
      for (let i = 0; i < points.length; i++) {
        const p = points[i]
        onStatus(`截图中 ${i + 1}/${points.length}：[${p.tag}] @ ${formatTime(p.time)}`)
        await seekVideo(video, p.time)
        // 给解码一点时间
        await new Promise((r) => setTimeout(r, 40))
        const base64 = captureFrame(video)
        const safeTag = sanitizeFilenamePart(p.tag)
        const name = `${safeTag}-${formatTimeForFilename(p.time)}.jpg`
        const result = await window.api.saveScreenshot({
          folder,
          filename: name,
          base64,
          tagSubfolder: byTagFolder ? safeTag : null,
        })
        if (!result.ok || !result.path) {
          onStatus(result.error ?? '保存截图失败')
          return
        }
        screenshots.push({
          segmentId: p.segmentId,
          tag: p.tag,
          time: p.time,
          filename: name,
          path: result.path,
        })
      }

      // 导出完成后，把详细段 JSON（含截图清单）写到视频同路径旁路文件
      const savedJson = await window.api.saveSegments(videoPath, segments, {
        exportedAt: new Date().toISOString(),
        exportFolder: folder,
        sampleMode,
        intervalSec,
        byTagFolder,
        screenshotCount: screenshots.length,
        screenshots,
      })
      onCollected?.(videoPath)
      onStatus(
        `已导出 ${screenshots.length} 张截图 → ${folder}；段 JSON → ${savedJson.path}`,
      )
    } catch (error) {
      onStatus(error instanceof Error ? error.message : '导出失败')
    } finally {
      onBusy(false)
      if (wasPlaying) void video.play()
    }
  }

  async function handleQuickAddTag(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = event.currentTarget
    const input = form.elements.namedItem('segNewTag') as HTMLInputElement
    const tag = input.value.trim()
    if (!tag) return
    if (/[\[\]]/.test(tag)) {
      onStatus('标签不能包含方括号 [ ]')
      return
    }
    let nextTags = presetTags
    if (!presetTags.includes(tag)) {
      nextTags = await window.api.saveTags([...presetTags, tag])
      onPresetTagsChange(nextTags)
    }
    assignTag(tag)
    input.value = ''
  }

  const playheadPct = duration > 0 ? (currentTime / duration) * 100 : 0
  const markInPct = markIn !== null && duration > 0 ? (markIn / duration) * 100 : null

  return (
    <div className="segment-panel">
      <div className="segment-panel-head">
        <div>
          <h3>片段分割 / 标注</h3>
          <span>
            I 入点 · O 出点（自动添加片段）· ←/→ 微调 · Space 播放 · 共{' '}
            {segments.length} 段（已打标 {taggedCount}）
          </span>
        </div>
        <div className="segment-head-actions">
          <button type="button" className="btn" disabled={!videoPath} onClick={handleMarkIn}>
            入点 I
          </button>
          <button
            type="button"
            className="btn primary"
            disabled={!videoPath}
            onClick={handleMarkOut}
          >
            出点 O
          </button>
          <button
            type="button"
            className="btn danger"
            disabled={!selectedId}
            onClick={removeSelected}
          >
            删除片段
          </button>
        </div>
      </div>

      <div className="mark-row">
        <span>
          入点：{markIn === null ? '—' : formatTime(markIn)}
        </span>
        <span>
          当前：{formatTime(currentTime)} / {formatTime(duration)}
        </span>
      </div>

      <div
        ref={timelineRef}
        className={`timeline ${videoPath ? '' : 'disabled'}`}
        onPointerDown={handleTimelinePointerDown}
        onPointerMove={handleTimelinePointerMove}
        onPointerUp={handleTimelinePointerUp}
        onPointerCancel={handleTimelinePointerUp}
      >
        <div className="timeline-track" />
        {segments.map((seg, idx) => {
          if (duration <= 0) return null
          const left = (seg.start / duration) * 100
          const width = ((seg.end - seg.start) / duration) * 100
          const color = SEGMENT_COLORS[idx % SEGMENT_COLORS.length]
          return (
            <button
              key={seg.id}
              type="button"
              className={
                seg.id === selectedId ? 'timeline-seg active' : 'timeline-seg'
              }
              style={{
                left: `${left}%`,
                width: `${Math.max(width, 0.4)}%`,
                background: color,
              }}
              title={`${formatTime(seg.start)} → ${formatTime(seg.end)}${seg.tag ? ` [${seg.tag}]` : ''}`}
              onClick={(e) => {
                e.stopPropagation()
                setSelectedId(seg.id)
                seekTo(seg.start)
              }}
            >
              {seg.tag ? `[${seg.tag}]` : ''}
            </button>
          )
        })}
        {markInPct !== null && (
          <div className="timeline-mark in" style={{ left: `${markInPct}%` }} />
        )}
        <div className="timeline-playhead" style={{ left: `${playheadPct}%` }} />
      </div>

      <div className="segment-body">
        <div className="segment-list-wrap">
          <div className="segment-list-head">片段列表</div>
          <ul className="segment-list">
            {segments.map((seg, idx) => (
              <li key={seg.id}>
                <button
                  type="button"
                  className={
                    seg.id === selectedId ? 'segment-item active' : 'segment-item'
                  }
                  onClick={() => {
                    setSelectedId(seg.id)
                    seekTo(seg.start)
                  }}
                >
                  <span
                    className="seg-dot"
                    style={{
                      background: SEGMENT_COLORS[idx % SEGMENT_COLORS.length],
                    }}
                  />
                  <span className="seg-range">
                    {formatTime(seg.start, false)} → {formatTime(seg.end, false)}
                  </span>
                  <span className={seg.tag ? 'seg-tag' : 'seg-tag muted'}>
                    {seg.tag ? `[${seg.tag}]` : '未打标'}
                  </span>
                </button>
              </li>
            ))}
            {segments.length === 0 && (
              <li className="empty">按 I 入点、再按 O 出点即可添加片段</li>
            )}
          </ul>
        </div>

        <div className="segment-tag-wrap">
          <div className="segment-list-head">
            为选中片段打标签
            {selected && (
              <button
                type="button"
                className="linkish"
                disabled={!selected.tag}
                onClick={clearSegmentTag}
              >
                清除
              </button>
            )}
          </div>
          <div className="tag-grid compact">
            {presetTags.map((tag) => (
              <button
                key={tag}
                type="button"
                className={
                  selected?.tag === tag ? 'tag-btn active' : 'tag-btn'
                }
                disabled={!selected}
                onClick={() => assignTag(tag)}
              >
                [{tag}]
              </button>
            ))}
          </div>
          <form className="add-tag compact" onSubmit={(e) => void handleQuickAddTag(e)}>
            <input
              name="segNewTag"
              placeholder="新标签并赋给当前片段"
              maxLength={32}
              disabled={!selected}
            />
            <button type="submit" className="btn primary" disabled={!selected}>
              赋标
            </button>
          </form>
        </div>

        <div className="export-wrap">
          <div className="segment-list-head">导出截图（YOLO）</div>
          <label className="export-field">
            <span>采样</span>
            <select
              value={sampleMode}
              onChange={(e) => setSampleMode(e.target.value as ExportSampleMode)}
            >
              <option value="middle">每段取中点</option>
              <option value="triple">每段起/中/止</option>
              <option value="interval">按间隔采样</option>
            </select>
          </label>
          {sampleMode === 'interval' && (
            <label className="export-field">
              <span>间隔(秒)</span>
              <input
                type="number"
                min={0.1}
                step={0.1}
                value={intervalSec}
                onChange={(e) =>
                  setIntervalSec(Math.max(0.1, Number(e.target.value) || 1))
                }
              />
            </label>
          )}
          <label className="export-check">
            <input
              type="checkbox"
              checked={byTagFolder}
              onChange={(e) => setByTagFolder(e.target.checked)}
            />
            按标签分子目录
          </label>
          <p className="export-hint">
            文件名：标签-时-分-秒-毫秒.jpg
            <br />
            导出时同步写入视频旁路 JSON（下次可直接加载）
            {exportFolder ? (
              <>
                <br />
                目录：{exportFolder}
              </>
            ) : null}
          </p>
          <div className="export-actions">
            <button type="button" className="btn" onClick={() => void pickExportFolder()}>
              选择目录
            </button>
            <button
              type="button"
              className="btn primary"
              disabled={busy || taggedCount === 0}
              onClick={() => void exportShots()}
            >
              导出截图
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}
