// ============================================================
//  修复 videos.json 中重复 / 空 slug（保持唯一 slug 不变）
//  重复项追加 -2/-3 后缀；空 slug 由标题生成
//  Usage: node scripts/fix-video-slugs.mjs
// ============================================================
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OUT = path.resolve(__dirname, '..', 'src', 'data', 'videos.json');
const payload = JSON.parse(await fs.readFile(OUT, 'utf8'));
const videos = payload.videos || [];

function slugify(s) {
  return String(s || '')
    .toLowerCase()
    .replace(/[^\w\s-]/g, '')
    .trim()
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .slice(0, 60);
}

const counts = new Map();
const changes = [];
for (const v of videos) {
  let slug = v.slug || slugify(v.titleEn || v.title);
  if (!slug) slug = 'video-' + String(v.id || '').slice(0, 8);
  const n = (counts.get(slug) || 0) + 1;
  counts.set(slug, n);
  const final = n === 1 ? slug : `${slug}-${n}`;
  if (final !== v.slug) {
    changes.push({ old: v.slug, new: final, title: v.titleEn || v.title });
    v.slug = final;
  }
}

await fs.writeFile(OUT, JSON.stringify(payload) + '\n', 'utf8');
console.log(`[slugs] total=${videos.length} changed=${changes.length} unique=${new Set(videos.map(v => v.slug)).size}`);
changes.slice(0, 20).forEach(c => console.log(`  ${c.old || '(empty)'} -> ${c.new}  [${c.title}]`));
