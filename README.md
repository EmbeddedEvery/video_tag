# 视频标签配置系统

打开文件夹后快速浏览视频，点击预设标签将 `[标签]` 前置到文件名。

## 快速开始

```bash
npm install
npm run dev
```

## 功能

- 浏览文件夹中的视频，支持快速预览
- 预设标签管理，一键为文件名添加 `[标签]` 前缀
- 标签预设保存在应用本地存储中
- 基于 Electron + React + Vite + TypeScript

## 技术栈

React 19 / Electron 35 / Vite 6 / TypeScript / vite-plugin-electron

## 项目结构

```
video-tagger/
  electron/     Electron 主进程
  src/          React UI
  scripts/      Electron 安装修复脚本
  index.html
  package.json
  vite.config.ts
```

## 许可证

MIT
