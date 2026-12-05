export type VideoFile = {
  name: string
  path: string
  tags: string[]
  /** 已导出截图采集过 */
  collected?: boolean
}

export type Segment = {
  id: string
  start: number
  end: number
  tag: string | null
  confidence?: number
}

export type ExportSampleMode = 'middle' | 'interval' | 'triple'

export type ExportOptions = {
  folder: string
  sampleMode: ExportSampleMode
  /** 均匀采样间隔（秒），仅 interval 模式 */
  intervalSec: number
  /** 是否按标签分子目录（便于 YOLO 分类数据集） */
  byTagFolder: boolean
}

export type CapturePoint = {
  segmentId: string
  tag: string
  time: number
}
