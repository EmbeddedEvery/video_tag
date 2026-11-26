import { FormEvent, useEffect, useMemo, useRef, useState } from 'react'
import './App.css'

type VideoFile = {
  name: string
  path: string
  tags: string[]
}

export default function App() {
  const [folder, setFolder] = useState<string | null>(null)
  const [videos, setVideos] = useState<VideoFile[]>([])
  const [selectedPath, setSelectedPath] = useState<string | null>(null)
  const [mediaUrl, setMediaUrl] = useState<string | null>(null)
  const [presetTags, setPresetTags] = useState<string[]>([])
  const [newTag, setNewTag] = useState('')
  const [status, setStatus] = useState('')
  const [busy, setBusy] = useState(false)
  const [filter, setFilter] = useState('')
  const [managingTags, setManagingTags] = useState(false)
  const selectedItemRef = useRef<HTMLLIElement | null>(null)

  const selected = useMemo(
    () => videos.find((v) => v.path === selectedPath) ?? null,
    [videos, selectedPath],
  )

  const filteredVideos = useMemo(() => {
    const q = filter.trim().toLowerCase()
    if (!q) return videos
    return videos.filter(
      (v) =>
        v.name.toLowerCase().includes(q) ||
        v.tags.some((t) => t.toLowerCase().includes(q)),
    )
  }, [videos, filter])

  useEffect(() => {
    void (async () => {
      const tags = await window.api.getTags()
      setPresetTags(tags)

      const last = await window.api.getLastFolder()
      if (last) await openFolder(last, false)
    })()
  }, [])

  useEffect(() => {
    void (async () => {
      if (!selectedPath) {
        setMediaUrl(null)
        return
      }
      const url = await window.api.toFileUrl(selectedPath)
      setMediaUrl(url)
    })()
  }, [selectedPath])

  useEffect(() => {
    if (!selectedPath || !selectedItemRef.current) return
    selectedItemRef.current.scrollIntoView({
      block: 'start',
      behavior: 'smooth',
    })
  }, [selectedPath])

  async function openFolder(path?: string | null, pick = true) {
    setBusy(true)
    setStatus('')
    try {
      const folderPath = pick
        ? await window.api.selectFolder()
        : path ?? null
      if (!folderPath) return

      const list = await window.api.listVideos(folderPath)
      await window.api.setLastFolder(folderPath)
      setFolder(folderPath)
      setVideos(list)
      setSelectedPath(list[0]?.path ?? null)
      setStatus(`已加载 ${list.length} 个视频`)
    } catch (error) {
      setStatus(error instanceof Error ? error.message : '打开文件夹失败')
    } finally {
      setBusy(false)
    }
  }

  async function refreshList(keepPath?: string) {
    if (!folder) return
    const list = await window.api.listVideos(folder)
    setVideos(list)
    const prefer = keepPath ?? selectedPath
    if (prefer && list.some((v) => v.path === prefer)) {
      setSelectedPath(prefer)
    } else {
      setSelectedPath(list[0]?.path ?? null)
    }
  }

  async function applyTag(tag: string) {
    if (!selected) {
      setStatus('请先选择一个视频')
      return
    }
    setBusy(true)
    try {
      const result = await window.api.applyTag(selected.path, tag)
      if (!result.ok || !result.file) {
        setStatus(result.error ?? '打标失败')
        return
      }
      setVideos((prev) =>
        prev.map((v) => (v.path === selected.path ? result.file! : v)),
      )
      setSelectedPath(result.file.path)
      if (result.tags) setPresetTags(result.tags)
      setStatus(`已添加标签 [${tag}]`)
    } finally {
      setBusy(false)
    }
  }

  async function removeTag(tag: string) {
    if (!selected) return
    setBusy(true)
    try {
      const result = await window.api.removeTag(selected.path, tag)
      if (!result.ok || !result.file) {
        setStatus(result.error ?? '移除标签失败')
        return
      }
      setVideos((prev) =>
        prev.map((v) => (v.path === selected.path ? result.file! : v)),
      )
      setSelectedPath(result.file.path)
      setStatus(`已移除标签 [${tag}]`)
    } finally {
      setBusy(false)
    }
  }

  async function handleAddTag(event: FormEvent) {
    event.preventDefault()
    const tag = newTag.trim()
    if (!tag) return
    if (/[\[\]]/.test(tag)) {
      setStatus('标签不能包含方括号 [ ]')
      return
    }
    if (presetTags.includes(tag)) {
      setStatus('该标签已存在')
      setNewTag('')
      return
    }

    const next = await window.api.saveTags([...presetTags, tag])
    setPresetTags(next)
    setNewTag('')
    setStatus(`已保存预设标签 [${tag}]`)
  }

  async function deletePresetTag(tag: string) {
    const next = await window.api.saveTags(presetTags.filter((t) => t !== tag))
    setPresetTags(next)
    setStatus(`已删除预设标签 [${tag}]`)
  }

  async function trashSelectedVideo() {
    if (!selected) {
      setStatus('请先选择一个视频')
      return
    }
    const ok = window.confirm(`将「${selected.name}」移到废纸篓？`)
    if (!ok) return

    setBusy(true)
    try {
      const index = filteredVideos.findIndex((v) => v.path === selected.path)
      const result = await window.api.trashVideo(selected.path)
      if (!result.ok) {
        setStatus(result.error ?? '移到废纸篓失败')
        return
      }

      const nextVideos = videos.filter((v) => v.path !== selected.path)
      setVideos(nextVideos)

      const nextFiltered = filteredVideos.filter((v) => v.path !== selected.path)
      const nextSelected =
        nextFiltered[index]?.path ??
        nextFiltered[index - 1]?.path ??
        nextVideos[0]?.path ??
        null
      setSelectedPath(nextSelected)
      setStatus(`已移到废纸篓：${selected.name}`)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="app">
      <header className="topbar">
        <div className="brand">
          <span className="brand-mark" />
          <div>
            <h1>视频标签配置系统</h1>
            <p>{folder ?? '选择一个文件夹开始浏览并打标'}</p>
          </div>
        </div>
        <div className="top-actions">
          <button
            type="button"
            className="btn primary"
            disabled={busy}
            onClick={() => void openFolder()}
          >
            打开文件夹
          </button>
          <button
            type="button"
            className="btn"
            disabled={busy || !folder}
            onClick={() => void refreshList()}
          >
            刷新列表
          </button>
        </div>
      </header>

      <main className="layout">
        <aside className="sidebar">
          <div className="sidebar-head">
            <h2>视频列表</h2>
            <span>{filteredVideos.length}</span>
          </div>
          <input
            className="search"
            placeholder="筛选文件名或标签…"
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
          />
          <ul className="video-list">
            {filteredVideos.map((video) => (
              <li
                key={video.path}
                ref={video.path === selectedPath ? selectedItemRef : null}
              >
                <button
                  type="button"
                  className={
                    video.path === selectedPath
                      ? 'video-item active'
                      : 'video-item'
                  }
                  onClick={() => setSelectedPath(video.path)}
                >
                  <span className="video-name">{video.name}</span>
                  {video.tags.length > 0 && (
                    <span className="video-tags">
                      {video.tags.map((t) => `[${t}]`).join('')}
                    </span>
                  )}
                </button>
              </li>
            ))}
            {filteredVideos.length === 0 && (
              <li className="empty">暂无视频文件</li>
            )}
          </ul>
        </aside>

        <section className="stage">
          <div className="player-wrap">
            {mediaUrl && selected ? (
              <video
                key={mediaUrl}
                src={mediaUrl}
                controls
                autoPlay
                preload="auto"
                playsInline
              />
            ) : (
              <div className="player-placeholder">打开文件夹并选择视频</div>
            )}
          </div>

          <div className="meta">
            <div>
              <h2>{selected?.name ?? '未选择视频'}</h2>
              {selected && (
                <div className="current-tags">
                  {selected.tags.length === 0 ? (
                    <span className="muted">尚无标签</span>
                  ) : (
                    selected.tags.map((tag) => (
                      <button
                        key={tag}
                        type="button"
                        className="chip on"
                        title="点击移除该标签"
                        disabled={busy}
                        onClick={() => void removeTag(tag)}
                      >
                        [{tag}] ×
                      </button>
                    ))
                  )}
                </div>
              )}
            </div>
            <div className="meta-actions">
              <button
                type="button"
                className="btn danger"
                disabled={busy || !selected}
                onClick={() => void trashSelectedVideo()}
              >
                删除视频
              </button>
              <p className="status">{status}</p>
            </div>
          </div>

          <div className="tag-panel">
            <div className="tag-panel-head">
              <div className="tag-panel-title">
                <h3>预设标签</h3>
                <span>
                  {managingTags
                    ? '管理模式：可删除预设'
                    : '按使用频率排序，点击打到文件名前'}
                </span>
              </div>
              <button
                type="button"
                className={managingTags ? 'btn primary' : 'btn'}
                onClick={() => setManagingTags((v) => !v)}
              >
                {managingTags ? '完成' : '管理'}
              </button>
            </div>

            <div className={managingTags ? 'tag-grid managing' : 'tag-grid'}>
              {presetTags.map((tag) => {
                const active = selected?.tags.includes(tag)
                return (
                  <div key={tag} className="tag-cell">
                    <button
                      type="button"
                      className={active ? 'tag-btn active' : 'tag-btn'}
                      disabled={busy || !selected || managingTags}
                      onClick={() => void applyTag(tag)}
                    >
                      [{tag}]
                    </button>
                    {managingTags && (
                      <button
                        type="button"
                        className="tag-delete"
                        title="删除预设"
                        onClick={() => void deletePresetTag(tag)}
                      >
                        ×
                      </button>
                    )}
                  </div>
                )
              })}
            </div>

            <form className="add-tag" onSubmit={(e) => void handleAddTag(e)}>
              <input
                value={newTag}
                onChange={(e) => setNewTag(e.target.value)}
                placeholder="新增标签，例如：阳光"
                maxLength={32}
              />
              <button type="submit" className="btn primary" disabled={!newTag.trim()}>
                添加并保存
              </button>
            </form>
          </div>
        </section>
      </main>
    </div>
  )
}
