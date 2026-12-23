// ============================================================
//  Fetch video metadata from aiart.pics API
//  - Stores metadata ONLY (no video files downloaded)
//  - Usage:
//      node scripts/fetch-videos.mjs --full    # rebuild from scratch
//      node scripts/fetch-videos.mjs           # incremental (default)
// ============================================================
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const exec = promisify(execFile);

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const OUT = path.join(ROOT, 'src', 'data', 'videos.json');
const API = 'https://aiart.pics/api/prompts';
const CDN = 'https://img1.aiart.pics/';
const PAGE_SIZE = 50;
const full = process.argv.includes('--full');

function slugFromUrl(url) {
  const m = String(url || '').match(/\/([^/]+)\.mp4$/i);
  if (!m) return '';
  return m[1].replace(/-video-\d+$/i, '').replace(/-vid-\d+$/i, '');
}

function normalize(p) {
  const video = p.videos?.[0]?.url || '';
  const cover = p.videos?.[0]?.cover || '';
  if (!video) return null;
  return {
    id: p.id,
    slug: slugFromUrl(video),
    title: p.title?.zh || p.title?.en || '',
    titleEn: p.title?.en || p.title?.zh || '',
    desc: p.description?.zh || '',
    descEn: p.description?.en || '',
    cover: cover ? CDN + cover : '',
    video: CDN + video,
    author: p.author?.name || '',
    authorUrl: p.author?.url || '',
    tags: Array.isArray(p.tags) ? p.tags.slice(0, 12) : [],
    model: p.model || '',
    date: p.publishedAt ? new Date(p.publishedAt).toISOString().slice(0, 10) : '',
    createdAt: p.createdAt || 0,
  };
}

// 列表 API 不含 prompts，详情 API 才有；只对本次新增条目补全
async function enrich(v) {
  try {
    const { stdout } = await exec('curl', [
      '-sS', '--max-time', '40', '--retry', '0',
      '-A', 'Mozilla/5.0 (compatible; aiartspell-video-curator/1.0)',
      `${API}/${encodeURIComponent(v.id)}`,
    ], { maxBuffer: 12 * 1024 * 1024, timeout: 45000 });
    const json = JSON.parse(stdout);
    const d = json.data || {};
    if (Array.isArray(d.prompts)) {
      v.prompts = d.prompts.map(x => String(x ?? '')).filter(s => s.trim());
    }
    if (d.originUrl) v.originUrl = d.originUrl;
    if (d.description?.en && !v.descEn) v.descEn = d.description.en;
    if (d.description?.zh && !v.desc) v.desc = d.description.zh;
  } catch (e) {
    console.error(`[videos] detail enrich failed ${v.slug}: ${e.message}`);
  }
}

// 小并发补全，避免打爆源站
async function enrichAll(items) {
  const queue = items.slice();
  const workers = Array.from({ length: Math.min(4, queue.length) }, async () => {
    while (queue.length) await enrich(queue.shift());
  });
  await Promise.all(workers);
}

async function fetchPage(offset) {
  const url = `${API}?mediaType=video&sort=newest&limit=${PAGE_SIZE}&offset=${offset}`;
  // Use curl so the machine's HTTP(S)_PROXY is honored (Node 18 fetch ignores proxy env).
  // On GitHub Actions there is no proxy and curl connects directly — works in both cases.
  let lastErr;
  for (let attempt = 1; attempt <= 4; attempt++) {
    try {
      const { stdout } = await exec('curl', ['-sS', '--max-time', '60', '--retry', '0', '-A', 'Mozilla/5.0 (compatible; aiartspell-video-curator/1.0)', url], {
        maxBuffer: 16 * 1024 * 1024,
        timeout: 70000,
      });
      const parsed = JSON.parse(stdout);
      if (!Array.isArray(parsed.prompts)) throw new Error('missing prompts array');
      return parsed;
    } catch (e) {
      lastErr = e;
      console.error(`[videos] retry ${attempt}/4 at offset ${offset}: ${e.message}`);
      await new Promise((r) => setTimeout(r, 1500 * attempt));
    }
  }
  throw lastErr;
}

async function main() {
  let existing = [];
  if (!full) {
    try {
      const prev = JSON.parse(await fs.readFile(OUT, 'utf8'));
      existing = Array.isArray(prev.videos) ? prev.videos : [];
    } catch { /* no prior file -> full fetch */ }
  }
  const seen = new Set(existing.map((v) => v.id));
  const collected = [];
  let offset = 0;
  let total = 0;

  while (true) {
    const json = await fetchPage(offset);
    total = Number(json.total) || 0;
    const items = Array.isArray(json.prompts) ? json.prompts : [];
    if (!items.length) break;

    let fresh = 0;
    for (const p of items) {
      if (seen.has(p.id)) continue;
      const v = normalize(p);
      if (!v) continue;
      seen.add(p.id);
      collected.push(v);
      fresh++;
    }

    // Full mode: walk every page. Incremental: stop once we hit known entries.
    offset += items.length;
    if (full) {
      if (offset >= total) break;
    } else {
      if (fresh === 0 || offset >= total) break;
      if (collected.length >= 500) break; // safety cap per run
    }
    await new Promise((r) => setTimeout(r, 120));
  }

  // 无新增时不重写文件，避免仅 updatedAt 变化造成每日假 diff
  if (!collected.length && !full) {
    console.log(`[videos] mode=incremental added=0 total=${existing.length} apiTotal=${total} (no new videos, no write)`);
    return;
  }

  // 补全本次新增条目的提示词（详情 API）
  if (collected.length) {
    console.log(`[videos] enriching prompts for ${collected.length} new videos`);
    await enrichAll(collected);
  }

  const merged = full
    ? collected
    : [...collected, ...existing];
  merged.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));

  const payload = {
    updatedAt: new Date().toISOString(),
    source: API,
    cdn: CDN,
    total: merged.length,
    videos: merged,
  };
  await fs.mkdir(path.dirname(OUT), { recursive: true });
  await fs.writeFile(OUT, JSON.stringify(payload) + '\n', 'utf8');
  console.log(`[videos] mode=${full ? 'full' : 'incremental'} added=${collected.length} total=${merged.length} apiTotal=${total} file=${OUT}`);
}

main().catch((e) => { console.error('[videos] FAILED:', e.message); process.exit(1); });
