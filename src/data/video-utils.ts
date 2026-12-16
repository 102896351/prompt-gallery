import videoData from './videos.json';

export interface VideoItem {
  id: string;
  slug: string;
  title: string;
  titleEn: string;
  desc?: string;
  descEn?: string;
  cover: string;
  video: string;
  author: string;
  authorUrl: string;
  originUrl?: string;
  tags: string[];
  model: string;
  date: string;
  createdAt: number;
  prompts?: string[];
}

export const allVideos: VideoItem[] = Array.isArray((videoData as any).videos)
  ? (videoData as any).videos
  : [];

// 同一 slug 只保留一条（源数据有少量重复 slug），空 slug 跳过，避免路由冲突
export function uniqueVideos(): VideoItem[] {
  const seen = new Set<string>();
  const out: VideoItem[] = [];
  for (const v of allVideos) {
    if (!v.slug || seen.has(v.slug)) continue;
    seen.add(v.slug);
    out.push(v);
  }
  return out;
}

// 按 tags 重合度找相似视频
export function getRelatedVideos(slug: string, count = 6): VideoItem[] {
  const target = allVideos.find(v => v.slug === slug);
  if (!target) return [];
  const tags = new Set(target.tags || []);
  return allVideos
    .filter(v => v.slug !== slug)
    .map(v => ({ v, score: (v.tags || []).filter(t => tags.has(t)).length }))
    .filter(x => x.score > 0)
    .sort((a, b) => b.score - a.score || (b.v.createdAt || 0) - (a.v.createdAt || 0))
    .slice(0, count)
    .map(x => x.v);
}
