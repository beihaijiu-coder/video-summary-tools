import { cleanSubtitleText } from './subtitles.js';

const BIBIGPT_HEADERS = {
  'User-Agent':
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125 Safari/537.36',
  Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
};

export function isBibiGptContentUrl(url) {
  try {
    const parsed = new URL(url);
    return /(^|\.)bibigpt\.co$/.test(parsed.hostname) && parsed.pathname.startsWith('/content/');
  } catch {
    return false;
  }
}

export function getBibiGptContentId(url) {
  try {
    const parsed = new URL(url);
    const match = parsed.pathname.match(/\/content\/([^/?#]+)/);
    return match?.[1] || '';
  } catch {
    return '';
  }
}

export async function fetchBibiGptBundle(url) {
  const response = await fetch(url, {
    headers: BIBIGPT_HEADERS,
  });

  if (!response.ok) {
    throw new Error(`BibiGPT 内容页获取失败：${response.status}`);
  }

  const html = await response.text();
  const pageData = parseNextData(html);
  const pageProps = pageData.props?.pageProps || {};
  const queries = pageProps.trpcState?.json?.queries || pageProps.dehydratedState?.queries || [];
  const info = findContentInfo(queries) || {};
  const cachedSubtitles = findCachedSubtitles(queries);
  const segments = cachedSubtitles.length
    ? normalizeBibiGptSegments(cachedSubtitles)
    : await fetchSubtitleUrlSegments(info.subtitleUrl, info.url || url);

  if (!segments.length) {
    throw new Error('这个 BibiGPT 内容页没有公开缓存字幕。');
  }

  const contentId = pageProps.contentId || getBibiGptContentId(url);
  const duration = Number(info.duration || segments.at(-1)?.start + segments.at(-1)?.duration || 0);
  const video = {
    id: info.id || contentId,
    title: info.title || pageProps.metaHead?.title || extractHtmlTitle(html) || 'BibiGPT 内容',
    url: info.url || url,
    thumbnail: normalizeAssetUrl(info.cover || ''),
    duration,
    uploader: info.author || 'BibiGPT',
    service: info.type ? `bibigpt-${info.type}` : 'bibigpt',
    bibigptContentId: contentId,
    subtitleUrl: normalizeAssetUrl(info.subtitleUrl || ''),
  };

  return {
    video,
    transcript: {
      source: cachedSubtitles.length ? 'bibigpt-cached-subtitles' : 'bibigpt-subtitle-url',
      language: info.rawLang || 'zh-CN',
      text: segments.map((segment) => segment.text).join(' ').replace(/\s+/g, ' ').trim(),
      segments,
    },
  };
}

function parseNextData(html) {
  const match = html.match(/<script id="__NEXT_DATA__" type="application\/json">([\s\S]*?)<\/script>/);
  if (!match) {
    throw new Error('BibiGPT 页面没有找到 Next.js 数据。');
  }

  return JSON.parse(match[1]);
}

function findContentInfo(queries) {
  const infoQuery = queries.find((query) => {
    const key = JSON.stringify(query.queryKey || '');
    const data = query.state?.data;
    return key.includes('"content","info"') || (data?.title && (data?.subtitleUrl || data?.url || data?.cover));
  });

  return infoQuery?.state?.data || null;
}

function findCachedSubtitles(queries) {
  const subtitleQuery = queries.find((query) => {
    const key = JSON.stringify(query.queryKey || '');
    return key.includes('"content","cachedSubtitles"') || Array.isArray(query.state?.data?.subtitles);
  });

  return subtitleQuery?.state?.data?.subtitles || [];
}

function normalizeBibiGptSegments(subtitles) {
  return subtitles
    .map((item) => {
      const start = Number(item.startTime ?? item.from ?? 0);
      const end = Number(item.end ?? item.to ?? start);
      return {
        start,
        duration: Math.max(0, end - start),
        text: cleanSubtitleText(item.text || item.content || ''),
      };
    })
    .filter((segment) => segment.text);
}

async function fetchSubtitleUrlSegments(url, referer) {
  const subtitleUrl = normalizeAssetUrl(url || '');
  if (!subtitleUrl) return [];

  const response = await fetch(subtitleUrl, {
    headers: {
      ...BIBIGPT_HEADERS,
      Referer: referer || 'https://www.bilibili.com/',
    },
  });

  if (!response.ok) return [];

  const json = await response.json();
  return normalizeBibiGptSegments(json.body || json.subtitles || []);
}

function normalizeAssetUrl(url) {
  if (!url) return '';
  if (url.startsWith('//')) return `https:${url}`;
  if (url.startsWith('http://')) return `https://${url.slice('http://'.length)}`;
  return url;
}

function extractHtmlTitle(html) {
  const match = html.match(/<title>([\s\S]*?)<\/title>/i);
  return match ? match[1].replace(/\s+/g, ' ').trim() : '';
}
