import 'dotenv/config';

import express from 'express';
import fs from 'node:fs/promises';
import multer from 'multer';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { analyzeTranscript, analyzeUploadedVideo, hasTextModel, hasVisionModel } from './lib/ai.js';
import { exportChargeRankingCsv, getChargeRanking, listChargeSnapshots } from './lib/chargeRanking.js';
import { buildTranscriptFallback, buildVisualFallback } from './lib/fallback.js';
import { extractFrames, probeVideoDuration } from './lib/frames.js';
import { getImportedTranscript, saveImportedTranscript } from './lib/importedTranscripts.js';
import { loadSidecarTranscript, parseSrt } from './lib/localTranscript.js';
import { annotateFramesWithOcr } from './lib/ocr.js';
import { enrichSummaryChaptersWithSubtitles } from './lib/subtitles.js';
import { fetchVideoBundle, getSupportedVideoId } from './lib/videoSources.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const publicDir = path.join(rootDir, 'public');
const dataDir = path.join(rootDir, 'data');
const jobsDir = path.join(dataDir, 'jobs');

const app = express();
const port = Number(process.env.PORT || 5173);
const upload = multer({
  dest: path.join(jobsDir, '_uploads'),
  limits: {
    fileSize: 1024 * 1024 * Number(process.env.UPLOAD_MAX_MB || 8192),
  },
});

app.use(express.json({ limit: '2mb' }));
app.use('/jobs', express.static(jobsDir, { immutable: false, maxAge: 0 }));

app.use('/api/import-bilibili-transcript', (req, res, next) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  if (req.method === 'OPTIONS') {
    return res.status(204).end();
  }
  next();
});

app.get('/api/charge-ranking', async (req, res) => {
  try {
    const payload = await getChargeRanking({
      period: req.query.period,
      category: req.query.category,
      q: req.query.q,
      date: req.query.date,
    });
    res.json(payload);
  } catch (error) {
    res.status(500).json({ error: error?.message || '充电榜数据读取失败。' });
  }
});

app.get('/api/charge-ranking/snapshots', async (_req, res) => {
  try {
    res.json({ snapshots: await listChargeSnapshots() });
  } catch (error) {
    res.status(500).json({ error: error?.message || '快照列表读取失败。' });
  }
});

app.get('/api/charge-ranking/export', async (req, res) => {
  try {
    const csv = await exportChargeRankingCsv({
      period: req.query.period,
      category: req.query.category,
      q: req.query.q,
      date: req.query.date,
    });
    const date = String(req.query.date || 'latest').replace(/[^\dA-Za-z-]/g, '');
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="bilibili-charge-ranking-${date}.csv"`);
    res.send(csv);
  } catch (error) {
    res.status(500).json({ error: error?.message || '充电榜导出失败。' });
  }
});

app.get('/api/image-proxy', async (req, res) => {
  try {
    const imageUrl = String(req.query.url || '');
    const parsed = new URL(imageUrl);
    const allowedHost = /(^|\.)hdslb\.com$/.test(parsed.hostname) || /(^|\.)bilibili\.com$/.test(parsed.hostname);
    if (!allowedHost) {
      return res.status(400).send('Unsupported image host');
    }

    const response = await fetch(parsed.href, {
      headers: {
        'User-Agent':
          'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0 Safari/537.36',
        Referer: 'https://www.bilibili.com/',
        Accept: 'image/avif,image/webp,image/apng,image/svg+xml,image/*,*/*;q=0.8',
      },
    });
    if (!response.ok) {
      return res.status(response.status).send('Image fetch failed');
    }

    const contentType = response.headers.get('content-type') || 'image/jpeg';
    res.setHeader('Content-Type', contentType);
    res.setHeader('Cache-Control', 'public, max-age=86400');
    res.send(Buffer.from(await response.arrayBuffer()));
  } catch {
    res.status(400).send('Invalid image url');
  }
});

app.post('/api/import-bilibili-transcript', (req, res) => {
  try {
    const imported = saveImportedTranscript(req.body.video, req.body.transcript);
    res.json({
      ok: true,
      video: imported.video,
      transcript: {
        source: imported.transcript.source,
        language: imported.transcript.language,
        segments: imported.transcript.segments.length,
      },
    });
  } catch (error) {
    res.status(400).json({ error: error?.message || '字幕导入失败。' });
  }
});

app.post('/api/summarize-url', async (req, res) => {
  const startedAt = Date.now();
  const { url, language = 'zh-CN' } = req.body || {};

  if (!url || typeof url !== 'string') {
    return res.status(400).json({ error: '请输入视频链接。' });
  }

  let jobId = `video-${Date.now()}`;

  try {
    const videoId = await getSupportedVideoId(url);
    if (!videoId) {
      return res.status(400).json({ error: '目前支持 YouTube、B站 视频链接，以及 BibiGPT 内容页链接。' });
    }

    jobId = `${videoId}-${Date.now()}`;
    const jobDir = path.join(jobsDir, jobId);
    await fs.mkdir(jobDir, { recursive: true });

    const bundle = await fetchVideoBundle(url);
    const imported = getImportedTranscript(bundle.video.id);
    const video = imported?.video ? { ...bundle.video, ...imported.video, url } : bundle.video;
    const transcript = imported?.transcript || bundle.transcript;

    const hasKey = hasTextModel();
    const hasTranscript = Boolean(transcript.text?.trim() || transcript.segments?.length);
    const result = hasKey && hasTranscript
      ? await analyzeTranscript({
          video,
          transcript,
          language,
        })
      : buildTranscriptFallback({ video, transcript, language });

    if (result.summary?.chapters?.length) {
      result.summary.chapters = enrichSummaryChaptersWithSubtitles(result.summary.chapters, transcript.segments);
    }

    res.json({
      ...result,
      jobId,
      video,
      transcript,
      frames: [],
      mode: !hasTranscript ? 'no-subtitle' : process.env.DEEPSEEK_API_KEY ? 'deepseek' : hasKey ? 'ai' : 'local-fallback',
      elapsedMs: Date.now() - startedAt,
    });
  } catch (error) {
    console.error(error);
    res.status(500).json({
      error: error?.message || '解析失败，请稍后重试。',
      jobId,
      elapsedMs: Date.now() - startedAt,
    });
  }
});

app.post('/api/analyze-upload', upload.fields([{ name: 'video', maxCount: 1 }, { name: 'subtitle', maxCount: 1 }]), async (req, res) => {
  const startedAt = Date.now();
  const uploadFile = req.files?.video?.[0];
  const subtitleUploadFile = req.files?.subtitle?.[0];

  if (!uploadFile) {
    return res.status(400).json({ error: '请上传一个视频文件。' });
  }

  const jobId = `upload-${Date.now()}`;
  const jobDir = path.join(jobsDir, jobId);
  await fs.mkdir(jobDir, { recursive: true });

  try {
    const originalName = decodeUploadFilename(uploadFile.originalname);
    const originalExt = path.extname(originalName) || '.mp4';
    const sourcePath = path.join(jobDir, `source${originalExt}`);
    await fs.rename(uploadFile.path, sourcePath);

    const video = {
      id: jobId,
      title: req.body.title || originalName || '本地上传视频',
      url: '',
      thumbnail: '',
      duration: await probeVideoDuration(sourcePath),
      uploader: 'Local upload',
    };

    const uploadedTranscript = subtitleUploadFile ? await loadUploadedSubtitle(subtitleUploadFile) : null;
    const contextTranscript = req.body.context?.trim()
      ? {
          source: uploadedTranscript?.source ? `user-context + ${uploadedTranscript.source}` : 'user-context',
          text: [req.body.context, uploadedTranscript?.text].filter(Boolean).join('\n\n'),
          segments: uploadedTranscript?.segments || [],
        }
      : uploadedTranscript || {
          source: 'user-context',
          text: '',
          segments: [],
          error: '上传模式没有自动获得字幕。请同时选择 .srt 字幕文件，或使用本机路径分析同目录已有 .srt 的视频。',
        };
    const frames = await annotateFramesWithOcr(
      await extractFrames(sourcePath, jobDir, {
        maxFrames: process.env.MAX_FRAMES || 'auto',
        duration: video.duration,
        transcript: contextTranscript,
      }),
    );

    const canAnalyze = hasVisionModel() || hasTextModel();
    const result = canAnalyze
      ? await analyzeUploadedVideo({
          video,
          transcript: contextTranscript,
          frames,
          language: req.body.language || 'zh-CN',
        })
      : buildVisualFallback({ video, frames });

    res.json({
      ...result,
      jobId,
      video,
      transcript: contextTranscript,
      frames,
      mode: hasVisionModel() ? 'ai-vision' : hasTextModel() ? 'ocr-deepseek' : 'local-fallback',
      elapsedMs: Date.now() - startedAt,
    });
  } catch (error) {
    console.error(error);
    res.status(500).json({
      error: error?.message || '视觉分析失败，请稍后重试。',
      jobId,
      elapsedMs: Date.now() - startedAt,
    });
  }
});

app.post('/api/analyze-local-video', async (req, res) => {
  const startedAt = Date.now();
  const { path: videoPath, title, context = '', language = 'zh-CN' } = req.body || {};

  if (!videoPath || typeof videoPath !== 'string') {
    return res.status(400).json({ error: '请输入本地视频路径。' });
  }

  const jobId = `local-${Date.now()}`;
  const jobDir = path.join(jobsDir, jobId);
  await fs.mkdir(jobDir, { recursive: true });

  try {
    await fs.access(videoPath);
    const video = {
      id: jobId,
      title: title || path.basename(videoPath),
      url: videoPath,
      thumbnail: '',
      duration: await probeVideoDuration(videoPath),
      uploader: 'Local file',
    };

    const sidecarTranscript = await loadSidecarTranscript(videoPath);
    const transcript = context?.trim()
      ? {
          source: sidecarTranscript?.source ? `user-context + ${sidecarTranscript.source}` : 'user-context',
          text: [context, sidecarTranscript?.text].filter(Boolean).join('\n\n'),
          segments: sidecarTranscript?.segments || [],
        }
      : sidecarTranscript || { source: 'user-context', text: '', segments: [] };

    const frames = await annotateFramesWithOcr(
      await extractFrames(videoPath, jobDir, {
        maxFrames: process.env.MAX_FRAMES || 'auto',
        duration: video.duration,
        transcript,
      }),
    );
    const canAnalyze = hasVisionModel() || hasTextModel();
    const result = canAnalyze
      ? await analyzeUploadedVideo({
          video,
          transcript,
          frames,
          language,
        })
      : buildVisualFallback({ video, frames });

    res.json({
      ...result,
      jobId,
      video,
      transcript,
      frames,
      mode: hasVisionModel() ? 'ai-vision' : hasTextModel() ? 'ocr-deepseek' : 'local-fallback',
      elapsedMs: Date.now() - startedAt,
    });
  } catch (error) {
    console.error(error);
    res.status(500).json({
      error: error?.message || '本地视频视觉分析失败。',
      jobId,
      elapsedMs: Date.now() - startedAt,
    });
  }
});

app.use(express.static(publicDir));

app.get(/.*/, (_req, res) => {
  res.sendFile(path.join(publicDir, 'index.html'));
});

await fs.mkdir(path.join(jobsDir, '_uploads'), { recursive: true });

const server = app.listen(port, () => {
  console.log(`AI video summarizer running at http://localhost:${port}`);
  console.log(`Bilibili charge ranking running at http://localhost:${port}/charge/`);
});

globalThis.__bilibiliChargeRankingServer = server;
globalThis.__bilibiliChargeRankingKeepAlive = setInterval(() => {}, 24 * 60 * 60 * 1000);

function decodeUploadFilename(value) {
  const original = String(value || '').trim();
  if (!original) return '';
  if (/[\u4e00-\u9fff]/.test(original)) return original;

  const decoded = Buffer.from(original, 'latin1').toString('utf8');
  if (decoded && decoded !== original && /[\u4e00-\u9fff]/.test(decoded)) {
    return decoded;
  }
  return original;
}

async function loadUploadedSubtitle(uploadFile) {
  const filename = decodeUploadFilename(uploadFile.originalname);
  const content = await fs.readFile(uploadFile.path, 'utf8');
  const segments = parseSrt(content);
  return {
    source: filename || 'uploaded-subtitle.srt',
    text: segments.map((segment) => segment.text).join('\n'),
    segments,
  };
}
