#!/usr/bin/env node

import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const configPath = path.join(rootDir, 'data', 'charge-ranking', 'creators.json');

const HEADERS = {
  'User-Agent':
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0 Safari/537.36',
  Referer: 'https://www.bilibili.com/',
  Accept: 'application/json,text/plain,*/*',
};

const REGION_RIDS = [
  1, 3, 4, 5, 11, 13, 23, 36, 119, 129, 155, 160, 167, 177, 181, 188, 202, 211, 217, 223, 234,
];

const CATEGORY_RULES = [
  ['美妆', ['美妆', '仿妆']],
  ['美食', ['美食', '田园美食', '美食制作', '美食侦探', '美食测评']],
  ['动物', ['动物', '喵星人', '汪星人', '野生动物']],
  ['汽车', ['汽车', '改装玩车', '新能源车']],
  ['时尚', ['时尚', '穿搭', '服饰', '潮流']],
  ['运动', ['运动', '篮球', '足球', '健身', '竞技体育']],
  ['游戏', ['游戏', '单机游戏', '电子竞技', '手机游戏', '网络游戏', '桌游棋牌']],
  ['数码', ['数码', '摄影摄像', '计算机技术']],
  ['娱乐', ['娱乐', '综艺', '明星', '搞笑', '粉丝创作']],
  ['音乐', ['音乐', '翻唱', '演奏', '原创音乐', 'VOCALOID']],
  ['影视', ['影视', '影视剪辑', '影视杂谈', '电影', '电视剧', '预告']],
  ['舞蹈', ['舞蹈', '宅舞', '街舞', '明星舞蹈']],
  ['鬼畜', ['鬼畜', '音MAD', '鬼畜调教']],
  ['知识', ['知识', '科学科普', '社科', '财经商业', '人文历史', '校园学习', '职业职场']],
  ['资讯', ['资讯', '热点', '环球', '社会', '综合']],
  ['动画', ['动画', 'MAD', 'MMD', '短片', '手书', '配音']],
  ['番剧', ['番剧', '番剧资讯']],
  ['科技', ['科技', '机械', '极客', '软件应用']],
  ['放映厅', ['纪录片', '短片', '放映厅']],
  ['国创', ['国创', '国产动画']],
  ['生活', ['生活', '日常', '家居房产', '手工', '绘画', '出行']],
];

const SEARCH_KEYWORDS = [
  '知识',
  '科普',
  '人文历史',
  '财经',
  '美食',
  '游戏',
  '音乐',
  '影视',
  '动画',
  '生活',
  '科技',
  '数码',
  '汽车',
  '美妆',
  '时尚',
  '动物',
  '运动',
  '舞蹈',
  '鬼畜',
  '资讯',
  '搞笑',
  '虚拟主播',
  '绘画',
  '手工',
  '旅行',
  '电影',
  '电视剧',
  '摄影',
  '编程',
  '读书',
];

const args = parseArgs(process.argv.slice(2));

try {
  const config = JSON.parse(await fs.readFile(configPath, 'utf8'));
  const discovered = await discoverCreators(args);
  const before = config.creators.length;
  const existing = new Map(config.creators.map((creator) => [String(creator.mid), creator]));
  const additions = [];

  for (const creator of discovered) {
    const key = String(creator.mid);
    const existingCreator = existing.get(key);
    if (existingCreator) {
      existingCreator.discovery = mergeDiscovery(existingCreator.discovery, creator.discovery);
      existingCreator.avatar ||= creator.avatar;
      existingCreator.fans ||= creator.fans || 0;
      if (!existingCreator.category || existingCreator.category === '生活') {
        existingCreator.category = creator.category;
        existingCreator.subcategory = creator.subcategory;
      }
      continue;
    }

    additions.push(creator);
    existing.set(key, creator);
    if (args.maxNew && additions.length >= args.maxNew) break;
  }

  config.meta = {
    ...config.meta,
    lastDiscoveryAt: new Date().toISOString(),
    lastDiscoverySource: describeDiscoverySource(args),
  };
  config.creators = [...existing.values()].sort((left, right) => {
    const leftManual = left.seedPeriodNew ? 0 : 1;
    const rightManual = right.seedPeriodNew ? 0 : 1;
    if (leftManual !== rightManual) return leftManual - rightManual;
    return String(left.name || '').localeCompare(String(right.name || ''), 'zh-CN');
  });

  if (!args.dryRun) {
    await fs.writeFile(configPath, `${JSON.stringify(config, null, 2)}\n`, 'utf8');
  }

  console.log(
    JSON.stringify(
      {
        ok: true,
        dryRun: args.dryRun,
        before,
        discovered: discovered.length,
        added: additions.length,
        after: config.creators.length,
        sources: args.sources,
        sampleAdded: additions.slice(0, 12).map((creator) => ({
          mid: creator.mid,
          name: creator.name,
          category: creator.category,
          subcategory: creator.subcategory,
          appearances: creator.discovery.appearances,
          sources: creator.discovery.sources,
        })),
      },
      null,
      2,
    ),
  );
} catch (error) {
  console.error(error?.stack || error?.message || error);
  process.exit(1);
}

async function discoverCreators(options) {
  const discovered = new Map();

  if (options.sources.includes('popular')) {
    await discoverVideoListPages({
      discovered,
      source: 'popular',
      pages: options.popularPages,
      pageSize: options.pageSize,
      delayMs: options.delayMs,
      buildUrl: (page) => `https://api.bilibili.com/x/web-interface/popular?ps=${options.pageSize}&pn=${page}`,
      getList: (json) => json.data?.list || [],
    });
  }

  if (options.sources.includes('newlist')) {
    await discoverVideoListPages({
      discovered,
      source: 'newlist-all',
      pages: options.newlistPages,
      pageSize: options.pageSize,
      delayMs: options.delayMs,
      buildUrl: (page) => `https://api.bilibili.com/x/web-interface/newlist?rid=0&type=0&pn=${page}&ps=${options.pageSize}`,
      getList: (json) => json.data?.archives || [],
    });
  }

  if (options.sources.includes('regions')) {
    for (const rid of options.rids) {
      await discoverVideoListPages({
        discovered,
        source: `newlist-rid-${rid}`,
        pages: options.regionPages,
        pageSize: options.pageSize,
        delayMs: options.delayMs,
        buildUrl: (page) =>
          `https://api.bilibili.com/x/web-interface/newlist?rid=${rid}&type=0&pn=${page}&ps=${options.pageSize}`,
        getList: (json) => json.data?.archives || [],
      });
    }
  }

  if (options.sources.includes('ranking')) {
    for (const day of options.rankingDays) {
      await discoverVideoListPages({
        discovered,
        source: `ranking-all-day-${day}`,
        pages: 1,
        pageSize: 100,
        delayMs: options.delayMs,
        buildUrl: () => `https://api.bilibili.com/x/web-interface/ranking?rid=0&day=${day}`,
        getList: (json) => json.data?.list || [],
      });

      for (const rid of options.rids) {
        await discoverVideoListPages({
          discovered,
          source: `ranking-region-${rid}-day-${day}`,
          pages: 1,
          pageSize: 100,
          delayMs: options.delayMs,
          buildUrl: () => `https://api.bilibili.com/x/web-interface/ranking/region?rid=${rid}&day=${day}`,
          getList: (json) => json.data || [],
        });
      }
    }
  }

  if (options.sources.includes('search')) {
    for (const keyword of options.searchKeywords) {
      await discoverSearchUserPages({
        discovered,
        keyword,
        pages: options.searchPages,
        delayMs: options.delayMs,
      });
    }
  }

  return [...discovered.values()].sort((left, right) => right.discovery.appearances - left.discovery.appearances);
}

async function discoverVideoListPages({ discovered, source, pages, pageSize, delayMs, buildUrl, getList }) {
  for (let page = 1; page <= pages; page += 1) {
    const json = await fetchBilibiliJson(buildUrl(page));
    if (json.code !== 0) {
      console.warn(`${source} 第 ${page} 页跳过：${json.message || json.code}`);
      break;
    }

    const list = getList(json);
    for (const item of list) {
      addVideoOwner(discovered, item, source);
    }

    if (list.length < pageSize) break;
    if (delayMs > 0) {
      await wait(delayMs);
    }
  }
}

async function discoverSearchUserPages({ discovered, keyword, pages, delayMs }) {
  const source = `search-${keyword}`;
  for (let page = 1; page <= pages; page += 1) {
    const encodedKeyword = encodeURIComponent(keyword);
    let json;
    try {
      json = await fetchBilibiliJson(
        `https://api.bilibili.com/x/web-interface/search/type?search_type=bili_user&keyword=${encodedKeyword}&page=${page}`,
        1,
        {
          ...HEADERS,
          Referer: `https://search.bilibili.com/upuser?keyword=${encodedKeyword}`,
        },
      );
    } catch (error) {
      console.warn(`${source} 第 ${page} 页跳过：${error?.message || error}`);
      break;
    }
    if (json.code !== 0) {
      console.warn(`${source} 第 ${page} 页跳过：${json.message || json.code}`);
      break;
    }

    const list = json.data?.result || [];
    for (const item of list) {
      addSearchUser(discovered, item, source, keyword);
    }

    if (list.length < 20) break;
    if (delayMs > 0) {
      await wait(delayMs);
    }
  }
}

async function fetchBilibiliJson(url, retries = 1, headers = HEADERS) {
  let lastJson = null;
  let lastError = null;

  for (let attempt = 0; attempt <= retries; attempt += 1) {
    try {
      const response = await fetch(url, { headers });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const json = await response.json();
      lastJson = json;
      if (![-352, -412, 503].includes(json.code) || attempt === retries) return json;
      lastError = new Error(json.message || String(json.code));
    } catch (error) {
      lastError = error;
      if (attempt === retries) break;
    }
    await wait(450 * (attempt + 1));
  }

  if (lastJson) return lastJson;
  throw lastError || new Error(`请求失败：${url}`);
}

function addVideoOwner(discovered, item, source) {
  const owner = item.owner || {};
  const mid = owner.mid || item.mid;
  const name = owner.name || item.author;
  if (!mid || !name) return;

  const key = String(mid);
  const tname = item.tname || item.typename || '';
  const mapped = mapCategory(tname);
  const title = item.title || '';
  const previous = discovered.get(key);
  if (previous) {
    previous.discovery = mergeDiscovery(previous.discovery, {
      source,
      appearances: 1,
      sources: [source],
      tnames: [tname].filter(Boolean),
      sampleTitles: [title].filter(Boolean),
    });
    return;
  }

  discovered.set(key, {
    mid: Number(mid),
    name,
    avatar: normalizeImageUrl(owner.face || ''),
    category: mapped.category,
    subcategory: mapped.subcategory,
    fans: 0,
    discovery: {
      source,
      firstSeenAt: new Date().toISOString(),
      appearances: 1,
      sources: [source],
      tnames: [tname].filter(Boolean),
      sampleTitles: [title].filter(Boolean).slice(0, 3),
    },
  });
}

function addSearchUser(discovered, item, source, keyword) {
  if (!item.mid || !item.uname) return;

  const key = String(item.mid);
  const mapped = mapCategory(keyword);
  const previous = discovered.get(key);
  if (previous) {
    previous.discovery = mergeDiscovery(previous.discovery, {
      source,
      appearances: 1,
      sources: [source],
      tnames: [keyword],
      sampleTitles: [item.usign].filter(Boolean),
    });
    return;
  }

  discovered.set(key, {
    mid: Number(item.mid),
    name: item.uname,
    avatar: normalizeImageUrl(item.upic || ''),
    category: mapped.category,
    subcategory: mapped.subcategory,
    fans: Number(item.fans || 0),
    discovery: {
      source,
      firstSeenAt: new Date().toISOString(),
      appearances: 1,
      sources: [source],
      tnames: [keyword],
      sampleTitles: [item.usign].filter(Boolean).slice(0, 3),
    },
  });
}

function mergeDiscovery(left = {}, right = {}) {
  return {
    source: left.source || right.source || '',
    firstSeenAt: left.firstSeenAt || right.firstSeenAt || new Date().toISOString(),
    appearances: Number(left.appearances || 0) + Number(right.appearances || 0),
    sources: [...new Set([...(left.sources || []), ...(right.sources || []), right.source].filter(Boolean))],
    tnames: [...new Set([...(left.tnames || []), ...(right.tnames || [])].filter(Boolean))].slice(0, 12),
    sampleTitles: [...new Set([...(left.sampleTitles || []), ...(right.sampleTitles || [])].filter(Boolean))].slice(0, 5),
  };
}

function mapCategory(tname = '') {
  for (const [category, keywords] of CATEGORY_RULES) {
    if (keywords.some((keyword) => tname.includes(keyword))) {
      return { category, subcategory: tname || category };
    }
  }
  return { category: '生活', subcategory: tname || '综合' };
}

function normalizeImageUrl(url) {
  if (!url) return '';
  if (url.startsWith('//')) return `https:${url}`;
  if (url.startsWith('http://')) return url.replace(/^http:\/\//, 'https://');
  return url;
}

function parseArgs(argv) {
  const parsed = {};
  for (const arg of argv) {
    const [rawKey, ...rawValue] = arg.split('=');
    const key = rawKey.replace(/^--/, '');
    const value = rawValue.length ? rawValue.join('=') : true;
    parsed[key] = value;
  }
  return {
    sources: String(parsed.sources || 'popular,newlist,regions,ranking,search')
      .split(',')
      .map((source) => source.trim())
      .filter(Boolean),
    popularPages: parsed['popular-pages'] ? Number(parsed['popular-pages']) : Number(parsed.pages || 20),
    newlistPages: parsed['newlist-pages'] ? Number(parsed['newlist-pages']) : 30,
    regionPages: parsed['region-pages'] ? Number(parsed['region-pages']) : 8,
    pageSize: parsed['page-size'] ? Number(parsed['page-size']) : 50,
    maxNew: parsed['max-new'] ? Number(parsed['max-new']) : 0,
    delayMs: parsed.delay ? Number(parsed.delay) : 220,
    rids: parsed.rids
      ? String(parsed.rids)
          .split(',')
          .map((rid) => Number(rid.trim()))
          .filter(Boolean)
      : REGION_RIDS,
    rankingDays: String(parsed['ranking-days'] || '3,7')
      .split(',')
      .map((day) => Number(day.trim()))
      .filter(Boolean),
    searchPages: parsed['search-pages'] ? Number(parsed['search-pages']) : 8,
    searchKeywords: String(parsed['search-keywords'] || SEARCH_KEYWORDS.join(','))
      .split(',')
      .map((keyword) => keyword.trim())
      .filter(Boolean),
    dryRun: Boolean(parsed['dry-run']),
  };
}

function describeDiscoverySource(options) {
  return [
    `sources=${options.sources.join(',')}`,
    `popularPages=${options.popularPages}`,
    `newlistPages=${options.newlistPages}`,
    `regionPages=${options.regionPages}`,
    `pageSize=${options.pageSize}`,
    `rids=${options.rids.join(',')}`,
    `rankingDays=${options.rankingDays.join(',')}`,
    `searchPages=${options.searchPages}`,
    `searchKeywords=${options.searchKeywords.join(',')}`,
  ].join('; ');
}

function wait(ms) {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}
