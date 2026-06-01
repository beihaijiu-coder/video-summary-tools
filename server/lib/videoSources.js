import { fetchBibiGptBundle, getBibiGptContentId, isBibiGptContentUrl } from './bibigpt.js';
import { fetchBilibiliBundle, getBilibiliVideoId, isBilibiliUrl } from './bilibili.js';
import { getVideoId as getYoutubeVideoId, fetchYoutubeBundle } from './youtube.js';

export async function fetchVideoBundle(url) {
  if (isBibiGptContentUrl(url)) {
    return fetchBibiGptBundle(url);
  }

  if (getYoutubeVideoId(url)) {
    return fetchYoutubeBundle(url);
  }

  if (isBilibiliUrl(url)) {
    return fetchBilibiliBundle(url);
  }

  throw new Error('目前支持 YouTube、B站 视频链接，以及 BibiGPT 内容页链接。');
}

export async function getSupportedVideoId(url) {
  if (isBibiGptContentUrl(url)) return getBibiGptContentId(url);
  const youtubeId = getYoutubeVideoId(url);
  if (youtubeId) return youtubeId;
  if (isBilibiliUrl(url)) return await getBilibiliVideoId(url);
  return '';
}
