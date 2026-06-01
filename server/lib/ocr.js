import { execFile } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '../..');
const ocrScriptPath = path.join(rootDir, 'scripts', 'ocr-frames.swift');

export async function annotateFramesWithOcr(frames = []) {
  if (!frames.length) return frames;

  try {
    const { stdout } = await execFileAsync('swift', [ocrScriptPath, ...frames.map((frame) => frame.filePath)], {
      timeout: Math.max(30000, frames.length * 15000),
      maxBuffer: 1024 * 1024 * 12,
    });
    const results = JSON.parse(stdout || '[]');
    const textByPath = new Map(results.map((result) => [result.path, result]));

    return frames.map((frame) => {
      const ocr = textByPath.get(frame.filePath);
      return {
        ...frame,
        ocrText: cleanOcrText(ocr?.text || ''),
        ocrLines: Array.isArray(ocr?.observations) ? ocr.observations.map(cleanOcrText).filter(Boolean) : [],
      };
    });
  } catch (error) {
    return frames.map((frame) => ({
      ...frame,
      ocrText: '',
      ocrLines: [],
      ocrError: error?.message || 'OCR failed',
    }));
  }
}

function cleanOcrText(text) {
  return String(text || '')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}
