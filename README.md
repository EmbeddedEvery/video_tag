# 视频标签配置系统

打开文件夹后快速浏览视频，支持文件名标签与类 LosslessCut 的多段分割标注，并导出截图作为 YOLO 训练数据。

## 快速开始

```bash
npm install
npm run dev
```

## 功能

### 文件级标签
- 浏览文件夹中的视频，支持快速预览
- 预设标签管理，一键为文件名添加 `[标签]` 前缀
- 标签预设保存在应用本地存储中

### 片段分割与段标签（类似 LosslessCut）
- 用 **I** 入点、**O** 出点自动添加片段，支持多段
- 时间轴可视化片段；点击片段可跳转
- 为每个片段指定标签（复用预设标签，也可临时新增）
- 片段数据自动保存为视频旁路文件：`原视频.mp4.segments.json`（与视频同目录，下次打开自动加载）
- 导出截图时同步写入更详细的段 JSON（含采样参数与每张截图路径）
- 快捷键：`Space/K` 播放暂停，`←/→` 微调（Shift 精细），`J/L` 快退/快进 5s，`Delete` 删段

### 导出 YOLO 训练截图
- 仅为已打标签的片段导出 JPEG 截图
- 文件名格式：`标签-时-分-秒-毫秒.jpg`（例：`阳光-00-01-23-450.jpg`）
- 可选按标签分子目录（便于分类数据集）
- 采样模式：每段中点 / 起中止三点 / 按间隔均匀采样

## 技术栈

React 19 / Electron 35 / Vite 6 / TypeScript / vite-plugin-electron

## 项目结构

```
video_tag/
  electron/     Electron 主进程
  src/          React UI（含 SegmentPanel）
  scripts/      Electron 安装修复脚本
  index.html
  package.json
  vite.config.ts
```

## 许可证

MIT
