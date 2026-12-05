# 视频标签配置系统

打开文件夹后快速浏览视频，支持文件名标签、多段分割标注、YOLO-cls 自动分段辅助，并导出截图作为训练数据。

## 快速开始

```bash
npm install
npm run dev
```

自动分析依赖同级目录的 `yolo_train_model`（含 `.venv` 与 ultralytics）：

```
video_pre_reco_jav/
  video_tag/
  yolo_train_model/          # 需已 pip install -r requirements.txt
    .venv/
    scripts/auto_segment_video.py
    runs/classify/.../best.pt
```

## 功能

### 文件级标签
- 浏览文件夹中的视频，支持快速预览
- 预设标签管理，一键为文件名添加 `[标签]` 前缀
- 已采集（导出过截图）的视频标题显示为灰色

### 片段分割与段标签
- **I** 入点、**O** 出点自动添加片段
- 时间轴上 **拖拽段首/尾** 调整跨度
- 选中段后用下拉框或预设按钮 **修改标签**
- 片段旁路：`原视频.mp4.segments.json`

### YOLO-cls 自动分析（辅助标注）
1. 点击 **导入模型**，选择训练好的 `best.pt`
2. 设置抽帧间隔（默认 1s）与最低置信度
3. **分析当前**：立即分析本片
4. **导出截图**时：自动预分析列表里**紧挨着的下一支**（已采集/已有片段则跳过；不往下连环）
5. **清除未导出自动标注**：一键清空所有未导出视频的模型片段（已采集不动）
6. 人工改边界/标签后，再导出截图

### 导出 YOLO 训练截图
- 一次只导出当前视频；同时最多只预分析下一支
- 仅为已打标签的片段导出 JPEG
- 文件名：`标签-片内时间-导出日期时间.jpg`（含墙钟，避免覆盖）
- 默认按 1s 间隔采样；可选按标签分子目录

## 快捷键

`I` / `O` 入出点 · `Space/K` 播放 · `←/→` 微调 · `J/L` ±5s · `Delete` 删段

## 技术栈

React 19 / Electron 35 / Vite 6 / TypeScript；自动分析通过子进程调用 Ultralytics YOLO-cls。

## 许可证

MIT
