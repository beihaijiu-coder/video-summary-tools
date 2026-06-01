import 'dotenv/config';

import fs from 'node:fs/promises';
import path from 'node:path';

import { analyzeUploadedVideo, hasTextModel, hasVisionModel } from '../server/lib/ai.js';
import { extractFrames, probeVideoDuration } from '../server/lib/frames.js';
import { loadSidecarTranscript } from '../server/lib/localTranscript.js';
import { annotateFramesWithOcr } from '../server/lib/ocr.js';

const args = parseArgs(process.argv.slice(2));
const videoPath = path.resolve(args._[0] || '');
const outputRoot = path.resolve(args.output || 'output/visual-analysis');
const maxFrames = args.maxFrames || process.env.MAX_FRAMES || 'auto';
const language = args.language || 'zh-CN';
const context = String(args.context || '');

main().catch((error) => {
  console.error(`失败：${error.message}`);
  if (args.debug && error.stack) console.error(error.stack);
  process.exit(1);
});

async function main() {
  if (!videoPath) throw new Error('请输入本地视频路径。');
  await fs.access(videoPath);
  if (!hasTextModel() && !hasVisionModel()) {
    throw new Error('缺少可用 AI key，无法生成视觉总结。');
  }

  const parsed = path.parse(videoPath);
  const jobId = `${safeName(parsed.name)}-${Date.now()}`;
  const jobDir = path.join(outputRoot, jobId);
  await fs.mkdir(jobDir, { recursive: true });

  const duration = await probeVideoDuration(videoPath);
  const sidecarTranscript = await loadSidecarTranscript(videoPath);
  const transcript = context.trim()
    ? {
        source: sidecarTranscript?.source ? `user-context + ${sidecarTranscript.source}` : 'user-context',
        text: [context, sidecarTranscript?.text].filter(Boolean).join('\n\n'),
        segments: sidecarTranscript?.segments || [],
      }
    : sidecarTranscript || { source: 'none', text: '', segments: [] };

  const video = {
    id: jobId,
    title: parsed.name,
    url: videoPath,
    thumbnail: '',
    duration,
    uploader: 'Local file',
  };

  console.log(`视频：${videoPath}`);
  console.log(`时长：${formatDuration(duration)}`);
  console.log(`字幕上下文：${transcript.source}`);
  console.log(`抽取关键帧：${maxFrames} 张`);

  const frames = await annotateFramesWithOcr(
    await extractFrames(videoPath, jobDir, {
      maxFrames,
      duration,
      transcript,
    }),
  );
  console.log(`OCR 完成：${frames.length} 张`);

  const result = await analyzeUploadedVideo({
    video,
    transcript,
    frames,
    language,
  });

  const payload = {
    ...result,
    jobId,
    video,
    transcript: {
      source: transcript.source,
      textLength: transcript.text?.length || 0,
      segments: transcript.segments?.length || 0,
    },
    frames,
    mode: hasVisionModel() ? 'ai-vision' : 'ocr-deepseek',
    generatedAt: new Date().toISOString(),
  };

  const jsonPath = path.join(jobDir, 'visual-analysis.json');
  const markdownPath = path.join(jobDir, 'visual-analysis.md');
  await fs.writeFile(jsonPath, JSON.stringify(payload, null, 2), 'utf8');
  await fs.writeFile(markdownPath, formatMarkdown(payload), 'utf8');

  console.log(`JSON：${jsonPath}`);
  console.log(`报告：${markdownPath}`);
}

function formatMarkdown(payload) {
  const visual = payload.visual || {};
  const lines = [
    `# ${payload.video.title}`,
    '',
    `- 文件：${payload.video.url}`,
    `- 时长：${formatDuration(payload.video.duration)}`,
    `- 模式：${payload.mode}`,
    `- 字幕上下文：${payload.transcript.source}`,
    '',
    '## 视觉化总结',
    '',
    visual.overview || '无视觉化总结。',
    '',
    '## 画面要点',
    '',
    ...(visual.visualTakeaways || []).map((item) => `- ${item}`),
    '',
    '## 关键画面',
    '',
  ];

  const momentsByIndex = new Map((visual.moments || []).map((moment) => [Number(moment.frameIndex), moment]));
  for (const frame of payload.frames || []) {
    const moment = momentsByIndex.get(Number(frame.index));
    lines.push(
      `### ${formatDuration(frame.timestamp)} ${moment?.title || `关键帧 ${frame.index}`}`,
      '',
      moment?.description || '',
      '',
      `![关键帧 ${frame.index}](${frame.filePath})`,
      '',
    );
    if (frame.ocrText) {
      lines.push('```text', frame.ocrText.slice(0, 1200), '```', '');
    }
  }

  if (visual.missingContext?.length) {
    lines.push('## 不确定信息', '', ...visual.missingContext.map((item) => `- ${item}`), '');
  }

  return `${lines.join('\n')}\n`;
}

function formatDuration(seconds) {
  const safe = Math.max(0, Number(seconds || 0));
  const h = Math.floor(safe / 3600);
  const m = Math.floor((safe % 3600) / 60);
  const s = Math.floor(safe % 60);
  if (h) return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  return `${m}:${String(s).padStart(2, '0')}`;
}

function safeName(value) {
  return String(value || 'video')
    .replace(/[^\p{L}\p{N}._-]+/gu, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 80);
}

function parseArgs(argv) {
  const result = { _: [] };
  for (const arg of argv) {
    if (!arg.startsWith('--')) {
      result._.push(arg);
      continue;
    }
    const [key, value] = arg.slice(2).split(/=(.*)/s);
    result[toCamelCase(key)] = value === undefined || value === '' ? true : value;
  }
  return result;
}

function toCamelCase(key) {
  return key.replace(/-([a-z])/g, (_, char) => char.toUpperCase());
}
