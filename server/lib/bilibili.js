import crypto from 'node:crypto';

import { getBrowserCookieHeader } from './browserCookies.js';
import { cleanSubtitleText } from './subtitles.js';

const BILIBILI_HEADERS = {
  'User-Agent':
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0 Safari/537.36',
  Referer: 'https://www.bilibili.com/',
};

const WBI_MIXIN_KEY_TABLE = [
  46, 47, 18, 2, 53, 8, 23, 32, 15, 50, 10, 31, 58, 3, 45, 35, 27, 43, 5, 49, 33, 9, 42, 19, 29,
  28, 14, 39, 12, 38, 41, 13, 37, 48, 7, 16, 24, 55, 40, 61, 26, 17, 0, 1, 60, 51, 30, 4, 22,
  25, 54, 21, 56, 59, 6, 63, 57, 62, 11, 36, 20, 34, 44, 52,
];

const wbiKeyCache = {
  key: '',
  expiresAt: 0,
};

function getBilibiliHeaders(referer = 'https://www.bilibili.com/', cookieHeader = '') {
  return {
    ...BILIBILI_HEADERS,
    Referer: referer,
    ...(cookieHeader || process.env.BILIBILI_COOKIE ? { Cookie: cookieHeader || process.env.BILIBILI_COOKIE } : {}),
  };
}

export function isBilibiliUrl(url) {
  try {
    const parsed = new URL(url);
    return /(^|\.)bilibili\.com$/.test(parsed.hostname) || parsed.hostname === 'b23.tv';
  } catch {
    return false;
  }
}

export async function getBilibiliVideoId(url) {
  const normalizedUrl = await resolveBilibiliUrl(url);
  const parsed = new URL(normalizedUrl);
  const match = parsed.pathname.match(/\/video\/(BV[0-9A-Za-z]+|av\d+)/i);
  if (!match) return '';
  return match[1];
}

export async function fetchBilibiliBundle(url) {
  const normalizedUrl = await resolveBilibiliUrl(url);
  const parsed = new URL(normalizedUrl);
  const id = await getBilibiliVideoId(normalizedUrl);
  const pageNumber = Number(parsed.searchParams.get('p') || 1);

  if (!id) {
    throw new Error('无法识别 B站 视频 ID。请使用 bilibili.com/video/BV... 或 b23.tv 链接。');
  }

  const view = await fetchBilibiliView(id);
  const page = view.pages?.find((item) => Number(item.page) === pageNumber) || view.pages?.[0];
  if (!page?.cid) {
    throw new Error('没有拿到 B站 视频分 P / cid 信息。');
  }

  const video = {
    id: view.bvid || String(view.aid || id),
    title: page.part && view.pages?.length > 1 ? `${view.title} - ${page.part}` : view.title,
    url: normalizedUrl,
    thumbnail: view.pic || '',
    duration: Number(page.duration || view.duration || 0),
    uploader: view.owner?.name || '',
    service: 'bilibili',
    cid: page.cid,
    page: Number(page.page || pageNumber),
  };

  const transcript = await fetchBilibiliTranscript({
    bvid: view.bvid,
    aid: view.aid,
    cid: page.cid,
    referer: normalizedUrl,
    viewSubtitles: view.subtitle?.list || [],
  });

  return { video, transcript };
}

async function resolveBilibiliUrl(url) {
  const parsed = new URL(url);
  if (parsed.hostname !== 'b23.tv') return url;

  const response = await fetch(url, {
    headers: getBilibiliHeaders(),
    redirect: 'follow',
  });

  return response.url || url;
}

async function fetchBilibiliView(id) {
  const params = id.toLowerCase().startsWith('bv') ? `bvid=${encodeURIComponent(id)}` : `aid=${id.replace(/^av/i, '')}`;
  const response = await fetch(`https://api.bilibili.com/x/web-interface/view?${params}`, {
    headers: getBilibiliHeaders(),
  });
  const json = await response.json();
  if (json.code !== 0) {
    throw new Error(json.message || 'B站 视频信息获取失败。');
  }
  return json.data;
}

async function fetchBilibiliTranscript({ bvid, aid, cid, referer, viewSubtitles = [] }) {
  const player = await fetchBilibiliPlayer({ bvid, aid, cid, referer });
  const playerSubtitles = player?.subtitle?.subtitles || [];
  let subtitles = [...playerSubtitles, ...viewSubtitles];
  let selected = chooseBilibiliSubtitle(subtitles);
  let browserCookieError = '';
  let authenticatedSubtitleCount = 0;
  let authenticatedCookieHeader = '';
  let selectedFromAuthenticated = false;

  if (!selected?.subtitle_url) {
    try {
      authenticatedCookieHeader = await getBilibiliCookieHeader();
      if (authenticatedCookieHeader) {
        const authenticatedPlayer = await fetchBilibiliPlayerWbi({
          bvid,
          aid,
          cid,
          referer,
          cookieHeader: authenticatedCookieHeader,
        });
        const authenticatedSubtitles = authenticatedPlayer?.subtitle?.subtitles || [];
        authenticatedSubtitleCount = authenticatedSubtitles.length;
        subtitles = [...authenticatedSubtitles, ...viewSubtitles];
        selected = chooseBilibiliSubtitle(subtitles);
        selectedFromAuthenticated = Boolean(selected?.subtitle_url);
      }
    } catch (error) {
      browserCookieError = error?.message || '读取浏览器 B站登录态失败。';
    }
  }

  if (!selected?.subtitle_url) {
    const pageSubtitleState = await fetchPageSubtitleState(referer);
    const viewSubtitleState = describeSubtitleList(viewSubtitles);
    return {
      source: 'none',
      language: pageSubtitleState?.language || viewSubtitleState?.language || '',
      text: '',
      segments: [],
      error:
        pageSubtitleState?.error ||
        viewSubtitleState?.error ||
        '这个 B站 视频没有公开字幕，或字幕需要登录权限。',
      diagnostics: {
        playerSubtitleCount: playerSubtitles.length,
        viewSubtitleCount: viewSubtitleState?.count || 0,
        viewSubtitleHasEmptyUrl: Boolean(viewSubtitleState?.hasEmptyUrl),
        authenticatedSubtitleCount,
        browserCookieSource: getBilibiliCookieBrowser(),
        browserCookieError,
        pageSubtitleCount: pageSubtitleState?.count || 0,
        pageSubtitleHasEmptyUrl: Boolean(pageSubtitleState?.hasEmptyUrl),
      },
    };
  }

  const subtitleUrl = normalizeSubtitleUrl(selected.subtitle_url);
  const response = await fetch(subtitleUrl, {
    headers: getBilibiliHeaders(referer || 'https://www.bilibili.com/', authenticatedCookieHeader),
  });
  const json = await response.json();
  const segments = (json.body || [])
    .map((item) => ({
      start: Number(item.from || 0),
      duration: Math.max(0, Number(item.to || 0) - Number(item.from || 0)),
      text: cleanSubtitleText(item.content || ''),
    }))
    .filter((segment) => segment.text);

  return {
    source: selectedFromAuthenticated ? 'bilibili-edge-cookie-subtitle' : 'bilibili-subtitle',
    language: selected.lan || '',
    text: segments.map((segment) => segment.text).join(' ').replace(/\s+/g, ' ').trim(),
    segments,
  };
}

function describeSubtitleList(list = []) {
  if (!list.length) return null;

  const hasEmptyUrl = list.some((item) => !item.subtitle_url);
  const first = list[0];
  return {
    count: list.length,
    hasEmptyUrl,
    language: first?.lan || first?.lan_doc || '',
    error: hasEmptyUrl
      ? 'B站视频信息接口检测到字幕条目，但 subtitle_url 为空；通常表示字幕没有公开下载地址、需要登录态，或仅播放器/客户端可用。'
      : '',
  };
}

async function fetchBilibiliPlayer({ bvid, aid, cid, referer }) {
  const idParam = bvid ? `bvid=${encodeURIComponent(bvid)}` : `aid=${aid}`;
  const response = await fetch(`https://api.bilibili.com/x/player/v2?${idParam}&cid=${cid}`, {
    headers: getBilibiliHeaders(referer || 'https://www.bilibili.com/'),
  });
  const json = await response.json();
  if (json.code !== 0) {
    throw new Error(json.message || 'B站 字幕信息获取失败。');
  }
  return json.data;
}

async function fetchBilibiliPlayerWbi({ bvid, aid, cid, referer, cookieHeader }) {
  const params = bvid ? { bvid, cid } : { aid, cid };
  const signedParams = await signWbiParams(params, cookieHeader);
  const response = await fetch(`https://api.bilibili.com/x/player/wbi/v2?${new URLSearchParams(signedParams)}`, {
    headers: getBilibiliHeaders(referer || 'https://www.bilibili.com/', cookieHeader),
  });
  const json = await response.json();
  if (json.code !== 0) {
    throw new Error(json.message || 'B站 WBI 字幕信息获取失败。');
  }
  return json.data;
}

async function signWbiParams(params, cookieHeader) {
  const mixinKey = await getWbiMixinKey(cookieHeader);
  const sortedParams = Object.entries({
    ...params,
    wts: Math.round(Date.now() / 1000),
  })
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([key, value]) => [key, String(value).replace(/[!'()*]/g, '')]);

  const query = new URLSearchParams(sortedParams).toString();
  const wRid = crypto.createHash('md5').update(`${query}${mixinKey}`).digest('hex');
  return {
    ...Object.fromEntries(sortedParams),
    w_rid: wRid,
  };
}

async function getWbiMixinKey(cookieHeader) {
  if (wbiKeyCache.key && Date.now() < wbiKeyCache.expiresAt) {
    return wbiKeyCache.key;
  }

  const response = await fetch('https://api.bilibili.com/x/web-interface/nav', {
    headers: getBilibiliHeaders('https://www.bilibili.com/', cookieHeader),
  });
  const json = await response.json();
  const imageKey = extractWbiImageKey(json.data?.wbi_img?.img_url);
  const subKey = extractWbiImageKey(json.data?.wbi_img?.sub_url);
  const lookup = `${imageKey}${subKey}`;
  const mixinKey = WBI_MIXIN_KEY_TABLE.map((index) => lookup[index]).join('').slice(0, 32);

  if (!mixinKey) {
    throw new Error('B站 WBI 签名 key 获取失败。');
  }

  wbiKeyCache.key = mixinKey;
  wbiKeyCache.expiresAt = Date.now() + 30 * 1000;
  return mixinKey;
}

function extractWbiImageKey(url = '') {
  return url.split('/').pop()?.split('.')[0] || '';
}

async function getBilibiliCookieHeader({ optional = false } = {}) {
  if (process.env.BILIBILI_COOKIE) return process.env.BILIBILI_COOKIE;

  const browser = getBilibiliCookieBrowser();
  if (!browser || browser === 'none') return '';

  try {
    return await getBrowserCookieHeader({
      browser,
      domain: 'bilibili.com',
    });
  } catch (error) {
    if (optional) return '';
    throw error;
  }
}

function getBilibiliCookieBrowser() {
  return String(process.env.BILIBILI_COOKIE_BROWSER || 'edge').trim().toLowerCase();
}

function chooseBilibiliSubtitle(subtitles) {
  const priority = ['zh-CN', 'zh-Hans', 'ai-zh', 'zh', 'en'];
  return (
    priority
      .map((language) => subtitles.find((item) => item.lan === language || item.lan_doc === language))
      .find(Boolean) || subtitles[0]
  );
}

function normalizeSubtitleUrl(url) {
  if (url.startsWith('//')) return `https:${url}`;
  if (url.startsWith('/')) return `https://www.bilibili.com${url}`;
  return url;
}

async function fetchPageSubtitleState(url) {
  if (!url) return null;

  try {
    const response = await fetch(url, {
      headers: getBilibiliHeaders(url),
    });
    const html = await response.text();
    const match = html.match(/"subtitle":\{"allow_submit":[\s\S]*?,"list":(\[[\s\S]*?\])\},"ugc_season"/);
    if (!match) return null;

    const list = JSON.parse(match[1].replace(/\\u002F/g, '/'));
    const hasEmptyUrl = list.some((item) => !item.subtitle_url);
    const first = list[0];
    if (list.length && hasEmptyUrl) {
      return {
        count: list.length,
        hasEmptyUrl,
        language: first?.lan || first?.lan_doc || '',
        error:
          'B站页面检测到字幕条目，但 subtitle_url 为空；通常表示字幕没有公开下载地址、需要登录态，或仅播放器/客户端可用。',
        needsCookie: !process.env.BILIBILI_COOKIE,
      };
    }

    return {
      count: list.length,
      hasEmptyUrl,
      language: first?.lan || first?.lan_doc || '',
    };
  } catch {
    return null;
  }
}
