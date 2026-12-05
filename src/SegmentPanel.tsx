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
import type { ExportSampleMode, Segment, VideoFile } from './types'
import {
  buildCapturePoints,
  captureFrame,
  clamp,
  createSegmentId,
  formatTime,
  formatExportStamp,
  formatTimeForFilename,
  sanitizeFilenamePart,
  seekVideo,
} from './utils'

type Props = {
  videoPath: string | null
  mediaUrl: string | null
  videoRef: RefObject<HTMLVideoElement | null>
  playlist: VideoFile[]
  /** 当前打开的文件夹，用于批量清除未导出模型标注 */
  folderPath?: string | null
  presetTags: string[]
  busy: boolean
  onBusy: (busy: boolean) => void
  onStatus: (msg: string) => void
  onPresetTagsChange: (tags: string[]) => void
  onCollected?: (videoPath: string) => void
  onUncollected?: (videoPath: string) => void
  /** 当前视频是否已导出过截图 */
  collected?: boolean
  /** 当前后台预分析目标，供列表显示 */
  onPrefetchTargetChange?: (path: string | null) => void
  /** 清除未导出模型标注后刷新列表 / 当前片段 */
  onListRefresh?: () => void
}

type ResizeDrag = {
  id: string
  edge: 'start' | 'end'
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

const MIN_SEG_DUR = 0.05

export default function SegmentPanel({
  videoPath,
  mediaUrl,
  videoRef,
  playlist,
  folderPath = null,
  presetTags,
  busy,
  onBusy,
  onStatus,
  onPresetTagsChange,
  onCollected,
  onUncollected,
  collected = false,
  onPrefetchTargetChange,
  onListRefresh,
}: Props) {
  const [segments, setSegments] = useState<Segment[]>([])
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [checkedIds, setCheckedIds] = useState<string[]>([])
  const [markIn, setMarkIn] = useState<number | null>(null)
  const lastClickedIndexRef = useRef<number | null>(null)
  const [duration, setDuration] = useState(0)
  const [currentTime, setCurrentTime] = useState(0)
  const [sampleMode, setSampleMode] = useState<ExportSampleMode>('interval')
  const [intervalSec, setIntervalSec] = useState(1)
  const [byTagFolder, setByTagFolder] = useState(true)
  const [exportFolder, setExportFolder] = useState<string | null>(null)
  const [modelPath, setModelPath] = useState<string | null>(null)
  const [analyzeInterval, setAnalyzeInterval] = useState(1)
  const [analyzeMinConf, setAnalyzeMinConf] = useState(0.35)
  const [analyzing, setAnalyzing] = useState(false)
  const [analyzeProgress, setAnalyzeProgress] = useState<{
    current: number
    total: number
    label?: string | null
  } | null>(null)
  const [prefetchInfo, setPrefetchInfo] = useState<{
    path: string
    name: string
    current: number
    total: number
  } | null>(null)

  const timelineRef = useRef<HTMLDivElement | null>(null)
  const seeking = useRef(false)
  const resizing = useRef<ResizeDrag | null>(null)
  const durationRef = useRef(0)
  const segmentsRef = useRef<Segment[]>([])
  const manualAnalyzingRef = useRef(false)
  const prefetchGenRef = useRef(0)
  const videoPathRef = useRef<string | null>(videoPath)

  useEffect(() => {
    durationRef.current = duration
  }, [duration])

  useEffect(() => {
    segmentsRef.current = segments
    setCheckedIds((prev) => {
      if (prev.length === 0) return prev
      const alive = new Set(segments.map((s) => s.id))
      const next = prev.filter((id) => alive.has(id))
      return next.length === prev.length ? prev : next
    })
  }, [segments])

  useEffect(() => {
    videoPathRef.current = videoPath
  }, [videoPath])

  const selected = useMemo(
    () => segments.find((s) => s.id === selectedId) ?? null,
    [segments, selectedId],
  )

  const checkedSet = useMemo(() => new Set(checkedIds), [checkedIds])

  const targetIds = useMemo(() => {
    if (checkedIds.length > 0) return checkedIds
    return selectedId ? [selectedId] : []
  }, [checkedIds, selectedId])

  const taggedCount = useMemo(
    () => segments.filter((s) => s.tag).length,
    [segments],
  )

  useEffect(() => {
    void (async () => {
      const settings = await window.api.getAnalyzeSettings()
      setModelPath(settings.modelPath)
      setAnalyzeInterval(settings.intervalSec)
      setAnalyzeMinConf(settings.minConf)
    })()
  }, [])

  /** 当前后台预分析任务（仅导出时触发、且只分析列表紧挨着的下一支） */
  const jobRef = useRef<{ path: string; gen: number } | null>(null)

  /** 只取列表里「紧挨着的下一支」；已采集/已有片段则不分析，也不再往下找 */
  const findImmediateNextForPrefetch = useCallback(
    async (fromPath: string | null): Promise<VideoFile | null> => {
      if (!fromPath || playlist.length === 0) return null
      const idx = playlist.findIndex((v) => v.path === fromPath)
      if (idx < 0 || idx + 1 >= playlist.length) return null
      const v = playlist[idx + 1]
      if (v.collected || (await window.api.isCollected(v.path))) return null
      const segs = await window.api.loadSegments(v.path)
      if (segs.length > 0) return null
      return v
    },
    [playlist],
  )

  const startPrefetchJob = useCallback(
    async (target: VideoFile, weights: string) => {
      if (manualAnalyzingRef.current) return
      if (jobRef.current?.path === target.path) return
      if (target.collected || (await window.api.isCollected(target.path))) {
        onStatus(`已采集，跳过预分析：${target.name}`)
        return
      }

      if (jobRef.current) {
        await window.api.cancelAnalyzeVideo()
        jobRef.current = null
      }

      const gen = ++prefetchGenRef.current
      jobRef.current = { path: target.path, gen }
      onPrefetchTargetChange?.(target.path)
      setPrefetchInfo({
        path: target.path,
        name: target.name,
        current: 0,
        total: 0,
      })

      const unsub = window.api.onAnalyzeProgress((p) => {
        if (jobRef.current?.gen !== gen) return
        setPrefetchInfo({
          path: target.path,
          name: target.name,
          current: p.current ?? 0,
          total: p.total ?? 0,
        })
        if (videoPathRef.current === target.path) {
          setAnalyzing(true)
          setAnalyzeProgress({
            current: p.current ?? 0,
            total: p.total ?? 0,
            label: p.label,
          })
        }
      })

      try {
        const result = await window.api.analyzeVideo({
          videoPath: target.path,
          modelPath: weights,
          intervalSec: analyzeInterval,
          minConf: analyzeMinConf,
        })
        if (jobRef.current?.gen !== gen) return
        if (!result.ok || !result.segments) {
          if (!manualAnalyzingRef.current) {
            const msg = result.error ?? `预分析失败：${target.name}`
            // 已采集跳过不刷成失败感
            if (!msg.includes('已导出采集')) {
              onStatus(msg)
            }
          }
          return
        }

        // 分析过程中若已被导出采集，不再写回旁路
        if (await window.api.isCollected(target.path)) {
          onStatus(`已采集，丢弃预分析结果：${target.name}`)
          return
        }

        const next = result.segments
          .map((s) => ({
            id: s.id || createSegmentId(),
            start: s.start,
            end: s.end,
            tag: s.tag,
            confidence: s.confidence,
          }))
          .sort((a, b) => a.start - b.start || a.end - b.end)

        await window.api.saveSegments(target.path, next)
        if (result.classNames?.length) {
          const tags = await window.api.getTags()
          onPresetTagsChange(tags)
        }
        if (videoPathRef.current === target.path) {
          setSegments(next)
          setSelectedId(next[0]?.id ?? null)
          setAnalyzing(false)
          setAnalyzeProgress(null)
          onBusy(false)
        }
        onStatus(`预分析完成：${target.name}（${next.length} 段）`)
        onListRefresh?.()
      } catch (error) {
        if (jobRef.current?.gen === gen && !manualAnalyzingRef.current) {
          onStatus(
            error instanceof Error
              ? error.message
              : `预分析失败：${target.name}`,
          )
        }
      } finally {
        unsub()
        if (jobRef.current?.gen === gen) {
          jobRef.current = null
          setPrefetchInfo(null)
          onPrefetchTargetChange?.(null)
          if (videoPathRef.current === target.path) {
            setAnalyzing(false)
            setAnalyzeProgress(null)
          }
        }
        // 故意不连环预分析更多视频：只提前一支
      }
    },
    [
      analyzeInterval,
      analyzeMinConf,
      onBusy,
      onListRefresh,
      onPrefetchTargetChange,
      onPresetTagsChange,
      onStatus,
    ],
  )

  const prefetchKickRef = useRef<(() => void) | null>(null)

  useEffect(() => {
    prefetchKickRef.current = () => {
      if (!modelPath || manualAnalyzingRef.current) return
      const current = videoPathRef.current
      if (!current) return

      // 正在预分析当前片：只同步 UI
      if (jobRef.current?.path === current) {
        onPrefetchTargetChange?.(current)
        setAnalyzing(true)
        return
      }

      void (async () => {
        const target = await findImmediateNextForPrefetch(current)
        if (!target || !modelPath) {
          if (!jobRef.current) {
            onPrefetchTargetChange?.(null)
            setPrefetchInfo(null)
          }
          return
        }
        if (jobRef.current?.path === target.path) {
          onPrefetchTargetChange?.(target.path)
          return
        }
        await startPrefetchJob(target, modelPath)
      })()
    }
  })

  // 切到正在预分析的片子时，接过进度显示
  useEffect(() => {
    if (!videoPath || !jobRef.current) return
    if (jobRef.current.path === videoPath) {
      setAnalyzing(true)
      onPrefetchTargetChange?.(videoPath)
    }
  }, [videoPath, onPrefetchTargetChange])

  useEffect(() => {
    setMarkIn(null)
    setSelectedId(null)
    setCheckedIds([])
    lastClickedIndexRef.current = null
    setCurrentTime(0)
    setDuration(0)
    setAnalyzeProgress(null)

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
    const ids = checkedIds.length > 0 ? checkedIds : selectedId ? [selectedId] : []
    if (ids.length === 0) {
      onStatus('请先选择或勾选片段')
      return
    }
    const idSet = new Set(ids)
    updateSegments((prev) => prev.filter((s) => !idSet.has(s.id)))
    setSelectedId((cur) => (cur && idSet.has(cur) ? null : cur))
    setCheckedIds([])
    onStatus(ids.length > 1 ? `已删除 ${ids.length} 个片段` : '已删除片段')
  }, [checkedIds, selectedId, updateSegments, onStatus])

  const assignTag = useCallback(
    (tag: string) => {
      const ids =
        checkedIds.length > 0 ? checkedIds : selectedId ? [selectedId] : []
      if (ids.length === 0) {
        onStatus('请先选择或勾选片段再打标签')
        return
      }
      const idSet = new Set(ids)
      updateSegments((prev) =>
        prev.map((s) => (idSet.has(s.id) ? { ...s, tag } : s)),
      )
      onStatus(
        ids.length > 1
          ? `已为 ${ids.length} 个片段标记 [${tag}]`
          : `片段已标记为 [${tag}]`,
      )
    },
    [checkedIds, selectedId, updateSegments, onStatus],
  )

  const clearSegmentTag = useCallback(() => {
    const ids =
      checkedIds.length > 0 ? checkedIds : selectedId ? [selectedId] : []
    if (ids.length === 0) return
    const idSet = new Set(ids)
    updateSegments((prev) =>
      prev.map((s) => (idSet.has(s.id) ? { ...s, tag: null } : s)),
    )
    onStatus(
      ids.length > 1 ? `已清除 ${ids.length} 个片段标签` : '已清除片段标签',
    )
  }, [checkedIds, selectedId, updateSegments, onStatus])

  const clearAllTags = useCallback(() => {
    if (segments.length === 0) {
      onStatus('当前没有片段')
      return
    }
    const hasTag = segments.some((s) => s.tag)
    if (!hasTag) {
      onStatus('当前片段均无标签')
      return
    }
    const ok = window.confirm('清空当前视频所有片段的标签？（不删除片段）')
    if (!ok) return
    updateSegments((prev) => prev.map((s) => ({ ...s, tag: null })))
    onStatus('已清空全部片段标签')
  }, [segments, updateSegments, onStatus])

  const toggleCheck = useCallback((id: string, index: number, shiftKey: boolean) => {
    setCheckedIds((prev) => {
      if (shiftKey && lastClickedIndexRef.current !== null) {
        const from = Math.min(lastClickedIndexRef.current, index)
        const to = Math.max(lastClickedIndexRef.current, index)
        const rangeIds = segmentsRef.current.slice(from, to + 1).map((s) => s.id)
        return [...new Set([...prev, ...rangeIds])]
      }
      if (prev.includes(id)) return prev.filter((x) => x !== id)
      return [...prev, id]
    })
    lastClickedIndexRef.current = index
  }, [])

  const selectAllSegments = useCallback(() => {
    setCheckedIds(segments.map((s) => s.id))
  }, [segments])

  const clearChecked = useCallback(() => {
    setCheckedIds([])
    lastClickedIndexRef.current = null
  }, [])

  const seekTo = useCallback(
    (time: number) => {
      const video = videoRef.current
      if (!video) return
      video.currentTime = clamp(time, 0, duration || video.duration || time)
    },
    [videoRef, duration],
  )

  const timeFromClientX = (clientX: number) => {
    const el = timelineRef.current
    const dur = durationRef.current
    if (!el || dur <= 0) return 0
    const rect = el.getBoundingClientRect()
    const ratio = clamp((clientX - rect.left) / rect.width, 0, 1)
    return ratio * dur
  }

  const applyResize = (clientX: number) => {
    const drag = resizing.current
    if (!drag) return
    const t = timeFromClientX(clientX)
    const dur = durationRef.current
    updateSegments((prev) =>
      prev.map((s) => {
        if (s.id !== drag.id) return s
        if (drag.edge === 'start') {
          const start = clamp(t, 0, s.end - MIN_SEG_DUR)
          return { ...s, start }
        }
        const end = clamp(t, s.start + MIN_SEG_DUR, dur || s.end)
        return { ...s, end }
      }),
    )
  }

  const handleTimelinePointerDown = (e: PointerEvent<HTMLDivElement>) => {
    if (resizing.current) return
    seeking.current = true
    e.currentTarget.setPointerCapture(e.pointerId)
    seekTo(timeFromClientX(e.clientX))
  }

  const handleTimelinePointerMove = (e: PointerEvent<HTMLDivElement>) => {
    if (resizing.current) {
      applyResize(e.clientX)
      return
    }
    if (!seeking.current) return
    seekTo(timeFromClientX(e.clientX))
  }

  const handleTimelinePointerUp = (e: PointerEvent<HTMLDivElement>) => {
    seeking.current = false
    if (resizing.current) {
      resizing.current = null
      onStatus('已调整片段边界')
    }
    try {
      e.currentTarget.releasePointerCapture(e.pointerId)
    } catch {
      /* ignore */
    }
  }

  const beginResize = (
    e: PointerEvent<HTMLSpanElement>,
    id: string,
    edge: 'start' | 'end',
  ) => {
    e.preventDefault()
    e.stopPropagation()
    resizing.current = { id, edge }
    setSelectedId(id)
    timelineRef.current?.setPointerCapture(e.pointerId)
  }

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

  async function pickModel() {
    const path = await window.api.selectModel()
    if (path) {
      setModelPath(path)
      onStatus(`已导入模型：${path}`)
    }
  }

  async function runAutoAnalyze() {
    if (!videoPath) {
      onStatus('请先选择视频')
      return
    }
    if (collected || (await window.api.isCollected(videoPath))) {
      onStatus('该视频已导出采集过，不再分析')
      return
    }
    let weights = modelPath
    if (!weights) {
      weights = await window.api.selectModel()
      if (!weights) return
      setModelPath(weights)
    }

    if (segmentsRef.current.length > 0) {
      const ok = window.confirm('当前视频已有片段，自动分析将覆盖它们。继续？')
      if (!ok) return
    }

    // 手动分析优先：打断预分析
    manualAnalyzingRef.current = true
    if (jobRef.current) {
      jobRef.current = null
      setPrefetchInfo(null)
      onPrefetchTargetChange?.(null)
    }

    videoRef.current?.pause()
    setAnalyzing(true)
    onBusy(true)
    setAnalyzeProgress({ current: 0, total: 0 })
    onStatus('正在自动分析…')

    const unsub = window.api.onAnalyzeProgress((p) => {
      setAnalyzeProgress({
        current: p.current ?? 0,
        total: p.total ?? 0,
        label: p.label,
      })
      if (p.total) {
        onStatus(
          `分析中 ${p.current}/${p.total}` +
            (p.label ? ` → [${p.label}]` : '') +
            (typeof p.conf === 'number' ? ` ${Math.round(p.conf * 100)}%` : ''),
        )
      }
    })

    try {
      await window.api.setAnalyzeSettings({
        intervalSec: analyzeInterval,
        minConf: analyzeMinConf,
      })
      const result = await window.api.analyzeVideo({
        videoPath,
        modelPath: weights,
        intervalSec: analyzeInterval,
        minConf: analyzeMinConf,
      })
      if (!result.ok || !result.segments) {
        onStatus(result.error ?? '自动分析失败')
        return
      }

      const next = result.segments
        .map((s) => ({
          id: s.id || createSegmentId(),
          start: s.start,
          end: s.end,
          tag: s.tag,
          confidence: s.confidence,
        }))
        .sort((a, b) => a.start - b.start || a.end - b.end)

      setSegments(next)
      await window.api.saveSegments(videoPath, next)
      setSelectedId(next[0]?.id ?? null)

      const tags = await window.api.getTags()
      onPresetTagsChange(tags)

      onStatus(`自动分析完成：${next.length} 段（可拖拽首尾调整，再改标签）`)
    } catch (error) {
      onStatus(error instanceof Error ? error.message : '自动分析失败')
    } finally {
      unsub()
      manualAnalyzingRef.current = false
      setAnalyzing(false)
      setAnalyzeProgress(null)
      onBusy(false)
    }
  }

  async function cancelAnalyze() {
    await window.api.cancelAnalyzeVideo()
    manualAnalyzingRef.current = false
    jobRef.current = null
    setPrefetchInfo(null)
    onPrefetchTargetChange?.(null)
    setAnalyzing(false)
    setAnalyzeProgress(null)
    onBusy(false)
    onStatus('已取消分析')
  }

  async function pickExportFolder() {
    const folder = await window.api.selectExportFolder()
    if (folder) {
      setExportFolder(folder)
      onStatus(`导出目录：${folder}`)
    }
  }

  async function undoExport() {
    if (!videoPath) {
      onStatus('请先选择视频')
      return
    }
    const ok = window.confirm(
      '将删除该视频上次导出记录中的截图文件，并取消「已采集」标记。片段标注会保留。继续？',
    )
    if (!ok) return

    onBusy(true)
    try {
      const result = await window.api.undoExportScreenshots(videoPath)
      if (!result.ok) {
        onStatus(result.error ?? '撤销导出失败')
        return
      }
      onUncollected?.(videoPath)
      const missingNote =
        result.missing && result.missing > 0
          ? `，${result.missing} 个文件已不存在`
          : ''
      onStatus(
        `已撤销导出：删除 ${result.deleted ?? 0} 张截图${missingNote}`,
      )
    } catch (error) {
      onStatus(error instanceof Error ? error.message : '撤销导出失败')
    } finally {
      onBusy(false)
    }
  }

  /** 导出当前片时：只预分析列表紧挨着的下一支（有模型才动） */
  function kickPrefetchNextOnly() {
    if (!modelPath || manualAnalyzingRef.current) return
    queueMicrotask(() => prefetchKickRef.current?.())
  }

  async function clearUnexportedModelLabels() {
    if (!folderPath) {
      onStatus('请先打开文件夹')
      return
    }
    const ok = window.confirm(
      '清除所有「未导出截图」视频的自动识别片段标注？\n已采集（已导出）视频不动；清除后可再用新模型重新分析。',
    )
    if (!ok) return
    onBusy(true)
    try {
      const result = await window.api.clearUnexportedModelLabels(folderPath)
      if (!result.ok) {
        onStatus(result.error ?? '清除失败')
        return
      }
      // 当前片若被清掉，刷新本地片段
      if (videoPath) {
        const segs = await window.api.loadSegments(videoPath)
        setSegments(
          segs.map((s) => ({
            id: s.id,
            start: s.start,
            end: s.end,
            tag: s.tag,
            confidence: s.confidence,
          })),
        )
        setSelectedId(segs[0]?.id ?? null)
      }
      onListRefresh?.()
      onStatus(`已清除 ${result.cleared} 个未导出视频的自动标注（跳过 ${result.skipped}）`)
    } catch (error) {
      onStatus(error instanceof Error ? error.message : '清除失败')
    } finally {
      onBusy(false)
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
    video.pause()

    // 导出当前这一支时，只提前分析列表里下面最近一支未导出视频（不批量导出/不连环）
    if (modelPath) {
      kickPrefetchNextOnly()
    }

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
        await new Promise((r) => setTimeout(r, 40))
        const base64 = captureFrame(video)
        const safeTag = sanitizeFilenamePart(p.tag)
        // 片内时间 + 导出墙钟，避免不同视频/重复导出互相覆盖
        const name = `${safeTag}-${formatTimeForFilename(p.time)}-${formatExportStamp()}.jpg`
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
      // 导出后会切到下一支未采集，不在旧 video 上 resume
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
  const modelName = modelPath ? modelPath.split(/[/\\]/).pop() : null

  return (
    <div className="segment-panel">
      <div className="segment-panel-head">
        <div>
          <h3>片段分割 / 标注</h3>
          <span>
            I/O 手动切段 · 拖拽段首尾改跨度 · 点标签改名 · 或导入模型自动分析 · 共{' '}
            {segments.length} 段（已打标 {taggedCount}）
          </span>
        </div>
        <div className="segment-head-actions">
          <button type="button" className="btn" disabled={!videoPath || analyzing} onClick={handleMarkIn}>
            入点 I
          </button>
          <button
            type="button"
            className="btn primary"
            disabled={!videoPath || analyzing}
            onClick={handleMarkOut}
          >
            出点 O
          </button>
          <button
            type="button"
            className="btn danger"
            disabled={targetIds.length === 0 || analyzing}
            onClick={removeSelected}
          >
            {checkedIds.length > 1 ? `删除勾选(${checkedIds.length})` : '删除片段'}
          </button>
          <button
            type="button"
            className="btn"
            disabled={taggedCount === 0 || analyzing}
            onClick={clearAllTags}
            title="清空当前视频所有片段标签，不删除片段"
          >
            清空全部标签
          </button>
        </div>
      </div>

      <div className="analyze-bar">
        <button
          type="button"
          className="btn"
          disabled={analyzing}
          title={analyzing ? '分析进行中，稍后再换模型' : '选择 YOLO-cls 权重 .pt'}
          onClick={() => void pickModel()}
        >
          导入模型
        </button>
        <label className="export-field inline">
          <span>间隔</span>
          <input
            type="number"
            min={0.2}
            step={0.2}
            value={analyzeInterval}
            disabled={analyzing}
            onChange={(e) =>
              setAnalyzeInterval(Math.max(0.2, Number(e.target.value) || 1))
            }
          />
        </label>
        <label className="export-field inline">
          <span>置信度</span>
          <input
            type="number"
            min={0}
            max={1}
            step={0.05}
            value={analyzeMinConf}
            disabled={analyzing}
            onChange={(e) =>
              setAnalyzeMinConf(
                clamp(Number(e.target.value) || 0.35, 0, 1),
              )
            }
          />
        </label>
        {!analyzing ? (
          <button
            type="button"
            className="btn primary"
            disabled={!videoPath || busy || collected}
            title={collected ? '已采集视频不再分析' : undefined}
            onClick={() => void runAutoAnalyze()}
          >
            分析当前
          </button>
        ) : (
          <button type="button" className="btn danger" onClick={() => void cancelAnalyze()}>
            取消分析
          </button>
        )}
        <button
          type="button"
          className="btn danger"
          disabled={busy || analyzing || !folderPath}
          title="清除所有未导出视频的模型自动标注；已采集不动"
          onClick={() => void clearUnexportedModelLabels()}
        >
          清除未导出自动标注
        </button>
        <span className="analyze-meta">
          {modelName ? `模型：${modelName}` : '未导入模型'}
          {analyzeProgress && analyzeProgress.total > 0
            ? ` · 当前 ${analyzeProgress.current}/${analyzeProgress.total}`
            : ''}
          {prefetchInfo
            ? ` · 预分析「${prefetchInfo.name}」${
                prefetchInfo.total > 0
                  ? ` ${prefetchInfo.current}/${prefetchInfo.total}`
                  : ''
              }`
            : ''}
        </span>
      </div>

      <div className="mark-row">
        <span>
          入点：{markIn === null ? '—' : formatTime(markIn)}
        </span>
        <span>
          当前：{formatTime(currentTime)} / {formatTime(duration)}
        </span>
        {selected && (
          <span>
            选中：{formatTime(selected.start)} → {formatTime(selected.end)}
            {selected.tag ? ` [${selected.tag}]` : ''}
            {typeof selected.confidence === 'number'
              ? ` · ${Math.round(selected.confidence * 100)}%`
              : ''}
          </span>
        )}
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
            <div
              key={seg.id}
              role="button"
              tabIndex={0}
              className={
                seg.id === selectedId ? 'timeline-seg active' : 'timeline-seg'
              }
              style={{
                left: `${left}%`,
                width: `${Math.max(width, 0.4)}%`,
                background: color,
              }}
              title={`${formatTime(seg.start)} → ${formatTime(seg.end)}${seg.tag ? ` [${seg.tag}]` : ''}（拖拽两端调整）`}
              onPointerDown={(e) => {
                e.stopPropagation()
              }}
              onClick={(e) => {
                e.stopPropagation()
                setSelectedId(seg.id)
                seekTo(seg.start)
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  setSelectedId(seg.id)
                  seekTo(seg.start)
                }
              }}
            >
              <span
                className="seg-handle start"
                onPointerDown={(e) => beginResize(e, seg.id, 'start')}
              />
              <span className="seg-label">{seg.tag ? `[${seg.tag}]` : ''}</span>
              <span
                className="seg-handle end"
                onPointerDown={(e) => beginResize(e, seg.id, 'end')}
              />
            </div>
          )
        })}
        {markInPct !== null && (
          <div className="timeline-mark in" style={{ left: `${markInPct}%` }} />
        )}
        <div className="timeline-playhead" style={{ left: `${playheadPct}%` }} />
      </div>

      <div className="segment-body">
        <div className="segment-list-wrap">
          <div className="segment-list-head">
            <span>
              片段列表
              {checkedIds.length > 0 ? ` · 已勾选 ${checkedIds.length}` : ''}
            </span>
            <span className="seg-list-actions">
              <button
                type="button"
                className="linkish"
                disabled={segments.length === 0}
                onClick={selectAllSegments}
              >
                全选
              </button>
              <button
                type="button"
                className="linkish"
                disabled={checkedIds.length === 0}
                onClick={clearChecked}
              >
                取消勾选
              </button>
            </span>
          </div>
          <ul className="segment-list">
            {segments.map((seg, idx) => {
              const checked = checkedSet.has(seg.id)
              return (
                <li key={seg.id}>
                  <div
                    className={
                      seg.id === selectedId
                        ? 'segment-item active'
                        : checked
                          ? 'segment-item checked'
                          : 'segment-item'
                    }
                  >
                    <input
                      type="checkbox"
                      className="seg-check"
                      checked={checked}
                      onChange={() => undefined}
                      onClick={(e) => {
                        e.stopPropagation()
                        toggleCheck(seg.id, idx, e.shiftKey)
                      }}
                      title="勾选；Shift+点击可连选"
                    />
                    <button
                      type="button"
                      className="segment-item-main"
                      onClick={(e) => {
                        setSelectedId(seg.id)
                        seekTo(seg.start)
                        if (e.metaKey || e.ctrlKey) {
                          toggleCheck(seg.id, idx, false)
                        }
                      }}
                    >
                      <span
                        className="seg-dot"
                        style={{
                          background:
                            SEGMENT_COLORS[idx % SEGMENT_COLORS.length],
                        }}
                      />
                      <span className="seg-range">
                        {formatTime(seg.start, false)} →{' '}
                        {formatTime(seg.end, false)}
                      </span>
                      <span className={seg.tag ? 'seg-tag' : 'seg-tag muted'}>
                        {seg.tag ? `[${seg.tag}]` : '未打标'}
                      </span>
                    </button>
                  </div>
                </li>
              )
            })}
            {segments.length === 0 && (
              <li className="empty">自动分析，或按 I / O 手动添加片段</li>
            )}
          </ul>
        </div>

        <div className="segment-tag-wrap">
          <div className="segment-list-head">
            {checkedIds.length > 0
              ? `批量标签（${checkedIds.length}）`
              : '修改选中片段标签'}
            {targetIds.length > 0 && (
              <button
                type="button"
                className="linkish"
                onClick={clearSegmentTag}
              >
                清除标签
              </button>
            )}
          </div>
          {targetIds.length > 0 && (
            <label className="export-field">
              <span>标签</span>
              <select
                value={
                  checkedIds.length > 1
                    ? ''
                    : (selected?.tag ?? '')
                }
                onChange={(e) => {
                  const v = e.target.value
                  if (!v) clearSegmentTag()
                  else assignTag(v)
                }}
              >
                <option value="">
                  {checkedIds.length > 1 ? '选择统一标签…' : '未打标'}
                </option>
                {presetTags.map((tag) => (
                  <option key={tag} value={tag}>
                    {tag}
                  </option>
                ))}
              </select>
            </label>
          )}
          <div className="tag-grid compact">
            {presetTags.map((tag) => (
              <button
                key={tag}
                type="button"
                className={
                  checkedIds.length === 0 && selected?.tag === tag
                    ? 'tag-btn active'
                    : 'tag-btn'
                }
                disabled={targetIds.length === 0}
                onClick={() => assignTag(tag)}
              >
                [{tag}]
              </button>
            ))}
          </div>
          <form className="add-tag compact" onSubmit={(e) => void handleQuickAddTag(e)}>
            <input
              name="segNewTag"
              placeholder={
                checkedIds.length > 1
                  ? '新标签并批量赋给勾选片段'
                  : '新标签并赋给当前片段'
              }
              maxLength={32}
              disabled={targetIds.length === 0}
            />
            <button
              type="submit"
              className="btn primary"
              disabled={targetIds.length === 0}
            >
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
            文件名：标签-片内时间-导出日期时间.jpg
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
              disabled={busy || taggedCount === 0 || analyzing}
              onClick={() => void exportShots()}
            >
              导出截图
            </button>
          </div>
          <button
            type="button"
            className="btn danger undo-export-btn"
            disabled={busy || analyzing || !collected}
            title="按旁路 JSON 中的上次导出清单删除截图文件"
            onClick={() => void undoExport()}
          >
            撤销已导出截图
          </button>
        </div>
      </div>
    </div>
  )
}
