const state = {
  period: 'month',
  date: '2026-05-30',
  category: '全部',
  q: '',
  rows: [],
  categories: ['全部'],
};

const periodTabs = document.querySelectorAll('.period-tab');
const monthSelect = document.querySelector('#monthSelect');
const searchInput = document.querySelector('#searchInput');
const exportButton = document.querySelector('#exportButton');
const dataTitle = document.querySelector('#dataTitle');
const dataMeta = document.querySelector('#dataMeta');
const dataNote = document.querySelector('#dataNote');
const dataCoverage = document.querySelector('#dataCoverage');
const categoryFilter = document.querySelector('#categoryFilter');
const rankList = document.querySelector('#rankList');
const emptyState = document.querySelector('#emptyState');
const periodColumn = document.querySelector('#periodColumn');
const panel = document.querySelector('#analysisPanel');

periodTabs.forEach((button) => {
  button.addEventListener('click', () => {
    state.period = button.dataset.period;
    periodTabs.forEach((item) => item.classList.toggle('is-active', item === button));
    loadRanking();
  });
});

monthSelect.addEventListener('change', () => {
  state.date = monthSelect.value;
  loadRanking();
});

searchInput.addEventListener('input', debounce(() => {
  state.q = searchInput.value.trim();
  loadRanking();
}, 260));

document.querySelector('#panelClose').addEventListener('click', () => {
  panel.hidden = true;
});

loadSnapshots();
loadRanking();

async function loadSnapshots() {
  try {
    const response = await fetch('/api/charge-ranking/snapshots');
    const data = await response.json();
    const snapshots = data.snapshots || [];
    if (!snapshots.length) return;
    monthSelect.innerHTML = snapshots
      .map((snapshot) => `<option value="${escapeHtml(snapshot.date)}">${formatMonth(snapshot.date)}</option>`)
      .join('');
    state.date = snapshots[0].date;
    monthSelect.value = state.date;
  } catch {
    // Keep the static default option.
  }
}

async function loadRanking() {
  rankList.innerHTML = '<div class="loading-row">读取榜单中...</div>';
  emptyState.hidden = true;
  updateExportUrl();

  try {
    const url = new URL('/api/charge-ranking', window.location.origin);
    url.searchParams.set('period', state.period);
    url.searchParams.set('date', state.date);
    if (state.category && state.category !== '全部') url.searchParams.set('category', state.category);
    if (state.q) url.searchParams.set('q', state.q);

    const response = await fetch(url);
    const payload = await response.json();
    if (!response.ok) throw new Error(payload.error || '榜单读取失败');

    state.rows = payload.rankings || payload.rows || [];
    state.categories = payload.categories || ['全部'];
    renderMeta(payload.meta || {});
    renderCategories();
    renderRows();
  } catch (error) {
    rankList.innerHTML = `<div class="loading-row">${escapeHtml(error.message)}</div>`;
  }
}

function renderMeta(meta) {
  const periodName = periodLabel(state.period);
  dataTitle.textContent = `B站 UP 主充电${periodName}`;
  dataMeta.textContent = `${meta.totalRows || state.rows.length || 0} 位 UP · ${meta.asOf || state.date}`;
  dataNote.textContent = meta.targetNote || `数据快照截至 ${meta.asOf || state.date}`;
  periodColumn.textContent = `${periodName.replace('榜', '')}新增`;

  const coverage = meta.coverage || {};
  dataCoverage.innerHTML = [
    ['总计', coverage.total],
    ['可用', coverage.ok],
    ['已开通充电', coverage.chargeLive],
    ['未开通', coverage.notCharging],
    ['不可用', coverage.unavailable],
  ]
    .filter(([, value]) => value !== undefined)
    .map(([label, value]) => `<span>${label}<strong>${formatNumber(value)}</strong></span>`)
    .join('');
}

function renderCategories() {
  categoryFilter.innerHTML = state.categories
    .map(
      (category) => `
        <button class="${category === state.category ? 'is-active' : ''}" type="button" data-category="${escapeHtml(category)}">
          ${escapeHtml(category)}
        </button>
      `,
    )
    .join('');

  categoryFilter.querySelectorAll('button').forEach((button) => {
    button.addEventListener('click', () => {
      state.category = button.dataset.category;
      renderCategories();
      loadRanking();
    });
  });
}

function renderRows() {
  rankList.innerHTML = '';
  emptyState.hidden = state.rows.length > 0;

  for (const row of state.rows) {
    const item = document.createElement('article');
    item.className = 'rank-row';
    item.innerHTML = `
      <div class="rank-cell rank-number">${renderRank(row.rank)}</div>
      <div class="rank-cell creator-cell">
        <img src="${proxyImage(row.avatar)}" alt="" />
        <div>
          <strong>${escapeHtml(row.name || row.mid)}</strong>
          <span>UID ${escapeHtml(row.mid || '')} · ${formatNumber(row.fans || 0)} 粉丝</span>
        </div>
      </div>
      <div class="rank-cell"><span class="category-badge">${escapeHtml(row.category || '未分类')}</span></div>
      <div class="rank-cell numeric strong">${formatNumber(row.chargePeople || 0)}</div>
      <div class="rank-cell numeric accent">${formatNumber(row.activeNewChargers || row.periodNew?.[state.period] || 0)}</div>
      <div class="rank-cell numeric">${formatPercent(row.growthRate)}</div>
      <div class="rank-cell"><button class="analysis-button" type="button">分析</button></div>
    `;
    item.querySelector('.analysis-button').addEventListener('click', () => renderPanel(row));
    rankList.appendChild(item);
  }
}

function renderPanel(row) {
  panel.hidden = false;
  document.querySelector('#panelAvatar').src = proxyImage(row.avatar);
  document.querySelector('#panelRank').textContent = `#${row.rank || '-'}`;
  document.querySelector('#panelName').textContent = row.name || row.mid || 'UP主';
  document.querySelector('#panelCategory').textContent = `${row.category || '未分类'} ${row.subcategory || ''}`.trim();
  document.querySelector('#panelTotal').textContent = formatNumber(row.chargePeople || 0);
  document.querySelector('#panelNewLabel').textContent = `${periodLabel(state.period).replace('榜', '')}新增`;
  document.querySelector('#panelNew').textContent = formatNumber(row.activeNewChargers || row.periodNew?.[state.period] || 0);
  document.querySelector('#spaceLink').href = row.profileUrl || `https://space.bilibili.com/${row.mid}`;

  const sparkline = row.sparkline || [];
  const max = Math.max(...sparkline, 1);
  document.querySelector('#sparkBars').innerHTML = sparkline
    .map((value) => `<span title="${formatNumber(value)}" style="height:${Math.max(6, (value / max) * 100)}%"></span>`)
    .join('');
}

function updateExportUrl() {
  const url = new URL('/api/charge-ranking/export', window.location.origin);
  url.searchParams.set('period', state.period);
  url.searchParams.set('date', state.date);
  if (state.category && state.category !== '全部') url.searchParams.set('category', state.category);
  if (state.q) url.searchParams.set('q', state.q);
  exportButton.href = url.pathname + url.search;
}

function renderRank(rank) {
  if (rank <= 3) return `<span class="rank-ribbon top-${rank}">${rank}</span>`;
  return `<span class="rank-dot">${rank || '-'}</span>`;
}

function proxyImage(url) {
  if (!url) return '';
  return `/api/image-proxy?url=${encodeURIComponent(url)}`;
}

function periodLabel(period) {
  return { day: '日榜', week: '周榜', month: '月榜' }[period] || '月榜';
}

function formatMonth(date) {
  const [year, month] = String(date).split('-');
  return `${year}年${month}月`;
}

function formatNumber(value) {
  return Number(value || 0).toLocaleString('zh-CN');
}

function formatPercent(value) {
  if (!Number.isFinite(Number(value))) return '-';
  return `${Number(value).toFixed(1)}%`;
}

function debounce(fn, wait) {
  let timer;
  return (...args) => {
    clearTimeout(timer);
    timer = setTimeout(() => fn(...args), wait);
  };
}

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}
