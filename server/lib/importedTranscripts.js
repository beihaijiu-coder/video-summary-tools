const importedTranscripts = new Map();

export function saveImportedTranscript(video, transcript) {
  const key = normalizeVideoKey(video?.id || video?.bvid || '');
  if (!key) {
    throw new Error('导入失败：缺少 B站 BV 号。');
  }

  const payload = {
    video: {
      ...video,
      id: key,
      service: 'bilibili',
    },
    transcript: {
      ...transcript,
      source: transcript?.source || 'bilibili-browser-import',
      text:
        transcript?.text ||
        (transcript?.segments || [])
          .map((segment) => segment.text)
          .join(' ')
          .replace(/\s+/g, ' ')
          .trim(),
      segments: transcript?.segments || [],
    },
    importedAt: Date.now(),
  };

  importedTranscripts.set(key, payload);
  return payload;
}

export function getImportedTranscript(videoId) {
  return importedTranscripts.get(normalizeVideoKey(videoId));
}

function normalizeVideoKey(value) {
  return String(value || '').trim();
}
