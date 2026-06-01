import fs from 'node:fs/promises';
import path from 'node:path';

export async function loadSidecarTranscript(videoPath) {
  const parsed = path.parse(videoPath);
  const candidates = [
    path.join(parsed.dir, `${parsed.name}.srt`),
    path.join(parsed.dir, `${parsed.name}.deepseek.srt`),
    path.join(parsed.dir, `${parsed.name}.draft.srt`),
  ];

  for (const candidate of candidates) {
    try {
      const content = await fs.readFile(candidate, 'utf8');
      const segments = parseSrt(content);
      if (!segments.length) continue;
      return {
        source: path.basename(candidate),
        text: segments.map((segment) => segment.text).join('\n'),
        segments,
      };
    } catch {
      // Try the next sidecar candidate.
    }
  }

  return null;
}

export function parseSrt(input) {
  return String(input || '')
    .replace(/\r/g, '')
    .split(/\n{2,}/)
    .map((block) => block.trim())
    .filter(Boolean)
    .map((block) => {
      const lines = block.split('\n');
      const match = (lines[1] || '').match(/^(.+?)\s*-->\s*(.+)$/);
      if (!match) return null;
      const start = parseTimestamp(match[1]);
      const end = parseTimestamp(match[2]);
      const text = lines.slice(2).join(' ').replace(/\s+/g, ' ').trim();
      if (!text) return null;
      return {
        start,
        duration: Math.max(0, end - start),
        text,
      };
    })
    .filter(Boolean);
}

function parseTimestamp(value) {
  const match = String(value || '').match(/(?:(\d+):)?(\d+):(\d+)[,.](\d+)/);
  if (!match) return 0;
  const hours = Number(match[1] || 0);
  const minutes = Number(match[2] || 0);
  const seconds = Number(match[3] || 0);
  const millis = Number(String(match[4] || '0').padEnd(3, '0').slice(0, 3));
  return hours * 3600 + minutes * 60 + seconds + millis / 1000;
}
