export function buildLocalFallback({ video, transcript, frames }) {
  const sentences = splitSentences(transcript.text || video.description || '').slice(0, 8);
  const bullets = sentences.length
    ? sentences.slice(0, 5)
    : ['当前没有可用字幕。填入 OPENAI_API_KEY 后，系统会用关键帧生成视觉化总结。'];

  return {
    summary: {
      overview: sentences[0] || `${video.title}：已完成视频抓取和关键帧抽取，等待配置 AI Key 后生成正式总结。`,
      bullets,
      chapters: buildFallbackChapters(transcript.segments || []),
      keywords: ['视频总结', '字幕分析', '关键帧', '视觉化总结'],
    },
    visual: {
      overview: frames.length
        ? `已抽取 ${frames.length} 张关键帧。当前处于无 API Key 降级模式，页面会展示画面证据；配置 Key 后会识别幻灯片、图表、演示步骤和关键场景。`
        : '未抽取到关键帧。',
      visualTakeaways: frames.length
        ? ['关键帧链路已跑通', '可用于无字幕视频的视觉证据采样', '配置视觉模型后会生成图文并茂总结']
        : [],
      moments: frames.map((frame) => ({
        time: formatTime(frame.timestamp),
        title: `关键帧 ${frame.index}`,
        description: '已抽取画面，等待视觉模型识别其中的文字、图表、场景或操作。',
        frameIndex: frame.index,
      })),
      missingContext: ['未检测到 OPENAI_API_KEY，因此未调用真正的多模态模型。'],
    },
  };
}

export function buildTranscriptFallback({ video, transcript }) {
  const sentences = splitSentences(transcript.text || '').slice(0, 8);
  return {
    summary: {
      overview:
        sentences[0] ||
        transcript.error ||
        `${video.title}：没有抓到可用字幕。这个模式只做网页字幕总结，不下载视频。`,
      chapters: buildFallbackChapters(transcript.segments || []),
      keywords: ['网页字幕总结', 'YouTube 字幕', 'AI 摘要'],
    },
  };
}

export function buildVisualFallback({ video, frames }) {
  return {
    visual: {
      overview: frames.length
        ? `已从「${video.title}」抽取 ${frames.length} 张关键帧。当前处于无 API Key 降级模式，配置 Key 后会识别幻灯片、图表、操作演示和关键场景。`
        : '未抽取到关键帧。',
      visualTakeaways: frames.length
        ? ['本地视频上传成功', '关键帧抽取链路已跑通', '配置视觉模型后可生成图文并茂的画面总结']
        : [],
      moments: frames.map((frame) => ({
        time: formatTime(frame.timestamp),
        title: `关键帧 ${frame.index}`,
        description: '已抽取画面，等待视觉模型识别其中的文字、图表、场景或操作。',
        frameIndex: frame.index,
      })),
      missingContext: ['未检测到 OPENAI_API_KEY，因此未调用真正的多模态模型。'],
    },
  };
}

function splitSentences(text) {
  return (text || '')
    .replace(/\s+/g, ' ')
    .split(/(?<=[。！？!?])|(?<=\.)\s+/)
    .map((item) => item.trim())
    .filter((item) => item.length > 8);
}

function buildFallbackChapters(segments) {
  if (!segments.length) return [];
  const step = Math.max(1, Math.floor(segments.length / 5));
  return segments.filter((_, index) => index % step === 0).slice(0, 5).map((segment) => ({
    time: formatTime(segment.start),
    title: segment.text.slice(0, 28),
    subtitle: segment.text,
    summary: segment.text,
  }));
}

function formatTime(seconds) {
  const safe = Math.max(0, Number(seconds || 0));
  const h = Math.floor(safe / 3600);
  const m = Math.floor((safe % 3600) / 60);
  const s = Math.floor(safe % 60);
  if (h) return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  return `${m}:${String(s).padStart(2, '0')}`;
}
