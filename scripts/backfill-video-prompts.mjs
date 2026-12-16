// ============================================================
//  Backfill video prompts from aiart.pics detail API
//  - List API does NOT include prompts; detail API does.
//  - Fills `prompts` (array) and `originUrl` into src/data/videos.json
//  - Resumable: skips entries that already have prompts.
//  Usage: node scripts/backfill-video-prompts.mjs [concurrency]
// ============================================================
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const exec = promisify(execFile);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OUT = path.resolve(__dirname, '..', 'src', 'data', 'videos.json');
const API = 'https://aiart.pics/api/prompts/';
const CONCURRENCY = Math.max(1, Math.min(16, Number(process.argv[2]) || 6));

const payload = JSON.parse(await fs.readFile(OUT, 'utf8'));
const videos = Array.isArray(payload.videos) ? payload.videos : [];
const todo = videos.filter(v => !Array.isArray(v.prompts) || v.prompts.length === 0);
console.log(`[backfill] total=${videos.length} todo=${todo.length} concurrency=${CONCURRENCY}`);

let done = 0, ok = 0, fail = 0;
const failed = [];

async function fetchDetail(id) {
  let lastErr;
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const { stdout } = await exec('curl', [
        '-sS', '--max-time', '40', '--retry', '0',
        '-A', 'Mozilla/5.0 (compatible; aiartspell-video-curator/1.0)',
        API + encodeURIComponent(id),
      ], { maxBuffer: 12 * 1024 * 1024, timeout: 45000 });
      const json = JSON.parse(stdout);
      if (!json.success || !json.data) throw new Error('bad response');
      return json.data;
    } catch (e) {
      lastErr = e;
      await new Promise(r => setTimeout(r, 800 * attempt));
    }
  }
  throw lastErr;
}

async function worker(queue) {
  while (queue.length) {
    const v = queue.shift();
    try {
      const data = await fetchDetail(v.id);
      const prompts = Array.isArray(data.prompts)
        ? data.prompts.map(x => String(x ?? '')).filter(s => s.trim())
        : [];
      if (prompts.length) {
        v.prompts = prompts;
        ok++;
      }
      if (data.originUrl) v.originUrl = data.originUrl;
      if (data.description?.en && !v.descEn) v.descEn = data.description.en;
      if (data.description?.zh && !v.desc) v.desc = data.description.zh;
    } catch (e) {
      fail++;
      failed.push({ id: v.id, slug: v.slug, err: e.message });
    }
    done++;
    if (done % 100 === 0 || done === todo.length) {
      console.log(`[backfill] ${done}/${todo.length} ok=${ok} fail=${fail}`);
      await fs.writeFile(OUT, JSON.stringify(payload) + '\n', 'utf8');
    }
  }
}

const queue = todo.slice();
const workers = Array.from({ length: Math.min(CONCURRENCY, queue.length) }, () => worker(queue));
await Promise.all(workers);

payload.updatedAt = new Date().toISOString();
await fs.writeFile(OUT, JSON.stringify(payload) + '\n', 'utf8');
const withPrompts = videos.filter(v => Array.isArray(v.prompts) && v.prompts.length).length;
console.log(`[backfill] DONE ok=${ok} fail=${fail} withPrompts=${withPrompts}/${videos.length}`);
if (failed.length) console.log('[backfill] failed sample:', JSON.stringify(failed.slice(0, 10)));
