import 'dotenv/config';

import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import ffmpegPath from 'ffmpeg-static';

const VIDEO_EXTENSIONS = new Set(['.mp4', '.mov', '.mkv', '.m4v', '.webm']);
const DEFAULT_TERMS = [
  'AI',
  'ChatGPT',
  'Claude',
  'Claude Code',
  'Cursor',
  'DeepSeek',
  'Kimi',
  'Moonshot',
  'OpenRouter',
  'OpenAI',
  'Gemini',
  'GitHub',
  'Vercel',
  'Supabase',
  'MCP',
  'API',
  'SaaS',
  'MRR',
  'Landing Page',
  'Vibe Coding',
  'Trae',
  'Coze',
  '扣子',
  '提示词',
  '工作流',
  '产品化',
  '增长',
  '私域',
];

const args = parseArgs(process.argv.slice(2));
const rootDir = path.resolve(args._[0] || '.');
const whisperModelPath = path.resolve(args.asrModel || process.env.WHISPER_MODEL || 'models/ggml-small.bin');
const whisperCli = args.whisperCli || process.env.WHISPER_CLI || findWhisperCli();
const correctionProvider = String(args.provider || process.env.SUBTITLE_CORRECTION_PROVIDER || 'kimi').toLowerCase();
const openRouterModel = args.kimiModel || process.env.OPENROUTER_KIMI_MODEL || 'moonshotai/kimi-k2.6';
const openRouterApiKey = args.kimiKey || process.env.OPENROUTER_API_KEY || process.env.OPENROUTER_KEY;
const deepseekModel = args.deepseekModel || process.env.DEEPSEEK_MODEL || 'deepseek-v4-flash';
const deepseekApiKey = args.deepseekKey || process.env.DEEPSEEK_API_KEY;
const deepseekBaseUrl = (args.deepseekBaseUrl || process.env.DEEPSEEK_BASE_URL || 'https://api.deepseek.com').replace(/\/+$/, '');
const correctionModel = correctionProvider === 'deepseek' ? deepseekModel : openRouterModel;
const correctionLabel = correctionProvider === 'deepseek' ? `DeepSeek ${deepseekModel}` : `Kimi ${openRouterModel}`;
const captionsPerChunk = positiveInt(args.chunkSize, 80);
const maxTokens = positiveInt(args.maxTokens, 3000);
const threads = positiveInt(args.threads, Math.max(4, Math.min(8, os.cpus().length - 1)));
const limit = positiveInt(args.limit, 0);
const force = Boolean(args.force);
const draftOnly = Boolean(args.draftOnly);
const allowFallback = Boolean(args.allowFallback);
const sampleSeconds = positiveInt(args.sampleSeconds, 0);

main().catch((error) => {
  console.error(`\n失败：${error.message}`);
  if (args.debug && error.stack) {
    console.error(error.stack);
  }
  process.exit(1);
});

async function main() {
  if (!existsSync(rootDir)) {
    throw new Error(`目录不存在：${rootDir}`);
  }
  if (!existsSync(whisperModelPath)) {
    throw new Error(`Whisper 模型不存在：${whisperModelPath}`);
  }
  if (!existsSync(whisperCli) && whisperCli !== 'whisper-cli') {
    throw new Error(`whisper-cli 不存在：${whisperCli}`);
  }
  if (!['kimi', 'deepseek'].includes(correctionProvider)) {
    throw new Error(`不支持的校对模型提供方：${correctionProvider}`);
  }
  if (!draftOnly && correctionProvider === 'kimi' && !openRouterApiKey) {
    throw new Error('缺少 OPENROUTER_API_KEY，无法调用 Kimi 修订字幕。');
  }
  if (!draftOnly && correctionProvider === 'deepseek' && !deepseekApiKey) {
    throw new Error('缺少 DEEPSEEK_API_KEY，无法调用 DeepSeek 修订字幕。');
  }

  const videos = await findVideos(rootDir);
  const selectedVideos = limit > 0 ? videos.slice(0, limit) : videos;
  if (!selectedVideos.length) {
    console.log(`没有找到视频文件：${rootDir}`);
    return;
  }

  console.log(`找到 ${videos.length} 个视频，准备处理 ${selectedVideos.length} 个。`);
  console.log(`ASR 模型：${whisperModelPath}`);
  console.log(`校对模型：${draftOnly ? '跳过' : correctionLabel}`);
  console.log('');

  let completed = 0;
  for (const videoPath of selectedVideos) {
    completed += 1;
    console.log(`\n[${completed}/${selectedVideos.length}] ${videoPath}`);
    await processVideo(videoPath);
  }

  console.log('\n全部处理完成。');
}

async function processVideo(videoPath) {
  const parsed = path.parse(videoPath);
  const outputStem = sampleSeconds > 0 ? `${parsed.name}.sample-${sampleSeconds}s` : parsed.name;
  const draftPath = path.join(parsed.dir, `${outputStem}.draft.srt`);
  const draftJsonPath = path.join(parsed.dir, `${outputStem}.draft.json`);
  const finalPath = path.join(parsed.dir, `${outputStem}.srt`);
  const correctionJsonPath = path.join(parsed.dir, `${outputStem}.${correctionProvider}.json`);

  if (!force && existsSync(finalPath)) {
    console.log(`已存在成品字幕，跳过：${finalPath}`);
    return;
  }

  if (force || !existsSync(draftPath)) {
    await createDraftSubtitle(videoPath, draftPath, draftJsonPath);
  } else {
    console.log(`复用已有草稿字幕：${draftPath}`);
  }

  if (draftOnly) {
    console.log(`草稿字幕完成：${draftPath}`);
    return;
  }

  const captions = parseSrt(await readFile(draftPath, 'utf8'));
  if (!captions.length) {
    throw new Error(`草稿字幕为空：${draftPath}`);
  }

  const chunks = chunkCaptions(captions, captionsPerChunk);
  const correctedByIndex = new Map();
  const correctionLog = [];

  console.log(`${correctionLabel} 修订：${captions.length} 条字幕，分 ${chunks.length} 组。`);
  for (let i = 0; i < chunks.length; i += 1) {
    const chunk = chunks[i];
    const previous = captions.slice(Math.max(0, chunk.startIndex - 10), chunk.startIndex);
    const next = captions.slice(chunk.endIndex + 1, Math.min(captions.length, chunk.endIndex + 11));
    const corrected = await correctChunkWithRetry({
      title: parsed.name,
      chunk: chunk.items,
      previous,
      next,
      chunkNumber: i + 1,
      chunkTotal: chunks.length,
    });

    for (const item of corrected.items) {
      correctedByIndex.set(item.index, item.text);
    }
    correctionLog.push({
      chunk: i + 1,
      startIndex: chunk.items[0]?.index,
      endIndex: chunk.items.at(-1)?.index,
      status: corrected.status,
      note: corrected.note,
    });
    console.log(`  ${correctionLabel} ${i + 1}/${chunks.length}: ${corrected.status}`);
  }

  const finalCaptions = captions.map((caption) => ({
    ...caption,
    text: normalizeSubtitleText(correctedByIndex.get(caption.index) || caption.text),
  }));

  await writeFile(finalPath, formatSrt(finalCaptions), 'utf8');
  await writeFile(
    correctionJsonPath,
    JSON.stringify(
      {
        source: videoPath,
        draft: draftPath,
        output: finalPath,
        provider: correctionProvider,
        model: correctionModel,
        chunkSize: captionsPerChunk,
        correctedAt: new Date().toISOString(),
        chunks: correctionLog,
      },
      null,
      2,
    ),
    'utf8',
  );
  console.log(`成品字幕：${finalPath}`);
}

async function createDraftSubtitle(videoPath, draftPath, draftJsonPath) {
  const tmpDir = path.join(os.tmpdir(), `kimi-subtitles-${Date.now()}-${Math.random().toString(16).slice(2)}`);
  await mkdir(tmpDir, { recursive: true });
  const audioPath = path.join(tmpDir, 'audio.wav');
  const outBase = path.join(tmpDir, 'whisper');

  try {
    console.log('提取音频...');
    const ffmpegArgs = [
      '-y',
      '-hide_banner',
      '-loglevel',
      'error',
      '-i',
      videoPath,
      '-vn',
      '-ac',
      '1',
      '-ar',
      '16000',
    ];
    if (sampleSeconds > 0) {
      ffmpegArgs.push('-t', String(sampleSeconds));
    }
    ffmpegArgs.push('-f', 'wav', audioPath);
    await runCommand(ffmpegPath || 'ffmpeg', ffmpegArgs);

    console.log('Whisper 生成草稿字幕...');
    const prompt = DEFAULT_TERMS.join('，');
    await runCommand(whisperCli, [
      '-m',
      whisperModelPath,
      '-f',
      audioPath,
      '-l',
      'zh',
      '-t',
      String(threads),
      '-osrt',
      '-oj',
      '-of',
      outBase,
      '--prompt',
      prompt,
      '--carry-initial-prompt',
    ], { quiet: true });

    const generatedSrt = `${outBase}.srt`;
    const generatedJson = `${outBase}.json`;
    if (!existsSync(generatedSrt)) {
      throw new Error('Whisper 没有生成 srt 文件。');
    }
    await writeFile(draftPath, await readFile(generatedSrt, 'utf8'), 'utf8');
    if (existsSync(generatedJson)) {
      await writeFile(draftJsonPath, await readFile(generatedJson, 'utf8'), 'utf8');
    }
    console.log(`草稿字幕：${draftPath}`);
  } finally {
    await rm(tmpDir, { recursive: true, force: true });
  }
}

async function correctChunkWithRetry(input, depth = 0) {
  const minSizeToSplit = 16;
  const attempts = 3;
  let lastError;

  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      const tokenLimit = Math.max(800, Math.floor(maxTokens / attempt));
      const items = await callCorrectionModelForChunk(input, tokenLimit);
      return { status: attempt === 1 ? 'ok' : `ok-retry-${attempt}`, items };
    } catch (error) {
      lastError = error;
      const isRateLimit = /429|rate|limit|temporarily|busy/i.test(error.message);
      const waitMs = isRateLimit ? 20_000 * attempt : 1000 * attempt * attempt;
      console.log(`  ${correctionLabel} 重试 ${attempt}/${attempts}: ${error.message}`);
      await sleep(waitMs);
    }
  }

  if (input.chunk.length >= minSizeToSplit && depth < 3) {
    const mid = Math.ceil(input.chunk.length / 2);
    const leftInput = {
      ...input,
      chunk: input.chunk.slice(0, mid),
      next: input.chunk.slice(mid, Math.min(input.chunk.length, mid + 10)),
    };
    const rightInput = {
      ...input,
      chunk: input.chunk.slice(mid),
      previous: input.chunk.slice(Math.max(0, mid - 10), mid),
    };
    const left = await correctChunkWithRetry(leftInput, depth + 1);
    const right = await correctChunkWithRetry(rightInput, depth + 1);
    return {
      status: `split:${left.status}+${right.status}`,
      note: lastError?.message,
      items: [...left.items, ...right.items],
    };
  }

  if (!allowFallback) {
    throw new Error(`${correctionLabel} 修订失败：${lastError?.message || 'unknown error'}`);
  }

  return {
    status: 'fallback-original',
    note: lastError?.message,
    items: input.chunk.map((caption) => ({ index: caption.index, text: caption.text })),
  };
}

async function callCorrectionModelForChunk(input, tokenLimit) {
  if (correctionProvider === 'deepseek') {
    return callDeepSeekForChunk(input, tokenLimit);
  }
  return callKimiForChunk(input, tokenLimit);
}

function buildCorrectionMessages({ title, chunk, previous, next, chunkNumber, chunkTotal }) {
  return [
    {
      role: 'system',
      content:
        '你是中文课程视频字幕校对员。你只校正自动识别字幕里的错字、术语、断句和标点，不做总结，不扩写，不删减信息。必须保留每条字幕的 index。只输出合法 JSON。',
    },
    {
      role: 'user',
      content: JSON.stringify(
        {
          task:
            '根据 previous_context、current_items、next_context 修订 current_items 的 text。保留口语表达和原意；明显错字要改；术语和英文名要规范；不确定时保持原文或写[听不清]，不要编造。只返回 JSON：{"items":[{"index":数字,"text":"修订后字幕"}]}。',
          video_title: title,
          chunk: `${chunkNumber}/${chunkTotal}`,
          common_terms: DEFAULT_TERMS,
          previous_context: previous.map(compactCaption),
          current_items: chunk.map(compactCaption),
          next_context: next.map(compactCaption),
        },
        null,
        2,
      ),
    },
  ];
}

async function callKimiForChunk(input, tokenLimit) {
  const body = {
    model: openRouterModel,
    temperature: 0.1,
    max_tokens: tokenLimit,
    include_reasoning: false,
    reasoning_effort: 'none',
    reasoning: {
      effort: 'none',
      exclude: true,
    },
    messages: buildCorrectionMessages(input),
  };

  const response = await fetch('https://openrouter.ai/api/v1/chat/completions', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${openRouterApiKey}`,
      'Content-Type': 'application/json',
      'HTTP-Referer': 'http://localhost:5173',
      'X-Title': 'AI Video Summarizer Local Subtitles',
    },
    body: JSON.stringify(body),
  });

  const text = await response.text();
  if (!response.ok) {
    const message = safeErrorMessage(text);
    throw new Error(`OpenRouter ${response.status}: ${message}`);
  }

  let data;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error('OpenRouter 返回不是 JSON。');
  }

  return normalizeCorrectionResponse({ data, chunk: input.chunk, source: 'Kimi' });
}

async function callDeepSeekForChunk(input, tokenLimit) {
  const body = {
    model: deepseekModel,
    temperature: 0.1,
    max_tokens: tokenLimit,
    response_format: { type: 'json_object' },
    messages: buildCorrectionMessages(input),
  };

  const data = await postDeepSeekChatCompletion(body);
  return normalizeCorrectionResponse({ data, chunk: input.chunk, source: 'DeepSeek' });
}

async function postDeepSeekChatCompletion(body) {
  const response = await fetch(`${deepseekBaseUrl}/chat/completions`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${deepseekApiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(body),
  });

  const text = await response.text();
  if (!response.ok) {
    const message = safeErrorMessage(text);
    if (response.status === 400 && /response_format/i.test(message)) {
      const { response_format: _responseFormat, ...fallbackBody } = body;
      return postDeepSeekChatCompletion(fallbackBody);
    }
    throw new Error(`DeepSeek ${response.status}: ${message}`);
  }

  try {
    return JSON.parse(text);
  } catch {
    throw new Error('DeepSeek 返回不是 JSON。');
  }
}

function normalizeCorrectionResponse({ data, chunk, source }) {
  const content = data.choices?.[0]?.message?.content;
  if (!content) {
    const choice = data.choices?.[0] || {};
    const reason = choice.finish_reason || choice.native_finish_reason || 'unknown';
    const reasoningLength = data.choices?.[0]?.message?.reasoning?.length || 0;
    throw new Error(`${source} 没有返回可解析内容（finish=${reason}, reasoning=${reasoningLength}）。`);
  }

  const parsed = parseJsonObject(content);
  const outputItems = Array.isArray(parsed) ? parsed : parsed.items;
  if (!Array.isArray(outputItems)) {
    throw new Error(`${source} 返回内容缺少 items 数组。`);
  }

  const expected = new Set(chunk.map((item) => item.index));
  const normalized = [];
  for (const item of outputItems) {
    const index = Number(item.index);
    const textValue = typeof item.text === 'string' ? item.text : '';
    if (!expected.has(index) || !textValue.trim()) {
      continue;
    }
    normalized.push({ index, text: normalizeSubtitleText(textValue) });
  }

  if (normalized.length !== chunk.length) {
    const recovered = new Map(normalized.map((item) => [item.index, item.text]));
    const missing = chunk.filter((item) => !recovered.has(item.index)).map((item) => item.index);
    if (missing.length > Math.max(2, Math.floor(chunk.length * 0.1))) {
      throw new Error(`${source} 返回条数不足，缺少 ${missing.length} 条。`);
    }
    for (const item of chunk) {
      if (!recovered.has(item.index)) {
        normalized.push({ index: item.index, text: item.text });
      }
    }
  }

  return normalized.sort((a, b) => a.index - b.index);
}

async function findVideos(dir) {
  const entries = await readdir(dir, { withFileTypes: true });
  const results = [];
  for (const entry of entries) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...(await findVideos(fullPath)));
    } else if (entry.isFile() && VIDEO_EXTENSIONS.has(path.extname(entry.name).toLowerCase())) {
      results.push(fullPath);
    }
  }
  return results.sort((a, b) => a.localeCompare(b, 'zh-Hans-CN'));
}

function parseSrt(input) {
  return input
    .replace(/\r/g, '')
    .split(/\n{2,}/)
    .map((block) => block.trim())
    .filter(Boolean)
    .map((block, fallbackIndex) => {
      const lines = block.split('\n');
      const numericIndex = Number(lines[0]);
      const timeLine = lines[1] || '';
      const match = timeLine.match(/^(.+?)\s*-->\s*(.+)$/);
      if (!match) {
        return null;
      }
      return {
        index: Number.isFinite(numericIndex) ? numericIndex : fallbackIndex + 1,
        start: match[1].trim(),
        end: match[2].trim(),
        text: normalizeSubtitleText(lines.slice(2).join(' ')),
      };
    })
    .filter(Boolean);
}

function formatSrt(captions) {
  return `${captions
    .map((caption, position) => {
      const text = wrapSubtitleText(caption.text);
      return `${position + 1}\n${caption.start} --> ${caption.end}\n${text}`;
    })
    .join('\n\n')}\n`;
}

function chunkCaptions(captions, size) {
  const chunks = [];
  for (let i = 0; i < captions.length; i += size) {
    chunks.push({
      startIndex: i,
      endIndex: Math.min(captions.length - 1, i + size - 1),
      items: captions.slice(i, i + size),
    });
  }
  return chunks;
}

function compactCaption(caption) {
  return {
    index: caption.index,
    start: caption.start,
    end: caption.end,
    text: caption.text,
  };
}

function normalizeSubtitleText(text) {
  return String(text || '')
    .replace(/\s+/g, ' ')
    .replace(/\s+([，。！？、；：）】》])/g, '$1')
    .replace(/([（【《])\s+/g, '$1')
    .trim();
}

function wrapSubtitleText(text, maxChars = 32) {
  const normalized = normalizeSubtitleText(text);
  if (normalized.length <= maxChars) {
    return normalized;
  }
  const lines = [];
  let rest = normalized;
  while (rest.length > maxChars) {
    let splitAt = -1;
    const search = rest.slice(0, maxChars + 1);
    for (const mark of ['。', '！', '？', '；', '，', '、', ' ']) {
      const index = search.lastIndexOf(mark);
      if (index >= Math.floor(maxChars * 0.55)) {
        splitAt = index + (mark === ' ' ? 0 : 1);
        break;
      }
    }
    if (splitAt <= 0) {
      splitAt = maxChars;
    }
    lines.push(rest.slice(0, splitAt).trim());
    rest = rest.slice(splitAt).trim();
  }
  if (rest) {
    lines.push(rest);
  }
  return lines.join('\n');
}

function parseJsonObject(content) {
  const trimmed = content.trim();
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1].trim() : trimmed;

  try {
    return JSON.parse(candidate);
  } catch {
    const firstObject = candidate.indexOf('{');
    const lastObject = candidate.lastIndexOf('}');
    if (firstObject >= 0 && lastObject > firstObject) {
      return JSON.parse(candidate.slice(firstObject, lastObject + 1));
    }
    const firstArray = candidate.indexOf('[');
    const lastArray = candidate.lastIndexOf(']');
    if (firstArray >= 0 && lastArray > firstArray) {
      return JSON.parse(candidate.slice(firstArray, lastArray + 1));
    }
    throw new Error('Kimi 返回内容不是 JSON。');
  }
}

function safeErrorMessage(text) {
  try {
    const data = JSON.parse(text);
    return data.error?.message || data.message || text.slice(0, 200);
  } catch {
    return text.slice(0, 200);
  }
}

function runCommand(command, commandArgs, options = {}) {
  return new Promise((resolve, reject) => {
    const quiet = Boolean(options.quiet);
    const child = spawn(command, commandArgs, { stdio: ['ignore', quiet ? 'pipe' : 'inherit', quiet ? 'pipe' : 'inherit'] });
    let tail = '';
    if (quiet) {
      const collect = (chunk) => {
        tail = `${tail}${chunk.toString()}`.slice(-4000);
      };
      child.stdout.on('data', collect);
      child.stderr.on('data', collect);
    }
    child.on('error', reject);
    child.on('close', (code) => {
      if (code === 0) {
        resolve();
      } else {
        const details = tail.trim() ? `\n${tail.trim()}` : '';
        reject(new Error(`${path.basename(command)} 退出码 ${code}${details}`));
      }
    });
  });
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

function positiveInt(value, fallback) {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? Math.floor(number) : fallback;
}

function findWhisperCli() {
  for (const candidate of ['/opt/homebrew/bin/whisper-cli', '/usr/local/bin/whisper-cli']) {
    if (existsSync(candidate)) {
      return candidate;
    }
  }
  return 'whisper-cli';
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
