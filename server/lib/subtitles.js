export function enrichSummaryChaptersWithSubtitles(chapters = [], segments = []) {
  if (!chapters.length || !segments.length) return chapters;

  const transcriptEnd = getTranscriptEnd(segments);
  const normalized = chapters.map((chapter) => ({
    ...chapter,
    startSeconds: parseTime(chapter.time),
  }));

  return normalized.map((chapter, index) => {
    const start = Number.isFinite(chapter.startSeconds) ? chapter.startSeconds : 0;
    const nextStart = normalized[index + 1]?.startSeconds;
    const isLastChapter = index === normalized.length - 1;
    const end =
      Number.isFinite(nextStart) && nextStart > start
        ? nextStart
        : isLastChapter
          ? transcriptEnd
          : start + 75;
    const selected = segments.filter((segment) => {
      const segmentStart = Number(segment.start || 0);
      return segmentStart >= start && segmentStart < end;
    });

    return {
      ...chapter,
      time: formatTime(start),
      title: chapter.title || '',
      subtitle:
        selected
          .map((segment) => segment.text)
          .join('\n')
          .replace(/[ \t]+/g, ' ')
          .trim() || chapter.subtitle || '',
      subtitleSegments: selected.map((segment) => ({
        time: formatTime(segment.start),
        text: segment.text,
      })),
      summary: chapter.summary || chapter.detail || '',
      details: normalizeStringArray(chapter.details || chapter.keyPoints || chapter.points),
      insight: chapter.insight || '',
      quotes: normalizeStringArray(chapter.quotes),
    };
  });
}

export function cleanSubtitleText(text) {
  return String(text || '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&#39;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/\s+/g, ' ')
    .trim();
}

export function formatTime(seconds) {
  const safe = Math.max(0, Number(seconds || 0));
  const h = Math.floor(safe / 3600);
  const m = Math.floor((safe % 3600) / 60);
  const s = Math.floor(safe % 60);
  if (h) return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  return `${m}:${String(s).padStart(2, '0')}`;
}

function parseTime(value = '') {
  if (typeof value === 'number') return value;
  const parts = String(value)
    .trim()
    .split(':')
    .map((part) => Number(part));
  if (parts.some(Number.isNaN)) return 0;
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
  if (parts.length === 2) return parts[0] * 60 + parts[1];
  return parts[0] || 0;
}

function getTranscriptEnd(segments = []) {
  return (
    Math.max(
      ...segments.map((segment) => Number(segment.start || 0) + Math.max(0, Number(segment.duration || 0))),
      0,
    ) + 0.001
  );
}

function normalizeStringArray(value) {
  if (!value) return [];
  if (Array.isArray(value)) return value.map((item) => String(item || '').trim()).filter(Boolean);
  return [String(value).trim()].filter(Boolean);
}
