import OpenAI from 'openai';
import fs from 'node:fs/promises';

const DEEPSEEK_MODEL = process.env.DEEPSEEK_MODEL || 'deepseek-v4-flash';
const OPENAI_MODEL = process.env.OPENAI_MODEL || 'gpt-5-mini';
const VISION_MODEL = process.env.OPENAI_VISION_MODEL || OPENAI_MODEL;

export function hasTextModel() {
  return Boolean(process.env.DEEPSEEK_API_KEY || process.env.OPENAI_API_KEY);
}

export function hasVisionModel() {
  return Boolean(process.env.OPENAI_API_KEY);
}

export async function analyzeVideo({ video, transcript, frames, language }) {
  const summary = transcript ? await summarizeTranscript({ video, transcript, language }) : null;
  const visual = frames.length
    ? await summarizeVisuals({ video, transcript, frames, language })
    : {
        overview: '未抽取到关键帧。',
        moments: [],
        visualTakeaways: [],
      };

  return {
    summary,
    visual,
  };
}

export async function analyzeTranscript({ video, transcript, language }) {
  return {
    summary: await summarizeTranscript({ video, transcript, language }),
  };
}

export async function analyzeUploadedVideo({ video, transcript, frames, language }) {
  return {
    visual: hasVisionModel()
      ? await summarizeVisuals({
          video,
          transcript: transcript || { text: '' },
          frames,
          language,
        })
      : await summarizeFrameOcr({
          video,
          transcript: transcript || { text: '' },
          frames,
          language,
        }),
  };
}

async function summarizeTranscript({ video, transcript, language }) {
  const text = formatTranscriptForPrompt(transcript) || video.description || '';
  const durationSeconds = getTranscriptDuration(transcript);
  const chapterRange = getChapterRange(durationSeconds);

  if (!text.trim()) {
    return {
      overview: '这个视频没有可用字幕。',
      bullets: [],
      chapters: [],
    };
  }

  const prompt = [
    `视频标题：${video.title}`,
    `发布者：${video.uploader || '未知'}`,
    `输出语言：${language || 'zh-CN'}`,
    '',
    '请作为中文视频内容编辑，基于带时间戳的字幕生成结构化总结。',
    '要求：',
    `1. 根据视频长度生成 ${chapterRange} 个时间线章节；time 必须使用字幕里的 mm:ss 或 h:mm:ss。`,
    '2. 每个章节必须覆盖连续内容，章节起点要尽量均匀覆盖整段视频，不要只总结前半段。',
    '3. 每个章节必须包含 summary、details、insight、quotes 字段。',
    '4. summary 用 1-2 句说明这一段主要讲什么。',
    '5. details 输出 3-5 条关键点，包含重要事实、例子、数字、因果关系或操作步骤。',
    '6. insight 输出 1 句更高层的判断：这一段真正想说明什么、有什么风险或启发。',
    '7. quotes 输出 0-2 条短原话，只摘录最能支撑总结的字幕片段，不要编造。',
    '8. subtitle 字段可省略，系统会根据 time 自动补齐完整原始字幕。',
    '9. 保留专有名词、数字、价格、平台名、人物和案例名。',
    '请只输出 JSON，不要 Markdown。JSON 字段：overview:string, chapters:{time:string,title:string,summary:string,details:string[],insight:string,quotes:string[]}[], keywords:string[]。',
    '',
    `字幕：${limitText(text, 70000)}`,
  ].join('\n');

  const output = await callTextModel(prompt);
  return normalizeJson(output, {
    overview: output,
    chapters: [],
    keywords: [],
  });
}

async function summarizeVisuals({ video, transcript, frames, language }) {
  const content = [
    {
      type: 'input_text',
      text: [
        `视频标题：${video.title}`,
        `输出语言：${language || 'zh-CN'}`,
        '',
        '下面是按时间顺序抽取的视频关键帧。请真正阅读画面内容，识别幻灯片、图表、界面操作、人物场景和屏幕上的文字。',
        '结合字幕摘要，但视觉判断优先。请只输出 JSON，不要 Markdown。',
        'JSON 字段：overview:string, visualTakeaways:string[], moments:{time:string,title:string,description:string,frameIndex:number}[], missingContext:string[]。',
        '',
        `字幕节选：${limitText(transcript.text || '', 6000) || '无字幕'}`,
      ].join('\n'),
    },
  ];

  for (const frame of frames) {
    content.push({
      type: 'input_text',
      text: `Frame ${frame.index}, timestamp ${formatTime(frame.timestamp)}`,
    });
    content.push({
      type: 'input_image',
      image_url: await imageToDataUrl(frame.filePath),
      detail: process.env.VISION_IMAGE_DETAIL || 'low',
    });
  }

  const output = await callVisionModel(content, VISION_MODEL);
  return normalizeJson(output, {
    overview: output,
    visualTakeaways: [],
    moments: [],
    missingContext: [],
  });
}

async function summarizeFrameOcr({ video, transcript, frames, language }) {
  const frameNotes = frames
    .map((frame) => {
      const lines = frame.ocrLines?.length ? frame.ocrLines.join('\n') : frame.ocrText || '未识别到画面文字';
      return [`Frame ${frame.index}`, `时间：${formatTime(frame.timestamp)}`, `OCR文字：\n${limitText(lines, 1800)}`].join('\n');
    })
    .join('\n\n');

  const prompt = [
    `视频标题：${video.title}`,
    `输出语言：${language || 'zh-CN'}`,
    '',
    '下面是从本地视频按时间抽取的关键帧，以及 macOS Vision OCR 识别出的画面文字。',
    '请基于这些画面证据生成视觉化视频总结。注意：这不是完整视觉模型，只能可靠分析幻灯片、屏幕文字、标题、表格和界面文字；如果画面缺少文字，请明确说明不确定。',
    '输出要求：',
    '1. overview 用 2-4 句概括视频画面主题和结构。',
    '2. visualTakeaways 输出 5-8 条要点，尽量保留画面中的标题、流程、课程名、日期、工具名。',
    '3. moments 输出 6-12 个关键画面节点，每个节点包含 time、title、description、frameIndex。',
    '4. missingContext 说明仅靠关键帧/OCR无法确认的内容。',
    '请只输出 JSON，不要 Markdown。JSON 字段：overview:string, visualTakeaways:string[], moments:{time:string,title:string,description:string,frameIndex:number}[], missingContext:string[]。',
    '',
    `补充背景：${limitText(transcript.text || '', 3000) || '无'}`,
    '',
    `关键帧 OCR：\n${limitText(frameNotes, 60000)}`,
  ].join('\n');

  const output = await callTextModel(prompt);
  return normalizeJson(output, {
    overview: '已抽取关键帧并完成本机 OCR，但 AI 没有返回合法 JSON。',
    visualTakeaways: [],
    moments: [],
    missingContext: ['当前没有可用的视觉模型，只能基于关键帧 OCR 做有限分析。'],
  });
}

async function callTextModel(prompt, model) {
  const provider = makeTextProvider();
  const request = {
    model: model || provider.model,
    messages: [
      {
        role: 'system',
        content: '你是一个擅长中文视频总结的内容分析助手。输出必须简洁、准确、结构化，并且必须是合法 JSON。',
      },
      {
        role: 'user',
        content: prompt,
      },
    ],
    temperature: 0.2,
    max_tokens: Number(process.env.SUMMARY_MAX_OUTPUT_TOKENS || 8192),
    response_format: { type: 'json_object' },
  };

  try {
    const response = await provider.client.chat.completions.create(request);
    return response.choices?.[0]?.message?.content || '';
  } catch (error) {
    if (!String(error?.message || '').includes('response_format')) {
      throw error;
    }

    const response = await provider.client.chat.completions.create({
      ...request,
      response_format: undefined,
    });
    return response.choices?.[0]?.message?.content || '';
  }
}

async function callVisionModel(content, model) {
  const client = makeOpenAIClient();
  const response = await client.responses.create({
    model,
    instructions: '你是一个擅长视觉化视频总结的多模态分析助手。请关注画面证据，而不是泛泛描述。',
    input: [
      {
        role: 'user',
        content,
      },
    ],
  });

  return response.output_text || '';
}

function makeOpenAIClient() {
  return new OpenAI({
    apiKey: process.env.OPENAI_API_KEY,
    baseURL: process.env.OPENAI_BASE_URL || undefined,
  });
}

function makeTextProvider() {
  if (process.env.DEEPSEEK_API_KEY) {
    return {
      name: 'deepseek',
      model: DEEPSEEK_MODEL,
      client: new OpenAI({
        apiKey: process.env.DEEPSEEK_API_KEY,
        baseURL: process.env.DEEPSEEK_BASE_URL || 'https://api.deepseek.com',
      }),
    };
  }

  return {
    name: 'openai',
    model: OPENAI_MODEL,
    client: new OpenAI({
      apiKey: process.env.OPENAI_API_KEY,
      baseURL: process.env.OPENAI_BASE_URL || undefined,
    }),
  };
}

async function imageToDataUrl(filePath) {
  const buffer = await fs.readFile(filePath);
  return `data:image/jpeg;base64,${buffer.toString('base64')}`;
}

function normalizeJson(raw, fallback) {
  try {
    return JSON.parse(raw);
  } catch {
    const match = raw.match(/\{[\s\S]*\}/);
    if (!match) return fallback;
    try {
      return JSON.parse(match[0]);
    } catch {
      return fallback;
    }
  }
}

function limitText(text, maxLength) {
  if (!text || text.length <= maxLength) return text || '';
  return `${text.slice(0, Math.floor(maxLength * 0.65))}\n...\n${text.slice(-Math.floor(maxLength * 0.35))}`;
}

function formatTime(seconds) {
  const safe = Math.max(0, Number(seconds || 0));
  const m = Math.floor(safe / 60);
  const s = Math.floor(safe % 60);
  return `${m}:${String(s).padStart(2, '0')}`;
}

function formatTranscriptForPrompt(transcript) {
  if (!transcript?.segments?.length) {
    return transcript?.text || '';
  }

  return transcript.segments
    .map((segment) => `${formatTime(segment.start)} ${segment.text}`)
    .join('\n');
}

function getTranscriptDuration(transcript) {
  const segments = transcript?.segments || [];
  if (!segments.length) return 0;
  const last = segments.at(-1);
  return Number(last.start || 0) + Math.max(0, Number(last.duration || 0));
}

function getChapterRange(durationSeconds) {
  const minutes = Math.max(0, Number(durationSeconds || 0)) / 60;
  if (minutes <= 10) return '6-8';
  if (minutes <= 30) return '12-16';
  if (minutes <= 60) return '16-24';
  return '24-32';
}
