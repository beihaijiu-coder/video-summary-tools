# 视频总结工具

这个仓库包含两个本地网页：

- `/`：AI 视频总结。支持 YouTube、B站、BibiGPT 链接字幕总结，也支持本地视频视觉化分析。
- `/charge`：B站 UP 主充电排行榜原型。支持日榜、周榜、月榜、分类筛选、UP 主搜索、分析侧栏和 CSV 导出。

## 启动

```bash
npm install
cp .env.example .env
npm run dev
```

打开：

```text
http://localhost:5173
http://localhost:5173/charge
```

## 环境变量

真实 API Key 只放在本地 `.env`，不要提交到 GitHub。

```bash
DEEPSEEK_API_KEY=
DEEPSEEK_BASE_URL=https://api.deepseek.com
DEEPSEEK_MODEL=deepseek-v4-flash

BILIBILI_COOKIE=
BILIBILI_COOKIE_BROWSER=edge

OPENAI_API_KEY=
OPENAI_MODEL=gpt-5-mini
OPENAI_VISION_MODEL=gpt-5-mini

OPENROUTER_API_KEY=
OPENROUTER_KIMI_MODEL=moonshotai/kimi-k2.6

MAX_FRAMES=auto
UPLOAD_MAX_MB=8192
PORT=5173
```

## 视频总结功能

链接总结适合快速处理带字幕的视频：

- YouTube
- B站
- BibiGPT 内容页

本地视觉分析适合需要看画面的长视频：

- 可上传视频文件。
- 可填写本机视频路径。
- 同目录存在同名 `.srt` 时会自动读取字幕。
- 也可以在上传视频时同时选择 `.srt` 字幕。
- 抽帧数量支持 `MAX_FRAMES=auto`，会按视频时长自动决定，并优先结合字幕内容选择高信息画面。

## B站充电榜功能

页面地址：

```text
http://localhost:5173/charge
```

内置一个本地快照：

```text
data/charge-ranking/snapshots/2026-05-30.json
```

采集候选 UP 主：

```bash
npm run discover:creators
```

采集充电榜快照：

```bash
npm run collect:charge
```

常用接口：

- `GET /api/charge-ranking?period=month&date=2026-05-30`
- `GET /api/charge-ranking/snapshots`
- `GET /api/charge-ranking/export?period=month&date=2026-05-30`

## 本地文件说明

以下内容不会提交到 GitHub：

- `.env`
- `data/jobs/`
- `output/`
- `.playwright-cli/`
- `models/*.bin`
- 视频文件

如果需要本地 Whisper 模型，请自行放到 `models/` 目录。
