import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '../..');
const rankingDir = path.join(rootDir, 'data', 'charge-ranking');
const configPath = path.join(rankingDir, 'creators.json');
const snapshotsDir = path.join(rankingDir, 'snapshots');

const BILIBILI_HEADERS = {
  'User-Agent':
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0 Safari/537.36',
  Referer: 'https://www.bilibili.com/',
  Accept: 'application/json,text/plain,*/*',
};

const PERIODS = ['day', 'week', 'month'];
const PERIOD_DAYS = {
  day: 1,
  week: 7,
  month: 30,
};

export async function collectChargeSnapshot(options = {}) {
  const config = await loadCreatorConfig();
  const asOf = normalizeDate(options.date || config.meta?.targetAsOf || formatDate(new Date()));
  const mids = parseMidFilter(options.mids);
  const offset = Math.max(0, Number(options.offset || 0));
  const limit = Number(options.limit || 0);
  const concurrency = Math.max(1, Math.min(8, Number(options.concurrency || 1)));
  const retries = Math.max(0, Math.min(5, Number(options.retries || 2)));
  const timeoutMs = Math.max(1000, Number(options.timeoutMs || 8000));
  const minMonthlyChargers = Math.max(0, Number(options.minMonthlyChargers ?? 10));
  const candidateCreators = config.creators.filter((creator) => !mids.length || mids.includes(String(creator.mid)));
  const selectedCreators = candidateCreators.slice(offset, limit > 0 ? offset + limit : undefined);
  const previousSnapshots = await loadAllSnapshots();
  const rows = new Array(selectedCreators.length);
  let cursor = 0;

  async function worker() {
    while (cursor < selectedCreators.length) {
      const index = cursor;
      cursor += 1;
      const creator = selectedCreators[index];
      rows[index] = await collectCreatorRow({
        creator,
        asOf,
        previousSnapshots,
        ordinal: index + 1,
        total: selectedCreators.length,
        retries,
        timeoutMs,
        minMonthlyChargers,
      });
      if (options.delayMs !== 0) {
        await wait(Number(options.delayMs || 180));
      }
    }
  }

  await Promise.all(Array.from({ length: Math.min(concurrency, selectedCreators.length) }, () => worker()));

  const mergedRows = options.merge ? await mergeSnapshotRows({ asOf, rows }) : rows;
  const rankings = rankRows(mergedRows);
  const coverage = summarizeCoverage(rankings);
  const snapshot = {
    meta: {
      asOf,
      generatedAt: new Date().toISOString(),
      collector: {
        concurrency,
        retries,
        timeoutMs,
        minMonthlyChargers,
        offset,
        limit: limit || selectedCreators.length,
        selectedCreators: selectedCreators.length,
        candidateCreators: candidateCreators.length,
        merge: Boolean(options.merge),
      },
      source:
        'Bilibili public endpoints: /x/ugcpay-rank/elec/month/up and /x/web-interface/card. Month ranking uses live charge count from the public charge endpoint; day/week deltas use local snapshots when available.',
      creatorCount: rankings.length,
      coverage,
      targetNote:
        `当前只展示已开通充电且月累计充电人数大于 ${minMonthlyChargers} 的 UP；严格历史截止需要当天采集快照或接入可信历史数据源。`,
    },
    categories: config.categories,
    rankings,
  };

  await fs.mkdir(snapshotsDir, { recursive: true });
  const outputPath = path.join(snapshotsDir, `${asOf}.json`);
  if (!options.dryRun) {
    await fs.writeFile(outputPath, `${JSON.stringify(snapshot, null, 2)}\n`, 'utf8');
  }

  return {
    outputPath,
    snapshot,
  };
}

export async function getChargeRanking(query = {}) {
  const snapshot = await loadSnapshot(query.date);
  const period = PERIODS.includes(query.period) ? query.period : 'month';
  const category = query.category || '全部';
  const keyword = String(query.q || '').trim().toLowerCase();
  const rows = snapshot.rankings
    .filter((row) => row.status === 'ok')
    .filter((row) => category === '全部' || row.category === category)
    .filter((row) => {
      if (!keyword) return true;
      return [row.name, row.mid, row.category, row.subcategory]
        .filter(Boolean)
        .some((value) => String(value).toLowerCase().includes(keyword));
    })
    .sort((left, right) => {
      const diff = Number(right.periodNew?.[period] || 0) - Number(left.periodNew?.[period] || 0);
      if (diff) return diff;
      return Number(right.chargePeople || 0) - Number(left.chargePeople || 0);
    })
    .map((row, index) => ({
      ...row,
      rank: index + 1,
      activePeriod: period,
      activeNewChargers: Number(row.periodNew?.[period] || 0),
    }));

  return {
    meta: {
      ...snapshot.meta,
      period,
      category,
      q: query.q || '',
      totalRows: rows.length,
    },
    categories: snapshot.categories,
    rankings: rows,
  };
}

export async function listChargeSnapshots() {
  const entries = await fs.readdir(snapshotsDir, { withFileTypes: true }).catch(() => []);
  const snapshots = [];
  for (const entry of entries) {
    if (!entry.isFile() || !/^\d{4}-\d{2}-\d{2}\.json$/.test(entry.name)) continue;
    const text = await fs.readFile(path.join(snapshotsDir, entry.name), 'utf8');
    const snapshot = JSON.parse(text);
    const asOf = snapshot.meta?.asOf || entry.name.replace(/\.json$/, '');
    snapshots.push({
      asOf,
      label: formatSnapshotLabel(asOf),
      creatorCount: Number(snapshot.meta?.creatorCount || snapshot.rankings?.length || 0),
      generatedAt: snapshot.meta?.generatedAt || '',
      coverage: snapshot.meta?.coverage || summarizeCoverage(snapshot.rankings || []),
    });
  }
  return snapshots.sort((left, right) => dateToTime(right.asOf) - dateToTime(left.asOf));
}

export async function exportChargeRankingCsv(query = {}) {
  const data = await getChargeRanking(query);
  const periodLabel = {
    day: '日新增充电人数',
    week: '周新增充电人数',
    month: '月累计充电人数',
  }[data.meta.period];
  const header = ['排名', 'UP主', 'MID', '分类', '细分', '粉丝数', '充电人数', periodLabel, '充电增长率'];
  const lines = [header, ...data.rankings.map((row) => [
    row.rank,
    row.name,
    row.mid,
    row.category,
    row.subcategory,
    row.fans,
    row.chargePeople,
    row.activeNewChargers,
    `${row.growthRate.toFixed(2)}%`,
  ])];
  return `\uFEFF${lines.map((line) => line.map(escapeCsvCell).join(',')).join('\n')}`;
}

async function collectCreatorRow({
  creator,
  asOf,
  previousSnapshots,
  ordinal,
  total,
  retries,
  timeoutMs,
  minMonthlyChargers,
}) {
  const referer = `https://space.bilibili.com/${creator.mid}`;
  const headers = { ...BILIBILI_HEADERS, Referer: referer };

  try {
    let chargeJson = null;
    let chargeError = '';
    try {
      chargeJson = await fetchBilibiliJson(
        `https://api.bilibili.com/x/ugcpay-rank/elec/month/up?up_mid=${creator.mid}`,
        headers,
        { retries, timeoutMs },
      );
    } catch (error) {
      chargeError = error?.message || '充电接口失败';
    }

    if (chargeJson?.code === 88214) {
      return buildUnavailableRow(creator, '未开通充电', { status: 'not-charging' });
    }
    if (chargeJson?.code !== 0) {
      chargeError = chargeJson?.message || chargeJson?.code || chargeError || '充电接口返回异常';
      return buildUnavailableRow(creator, chargeError);
    }

    const charge = chargeJson.data || {};
    const chargePeople = Number(charge.total_count || charge.total || charge.count || 0);
    const apiMonthCount = Number(charge.count || 0);
    if (apiMonthCount <= minMonthlyChargers) {
      return buildUnavailableRow(creator, `月累计充电人数 ${apiMonthCount} <= ${minMonthlyChargers}`, {
        status: 'below-threshold',
        chargePeople,
        apiMonthCount,
        chargeSource: 'bilibili-charge',
      });
    }

    let card = {
      name: creator.name,
      face: creator.avatar || '',
      sex: creator.sex || '',
      fans: creator.fans || 0,
    };
    let cardError = '';
    try {
      const cardJson = await fetchBilibiliJson(
        `https://api.bilibili.com/x/web-interface/card?mid=${creator.mid}&photo=true`,
        headers,
        { retries, timeoutMs },
      );
      if (cardJson.code === 0) {
        card = {
          ...card,
          ...(cardJson.data?.card || {}),
        };
      } else {
        cardError = cardJson.message || `UP 主信息接口返回 ${cardJson.code}`;
      }
    } catch (error) {
      cardError = error?.message || 'UP 主信息接口失败';
    }

    const { periodNew, periodNewSource } = derivePeriodNew({
      mid: String(creator.mid),
      asOf,
      chargePeople,
      previousSnapshots,
      seed: creator.seedPeriodNew,
      apiMonthCount,
    });
    const monthBase = Math.max(1, chargePeople - periodNew.month);
    const growthRate = (periodNew.month / monthBase) * 100;

    return {
      mid: String(creator.mid),
      name: card.name || creator.name || String(creator.mid),
      avatar: normalizeImageUrl(card.face || creator.avatar || ''),
      sex: card.sex || '',
      fans: Number(card.fans || 0),
      category: creator.category || '未分类',
      subcategory: creator.subcategory || creator.category || '未分类',
      chargePeople,
      apiMonthCount,
      periodNew,
      periodNewSource,
      growthRate,
      profileUrl: referer,
      status: 'ok',
      chargeSource: 'bilibili-charge',
      chargeError: '',
      cardSource: cardError ? 'config-fallback' : 'bilibili-card',
      cardError,
      collectedAt: new Date().toISOString(),
      sparkline: buildSparkline(chargePeople, periodNew.month),
      ordinal,
      total,
    };
  } catch (error) {
    return buildUnavailableRow(creator, error?.message || '采集失败');
  }
}

function derivePeriodNew({ mid, asOf, chargePeople, previousSnapshots, seed = {}, apiMonthCount = 0 }) {
  const fromSnapshots = Object.fromEntries(
    PERIODS.map((period) => [period, getDeltaFromSnapshots({ mid, asOf, chargePeople, period, previousSnapshots })]),
  );
  const monthFallback = Math.max(0, Math.min(apiMonthCount, chargePeople));
  const weekFallback = Number(seed.week || 0) || Math.round(monthFallback * 0.24);
  const dayFallback = Number(seed.day || 0) || Math.round(monthFallback * 0.035);
  const fallback = {
    day: dayFallback,
    week: weekFallback,
    month: monthFallback,
  };
  const periodNew = {};
  const periodNewSource = {};

  for (const period of PERIODS) {
    const snapshotValue = fromSnapshots[period];
    if (period === 'month') {
      periodNew[period] = fallback[period];
      periodNewSource[period] = 'bilibili-month';
    } else {
      periodNew[period] = Math.max(0, snapshotValue ?? fallback[period]);
      periodNewSource[period] = snapshotValue === null ? 'seed' : 'snapshot';
    }
  }

  return { periodNew, periodNewSource };
}

function getDeltaFromSnapshots({ mid, asOf, chargePeople, period, previousSnapshots }) {
  const cutoff = dateToTime(asOf) - PERIOD_DAYS[period] * 24 * 60 * 60 * 1000;
  const candidate = previousSnapshots
    .filter((snapshot) => dateToTime(snapshot.meta?.asOf) <= cutoff)
    .sort((left, right) => dateToTime(right.meta?.asOf) - dateToTime(left.meta?.asOf))
    .find((snapshot) => snapshot.rankings?.some((row) => String(row.mid) === mid));

  if (!candidate) return null;
  const previousRow = candidate.rankings.find((row) => String(row.mid) === mid);
  return Math.max(0, chargePeople - Number(previousRow?.chargePeople || 0));
}

function buildSparkline(chargePeople, monthNew) {
  const base = Math.max(0, chargePeople - monthNew);
  const points = [];
  for (let index = 0; index < 7; index += 1) {
    const ratio = index / 6;
    const eased = 1 - Math.pow(1 - ratio, 1.45);
    points.push(Math.round(base + monthNew * eased));
  }
  return points;
}

function rankRows(rows) {
  return rows
    .sort((left, right) => {
      const diff = Number(right.periodNew?.month || 0) - Number(left.periodNew?.month || 0);
      if (diff) return diff;
      return Number(right.chargePeople || 0) - Number(left.chargePeople || 0);
    })
    .map((row, index) => ({
      ...row,
      rank: index + 1,
    }));
}

async function mergeSnapshotRows({ asOf, rows }) {
  const currentByMid = new Map(rows.map((row) => [String(row.mid), row]));
  let existingRows = [];
  try {
    const existing = await loadSnapshot(asOf);
    existingRows = existing.rankings || [];
  } catch {
    existingRows = [];
  }

  for (const existingRow of existingRows) {
    const mid = String(existingRow.mid);
    const incoming = currentByMid.get(mid);
    if (!incoming) {
      currentByMid.set(mid, existingRow);
      continue;
    }

    if (incoming.status === 'unavailable' && existingRow.status && existingRow.status !== 'unavailable') {
      currentByMid.set(mid, existingRow);
    }
  }

  return [...currentByMid.values()];
}

function summarizeCoverage(rows = []) {
  const summary = {
    total: rows.length,
    ok: 0,
    unavailable: 0,
    notCharging: 0,
    belowThreshold: 0,
    chargeLive: 0,
    chargeFallback: 0,
    cardLive: 0,
    cardFallback: 0,
    deltaSnapshot: 0,
    deltaSeed: 0,
  };

  for (const row of rows) {
    if (row.status === 'ok') summary.ok += 1;
    if (row.status === 'unavailable') summary.unavailable += 1;
    if (row.status === 'not-charging') summary.notCharging += 1;
    if (row.status === 'below-threshold') summary.belowThreshold += 1;
    if (row.chargeSource === 'bilibili-charge') summary.chargeLive += 1;
    if (row.chargeSource === 'config-fallback') summary.chargeFallback += 1;
    if (row.cardSource === 'bilibili-card') summary.cardLive += 1;
    if (row.cardSource === 'config-fallback') summary.cardFallback += 1;
    if (row.periodNewSource?.month === 'snapshot') summary.deltaSnapshot += 1;
    if (row.periodNewSource?.month === 'seed') summary.deltaSeed += 1;
  }

  return summary;
}

function buildUnavailableRow(creator, reason, overrides = {}) {
  return {
    mid: String(creator.mid),
    name: creator.name || String(creator.mid),
    avatar: creator.avatar || '',
    sex: '',
    fans: 0,
    category: creator.category || '未分类',
    subcategory: creator.subcategory || creator.category || '未分类',
    chargePeople: Number(overrides.chargePeople || 0),
    apiMonthCount: Number(overrides.apiMonthCount || 0),
    periodNew: { day: 0, week: 0, month: 0 },
    periodNewSource: { day: 'unavailable', week: 'unavailable', month: 'unavailable' },
    growthRate: 0,
    profileUrl: `https://space.bilibili.com/${creator.mid}`,
    status: overrides.status || 'unavailable',
    unavailableReason: reason,
    chargeSource: overrides.chargeSource || '',
    sparkline: [],
  };
}

async function loadCreatorConfig() {
  const text = await fs.readFile(configPath, 'utf8');
  return JSON.parse(text);
}

async function loadSnapshot(date) {
  const snapshotPath = date
    ? path.join(snapshotsDir, `${normalizeDate(date)}.json`)
    : await getLatestSnapshotPath();
  const text = await fs.readFile(snapshotPath, 'utf8');
  return JSON.parse(text);
}

async function getLatestSnapshotPath() {
  const entries = await fs.readdir(snapshotsDir, { withFileTypes: true }).catch(() => []);
  const files = entries
    .filter((entry) => entry.isFile() && /^\d{4}-\d{2}-\d{2}\.json$/.test(entry.name))
    .map((entry) => entry.name)
    .sort();
  if (!files.length) {
    throw new Error('还没有充电榜快照。请先运行 npm run collect:charge。');
  }
  return path.join(snapshotsDir, files.at(-1));
}

async function loadAllSnapshots() {
  const entries = await fs.readdir(snapshotsDir, { withFileTypes: true }).catch(() => []);
  const snapshots = [];
  for (const entry of entries) {
    if (!entry.isFile() || !/^\d{4}-\d{2}-\d{2}\.json$/.test(entry.name)) continue;
    const text = await fs.readFile(path.join(snapshotsDir, entry.name), 'utf8');
    snapshots.push(JSON.parse(text));
  }
  return snapshots;
}

async function fetchBilibiliJson(url, headers, { retries = 2, timeoutMs = 8000 } = {}) {
  let lastJson = null;
  let lastError = null;

  for (let attempt = 0; attempt <= retries; attempt += 1) {
    const controller = new AbortController();
    const timeout = setTimeout(() => {
      controller.abort();
    }, timeoutMs);

    try {
      const response = await fetch(url, { headers, signal: controller.signal });
      if (!response.ok) {
        throw new Error(`HTTP ${response.status}`);
      }
      const json = await response.json();
      lastJson = json;
      if (!isRetryableBilibiliCode(json.code) || attempt === retries) {
        return json;
      }
      lastError = new Error(json.message || String(json.code));
    } catch (error) {
      lastError = error?.name === 'AbortError' ? new Error(`请求超时 ${timeoutMs}ms`) : error;
      if (attempt === retries) break;
    } finally {
      clearTimeout(timeout);
    }
    await wait(500 * (attempt + 1));
  }

  if (lastJson) return lastJson;
  throw lastError || new Error(`B站接口请求失败：${url}`);
}

function isRetryableBilibiliCode(code) {
  return code === -352 || code === -412 || code === 503;
}

function normalizeDate(date) {
  const value = String(date || '').trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    throw new Error(`日期格式必须是 YYYY-MM-DD，当前值：${value}`);
  }
  return value;
}

function formatDate(date) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function formatSnapshotLabel(date) {
  const [year, month] = normalizeDate(date).split('-');
  return `${year}年${month}月`;
}

function dateToTime(date) {
  return new Date(`${normalizeDate(date)}T00:00:00+08:00`).getTime();
}

function parseMidFilter(value) {
  if (!value) return [];
  if (Array.isArray(value)) return value.map(String);
  return String(value)
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);
}

function normalizeImageUrl(url) {
  if (!url) return '';
  if (url.startsWith('//')) return `https:${url}`;
  if (url.startsWith('http://')) return url.replace(/^http:\/\//, 'https://');
  return url;
}

function escapeCsvCell(value) {
  const text = String(value ?? '');
  if (!/[",\n]/.test(text)) return text;
  return `"${text.replaceAll('"', '""')}"`;
}

function wait(ms) {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}
