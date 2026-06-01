const linkForm = document.querySelector('#linkForm');
const uploadForm = document.querySelector('#uploadForm');
const urlInput = document.querySelector('#videoUrl');
const videoFile = document.querySelector('#videoFile');
const subtitleFile = document.querySelector('#subtitleFile');
const localVideoPath = document.querySelector('#localVideoPath');
const uploadContext = document.querySelector('#uploadContext');
const linkButton = document.querySelector('#linkButton');
const uploadButton = document.querySelector('#uploadButton');
const progress = document.querySelector('#progress');
const progressText = document.querySelector('#progressText');
const result = document.querySelector('#result');
const emptyState = document.querySelector('#emptyState');
const modeStatus = document.querySelector('#modeStatus');
const timelineControls = document.querySelector('#timelineControls');
const subtitleGroupRange = document.querySelector('#subtitleGroupRange');
const subtitleGroupValue = document.querySelector('#subtitleGroupValue');

let activeChapters = [];
let activeTranscript = null;
let activeResultKind = '';
let subtitleGroupSize = Number(localStorage.getItem('subtitleGroupSize') || subtitleGroupRange.value || 5);
subtitleGroupRange.value = String(subtitleGroupSize);
subtitleGroupValue.textContent = `${subtitleGroupSize}条`;

subtitleGroupRange.addEventListener('input', () => {
  subtitleGroupSize = Number(subtitleGroupRange.value);
  localStorage.setItem('subtitleGroupSize', String(subtitleGroupSize));
  subtitleGroupValue.textContent = `${subtitleGroupSize}条`;
  if (activeResultKind === 'visual' && !activeChapters.length) {
    renderTranscriptSegments(activeTranscript);
  } else {
    renderChapters(activeChapters);
  }
});

linkForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  setLoading(true, '正在抓取字幕并生成总结');

  try {
    const response = await fetch('/api/summarize-url', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        url: urlInput.value.trim(),
        language: 'zh-CN',
      }),
    });

    const payload = await response.json();
    if (!response.ok) throw new Error(payload.error || '解析失败');
    renderResult(payload, 'summary');
  } catch (error) {
    renderError(error);
  } finally {
    setLoading(false);
  }
});

uploadForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  const localPath = localVideoPath.value.trim();
  const selectedFile = videoFile.files[0];
  setLoading(true, localPath ? '正在读取本地视频、抽取关键帧并分析画面' : '正在上传视频、抽取关键帧并分析画面');

  try {
    let response;
    if (localPath) {
      response = await fetch('/api/analyze-local-video', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          path: localPath,
          context: uploadContext.value.trim(),
          language: 'zh-CN',
        }),
      });
    } else {
      if (!selectedFile) {
        throw new Error('请选择视频文件，或填写本机视频路径。');
      }

      const body = new FormData();
      body.append('video', selectedFile);
      if (subtitleFile.files[0]) {
        body.append('subtitle', subtitleFile.files[0]);
      }
      body.append('context', uploadContext.value.trim());
      body.append('language', 'zh-CN');

      response = await fetch('/api/analyze-upload', {
        method: 'POST',
        body,
      });
    }

    const payload = await response.json();
    if (!response.ok) throw new Error(payload.error || '视觉分析失败');
    renderResult(payload, 'visual');
  } catch (error) {
    renderError(error);
  } finally {
    setLoading(false);
  }
});

function setLoading(isLoading, text = '正在处理内容') {
  linkButton.disabled = isLoading;
  uploadButton.disabled = isLoading;
  linkButton.textContent = isLoading ? '处理中' : '总结字幕';
  uploadButton.textContent = isLoading ? '处理中' : '视觉分析';
  progressText.textContent = text;
  progress.hidden = !isLoading;
  if (isLoading) {
    result.hidden = true;
    emptyState.hidden = true;
    modeStatus.textContent = '处理中';
  }
}

function renderResult(data, kind) {
  result.hidden = false;
  emptyState.hidden = true;
  activeResultKind = kind;
  activeTranscript = data.transcript || null;
  modeStatus.textContent =
    data.mode === 'no-subtitle'
      ? '未找到公开字幕'
      : data.mode === 'deepseek'
        ? 'DeepSeek 已完成'
        : data.mode === 'ocr-deepseek'
          ? 'OCR + DeepSeek 已完成'
          : data.mode === 'ai-vision'
            ? '视觉模型已完成'
        : data.mode === 'ai'
          ? 'AI 已完成'
          : '本地降级结果';

  setText('#videoTitle', data.video?.title || '未命名视频');
  setText('#uploader', data.video?.uploader || data.video?.service || '');
  setText('#videoMeta', `${formatDuration(data.video?.duration)} · ${data.elapsedMs || 0}ms`);

  const sourceNotice = document.querySelector('#sourceNotice');
  const transcriptNotice = data.transcript?.error || (data.transcript?.source ? `字幕上下文：${data.transcript.source}` : '');
  sourceNotice.hidden = !transcriptNotice;
  sourceNotice.textContent = transcriptNotice;

  const thumbnail = document.querySelector('#thumbnail');
  thumbnail.src = data.video?.thumbnail || '';
  thumbnail.hidden = !data.video?.thumbnail;

  const hasSummary = Boolean(data.summary);
  const hasTranscriptRows = Boolean(data.transcript?.segments?.length);
  const shouldShowTranscript = hasSummary || kind === 'visual';
  document.querySelector('#chaptersSection').hidden = !shouldShowTranscript;
  timelineControls.hidden = !shouldShowTranscript;
  if (hasSummary) {
    setTimelineHeading('时间线', '原始字幕 / 对应总结');
    activeChapters = data.summary?.chapters || [];
    renderChapters(activeChapters);
  } else if (kind === 'visual') {
    setTimelineHeading('原始字幕', hasTranscriptRows ? '视频字幕 / 按时间分组' : '未提供字幕');
    activeChapters = [];
    renderTranscriptSegments(activeTranscript);
  } else {
    activeChapters = [];
  }

  const hasVisual = Boolean(data.visual);
  document.querySelector('.visual-pane').hidden = !hasVisual;
  document.querySelector('#visualSection').hidden = !hasVisual;
  document.querySelector('#framesSection').hidden = !hasVisual;
  if (hasVisual) {
    setText('#visualOverview', data.visual?.overview || '无视觉化总结。');
    renderList('#visualTakeaways', data.visual?.visualTakeaways || []);
    renderFrames(data.frames || [], data.visual?.moments || []);
  }

  document.querySelector('.result-layout').dataset.kind = kind;
}

function setTimelineHeading(title, subtitle) {
  setText('#timelineTitle', title);
  setText('#timelineSubtitle', subtitle);
}

function renderError(error) {
  result.hidden = true;
  emptyState.hidden = false;
  modeStatus.textContent = '解析失败';
  emptyState.innerHTML = `
    <div class="scanline error"></div>
    <div>
      <p class="eyebrow">Error</p>
      <h2>${escapeHtml(error.message)}</h2>
    </div>
  `;
}

function renderChapters(chapters) {
  const target = document.querySelector('#chapters');
  target.innerHTML = '';

  if (!chapters.length) {
    target.innerHTML = '<p class="muted">暂无时间线。</p>';
    return;
  }

  for (const chapter of chapters) {
    const item = document.createElement('div');
    item.className = 'timeline-item';
    item.innerHTML = `
      <div class="chapter-head">
        <time>${escapeHtml(chapter.time || '')}</time>
        <strong>${escapeHtml(chapter.title || '')}</strong>
      </div>
      <div class="chapter-body">
        <div class="chapter-split">
          <section>
            <span class="chapter-label">原始字幕</span>
            ${renderSubtitleRows(chapter)}
          </section>
          <section>
            <span class="chapter-label">对应总结</span>
            ${renderChapterNotes(chapter)}
          </section>
        </div>
      </div>
    `;
    target.appendChild(item);
  }
}

function renderChapterNotes(chapter) {
  const details = normalizeTextList(chapter.details || chapter.keyPoints || chapter.points);
  const quotes = normalizeTextList(chapter.quotes);
  const summary = chapter.summary || chapter.detail || '';
  const insight = chapter.insight || '';

  return `
    <div class="chapter-notes">
      ${summary ? `<p class="chapter-summary">${escapeHtml(summary)}</p>` : ''}
      ${
        details.length
          ? `
            <div class="note-block">
              <span>关键点</span>
              <ul>${details.map((detail) => `<li>${escapeHtml(detail)}</li>`).join('')}</ul>
            </div>
          `
          : ''
      }
      ${insight ? `<p class="chapter-insight"><strong>洞察</strong>${escapeHtml(insight)}</p>` : ''}
      ${
        quotes.length
          ? `
            <div class="note-block quotes">
              <span>原话</span>
              ${quotes.map((quote) => `<blockquote>${escapeHtml(quote)}</blockquote>`).join('')}
            </div>
          `
          : ''
      }
    </div>
  `;
}

function renderSubtitleRows(chapter) {
  const rows = Array.isArray(chapter.subtitleSegments) ? chapter.subtitleSegments : [];
  if (rows.length) {
    const groupedRows = groupSubtitleRows(rows, subtitleGroupSize);
    return `
      <div class="subtitle-rows">
        ${groupedRows
          .map(
            (row) => `
              <p class="subtitle-row">
                <time>${escapeHtml(row.time || '')}</time>
                <span>${escapeHtml(row.text || '')}</span>
              </p>
            `,
          )
          .join('')}
      </div>
    `;
  }

  return `<p class="subtitle-fallback">${escapeHtml(chapter.subtitle || chapter.detail || '')}</p>`;
}

function renderTranscriptSegments(transcript) {
  const target = document.querySelector('#chapters');
  const rows = normalizeTranscriptRows(transcript?.segments || []);
  target.innerHTML = '';

  if (!rows.length) {
    target.innerHTML = `
      <div class="transcript-empty">
        <strong>没有可显示的原始字幕</strong>
        <p>如果用“上传视频”，浏览器不会把同目录字幕一起传给服务器。请选择同名 .srt 字幕文件，或使用“本机路径”分析同目录已有 .srt 的视频。</p>
      </div>
    `;
    return;
  }

  const groupedRows = groupSubtitleRows(rows, subtitleGroupSize);
  target.innerHTML = `
    <div class="raw-transcript">
      ${groupedRows
        .map(
          (row) => `
            <p class="subtitle-row">
              <time>${escapeHtml(row.time || '')}</time>
              <span>${escapeHtml(row.text || '')}</span>
            </p>
          `,
        )
        .join('')}
    </div>
  `;
}

function normalizeTranscriptRows(segments) {
  return segments
    .map((segment) => ({
      time: formatDuration(segment.start),
      text: String(segment.text || '').trim(),
    }))
    .filter((row) => row.text);
}

function groupSubtitleRows(rows, groupSize) {
  const size = Math.max(1, Number(groupSize || 1));
  if (size === 1) return rows;

  const grouped = [];
  for (let index = 0; index < rows.length; index += size) {
    const chunk = rows.slice(index, index + size);
    grouped.push({
      time: chunk[0]?.time || '',
      text: chunk.map((row) => row.text).filter(Boolean).join(' '),
    });
  }
  return grouped;
}

function renderFrames(frames, moments) {
  const target = document.querySelector('#frames');
  const frameCount = document.querySelector('#frameCount');
  target.innerHTML = '';
  frameCount.textContent = `${frames.length} 张`;

  if (!frames.length) {
    target.innerHTML = '<p class="muted">暂无关键帧。</p>';
    return;
  }

  const momentsByIndex = new Map(moments.map((moment) => [Number(moment.frameIndex), moment]));
  for (const frame of frames) {
    const moment = momentsByIndex.get(Number(frame.index));
    const card = document.createElement('figure');
    card.className = 'frame-card';
    card.innerHTML = `
      <img src="${escapeHtml(frame.url)}" alt="" />
      <figcaption>
        <time>${formatDuration(frame.timestamp)}</time>
        <strong>${escapeHtml(moment?.title || `关键帧 ${frame.index}`)}</strong>
        <span>${escapeHtml(moment?.description || '等待视觉模型识别。')}</span>
        ${frame.ocrText ? `<small>${escapeHtml(frame.ocrText).slice(0, 220)}</small>` : ''}
      </figcaption>
    `;
    target.appendChild(card);
  }
}

function renderList(selector, items) {
  const target = document.querySelector(selector);
  target.innerHTML = '';
  for (const item of items) {
    const li = document.createElement('li');
    li.textContent = item;
    target.appendChild(li);
  }
}

function normalizeTextList(value) {
  if (!value) return [];
  if (Array.isArray(value)) return value.map((item) => String(item || '').trim()).filter(Boolean);
  return [String(value).trim()].filter(Boolean);
}

function setText(selector, text) {
  document.querySelector(selector).textContent = text || '';
}

function formatDuration(seconds) {
  const safe = Math.max(0, Number(seconds || 0));
  const h = Math.floor(safe / 3600);
  const m = Math.floor((safe % 3600) / 60);
  const s = Math.floor(safe % 60);
  if (h) return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  return `${m}:${String(s).padStart(2, '0')}`;
}

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}
