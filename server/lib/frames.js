import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import ffmpegPath from 'ffmpeg-static';

const execFileAsync = promisify(execFile);

export async function extractFrames(videoPath, jobDir, options = {}) {
  if (!ffmpegPath) {
    throw new Error('没有找到 ffmpeg 可执行文件。');
  }

  const frameDir = path.join(jobDir, 'frames');
  await fs.mkdir(frameDir, { recursive: true });

  const duration = Number(options.duration || 0) || (await probeVideoDuration(videoPath));
  const maxFrames = resolveFrameBudget(options.maxFrames, duration);
  const timestamps = resolveFrameTimestamps({ duration, maxFrames, transcript: options.transcript });

  if (timestamps.length) {
    await extractSelectedFrames(videoPath, frameDir, timestamps);
  } else {
    const interval = duration > 0 ? Math.max(2, Math.ceil(duration / maxFrames)) : 3;
    const pattern = path.join(frameDir, 'frame-%03d.jpg');
    await execFileAsync(ffmpegPath, [
      '-y',
      '-i',
      videoPath,
      '-vf',
      `fps=1/${interval},scale=960:-2`,
      '-frames:v',
      String(maxFrames),
      '-q:v',
      '4',
      pattern,
    ]);
  }

  const files = (await fs.readdir(frameDir)).filter((file) => file.endsWith('.jpg')).sort();

  return files.map((file, index) => ({
    index: index + 1,
    timestamp: timestamps[index] ?? 0,
    url: `/jobs/${path.basename(jobDir)}/frames/${file}`,
    filePath: path.join(frameDir, file),
  }));
}

async function extractSelectedFrames(videoPath, frameDir, timestamps) {
  for (let index = 0; index < timestamps.length; index += 1) {
    const outputPath = path.join(frameDir, `frame-${String(index + 1).padStart(3, '0')}.jpg`);
    await execFileAsync(ffmpegPath, [
      '-y',
      '-ss',
      String(Math.max(0, timestamps[index])),
      '-i',
      videoPath,
      '-frames:v',
      '1',
      '-vf',
      'scale=960:-2',
      '-q:v',
      '4',
      outputPath,
    ]);
  }
}

function resolveFrameTimestamps({ duration, maxFrames, transcript }) {
  const segments = Array.isArray(transcript?.segments) ? transcript.segments : [];
  const selected = [];

  if (segments.length) {
    selected.push(...pickTranscriptTimestamps(segments, duration, Math.ceil(maxFrames * 0.7)));
  }

  selected.push(...pickUniformTimestamps(duration, maxFrames - selected.length));
  return dedupeTimestamps(selected, duration).slice(0, maxFrames).sort((a, b) => a - b);
}

function pickTranscriptTimestamps(segments, duration, limit) {
  const scored = segments
    .map((segment) => ({
      timestamp: clampTimestamp(Number(segment.start || 0) + 0.8, duration),
      score: scoreSegmentText(segment.text),
    }))
    .filter((item) => item.score > 0)
    .sort((a, b) => b.score - a.score);

  const picked = [];
  for (const item of scored) {
    if (picked.length >= limit) break;
    if (picked.some((timestamp) => Math.abs(timestamp - item.timestamp) < 35)) continue;
    picked.push(item.timestamp);
  }
  return picked;
}

function scoreSegmentText(text) {
  const value = String(text || '');
  if (!value.trim()) return 0;

  let score = Math.min(6, value.length / 12);
  const keywords = [
    '演示',
    '截图',
    '看这里',
    '这里',
    '页面',
    '按钮',
    '点击',
    '设置',
    '配置',
    '代码',
    '报错',
    '项目',
    '课程',
    '任务',
    '工具',
    '浏览器',
    '输入法',
    '扣子',
    'Cursor',
    'Claude',
    'DeepSeek',
    'API',
    'Next.js',
    '数据库',
    '版本控制',
    '发布',
    '部署',
    '产品',
    '作业',
    '规则',
    '版权',
    '群',
  ];
  for (const keyword of keywords) {
    if (value.includes(keyword)) score += 4;
  }
  if (/[A-Za-z][A-Za-z0-9._-]{2,}/.test(value)) score += 2;
  if (/[：:]/.test(value)) score += 1.5;
  if (/[？?]/.test(value)) score += 1;
  return score;
}

function pickUniformTimestamps(duration, count) {
  if (!duration || count <= 0) return [];
  return Array.from({ length: count }, (_, index) => clampTimestamp(((index + 0.5) * duration) / count, duration));
}

function dedupeTimestamps(timestamps, duration) {
  const result = [];
  for (const timestamp of timestamps) {
    const safe = clampTimestamp(timestamp, duration);
    if (result.some((item) => Math.abs(item - safe) < 18)) continue;
    result.push(safe);
  }
  return result;
}

function clampTimestamp(timestamp, duration) {
  const safeDuration = Math.max(0, Number(duration || 0));
  if (!safeDuration) return Math.max(0, Number(timestamp || 0));
  return Math.min(Math.max(0, Number(timestamp || 0)), Math.max(0, safeDuration - 1));
}

function resolveFrameBudget(value, duration) {
  const explicit = Number(value);
  if (Number.isFinite(explicit) && explicit > 0) {
    return Math.max(3, Math.floor(explicit));
  }

  const minutes = Math.max(0, Number(duration || 0)) / 60;
  if (minutes <= 10) return 12;
  if (minutes <= 30) return 20;
  if (minutes <= 60) return 32;
  if (minutes <= 120) return 44;
  return 60;
}

export async function probeVideoDuration(videoPath) {
  try {
    await execFileAsync(ffmpegPath, ['-i', videoPath]);
  } catch (error) {
    const output = `${error.stderr || ''}${error.stdout || ''}`;
    const match = output.match(/Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/);
    if (!match) return 0;
    return Number(match[1]) * 3600 + Number(match[2]) * 60 + Number(match[3]);
  }

  return 0;
}
