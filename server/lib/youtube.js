import { YoutubeTranscript } from 'youtube-transcript';
import { cleanSubtitleText } from './subtitles.js';

export function getVideoId(url) {
  try {
    const parsed = new URL(url);
    if (parsed.hostname.includes('youtu.be')) {
      return parsed.pathname.replace('/', '') || '';
    }
    if (parsed.hostname.includes('youtube.com')) {
      return parsed.searchParams.get('v') || '';
    }
    return '';
  } catch {
    return '';
  }
}

export async function fetchYoutubeBundle(url) {
  const videoId = getVideoId(url);
  const [meta, transcript] = await Promise.all([
    fetchYoutubeMetadata(url, videoId),
    fetchYoutubeTranscript(url),
  ]);

  return {
    video: {
      id: videoId,
      title: meta.title || `YouTube ${videoId}`,
      url,
      thumbnail: meta.thumbnail_url || `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`,
      duration: 0,
      uploader: meta.author_name || '',
    },
    transcript,
  };
}

async function fetchYoutubeMetadata(url, videoId) {
  try {
    const response = await fetch(`https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(url)}`);
    if (!response.ok) throw new Error('oEmbed failed');
    return await response.json();
  } catch {
    return {
      title: `YouTube ${videoId}`,
      thumbnail_url: `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`,
      author_name: '',
    };
  }
}

async function fetchYoutubeTranscript(url) {
  const candidates = ['zh-Hans', 'zh-CN', 'zh', 'en'];
  let lastError;

  for (const lang of candidates) {
    try {
      const rows = await YoutubeTranscript.fetchTranscript(url, { lang });
      const segments = rows
        .map((row) => ({
          start: Number(row.offset || 0) / 1000,
          duration: Number(row.duration || 0) / 1000,
          text: cleanSubtitleText(row.text || ''),
        }))
        .filter((segment) => segment.text);

      if (segments.length) {
        return {
          source: 'youtube-transcript',
          language: lang,
          text: segments.map((segment) => segment.text).join(' ').replace(/\s+/g, ' ').trim(),
          segments,
        };
      }
    } catch (error) {
      lastError = error;
    }
  }

  return {
    source: 'none',
    language: '',
    text: '',
    segments: [],
    error: lastError?.message || '',
  };
}
