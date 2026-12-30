/**
 * Video quality scoring & badge extraction utilities
 */

import type { VideoItem } from '@/lib/types';

export interface QualityInfo {
  score: number;
  tier: 'uhd' | 'fhd' | 'hd' | 'sd' | 'cam' | 'unknown';
  label: string;
}

const QUALITY_RULES: Array<{ pattern: RegExp; info: QualityInfo }> = [
  {
    pattern: /(?:^|[^\d])(4320p?|8k)(?:[^\d]|$)/i,
    info: { score: 110, tier: 'uhd', label: '8K' },
  },
  {
    pattern: /(?:^|[^\d])(2160p?|4k|uhd)(?:[^\d]|$)|臻彩|杜比视界|杜比視界/i,
    info: { score: 100, tier: 'uhd', label: '4K' },
  },
  {
    pattern: /(?:^|[^\d])(1440p?|2k|qhd)(?:[^\d]|$)/i,
    info: { score: 92, tier: 'uhd', label: '2K' },
  },
  {
    pattern: /(?:^|[^\d])(1080p?|1080i|fhd|fullhd|full-hd)(?:[^\d]|$)|蓝光|藍光|原画|原畫|高码|高碼|remux/i,
    info: { score: 85, tier: 'fhd', label: '1080P' },
  },
  {
    pattern: /(?:^|[^\d])(720p?|hd)(?:[^\d]|$)|超清|高清|正片/i,
    info: { score: 70, tier: 'hd', label: 'HD' },
  },
  {
    pattern: /完结|完結|全集|更新至|第\d+集|国语|國語|中字|中文字幕|双语|雙語/i,
    info: { score: 55, tier: 'hd', label: '高清' },
  },
  {
    pattern: /(?:^|[^\d])(480p?|360p?|sd)(?:[^\d]|$)|标清|標清|dvd/i,
    info: { score: 35, tier: 'sd', label: '标清' },
  },
  {
    pattern: /(?:^|[^a-z])(tc|ts|cam|hdcam|hdts|hc)(?:[^a-z]|$)|枪版|槍版|抢先|搶先|尝鲜|嘗鮮|清晰版|预告|預告/i,
    info: { score: 10, tier: 'cam', label: '抢先版' },
  },
];

// Sources verified to serve true 1920x1080 high-bitrate (up to 5.2 Mbps) streams
// rank decisively ahead of 608p/low-bitrate fallback sources.
const HIGH_QUALITY_SOURCE_BONUS: Record<string, number> = {
  modu: 14,
  '360zy': 12,
  dytt: 10,
  ffzy: 10,
  yzzy: 10,
  bfzy: 8,
  jyzy: 5,
  wujin: 5,
  jisu: 4,
  guangsu: 4,
};

/**
 * Evaluate the video quality from remarks, title, and source metadata.
 * Higher score = better quality (4K > 1080P/BluRay > HD > Standard > CAM/TC).
 */
export function getVideoQualityInfo(item: Pick<VideoItem, 'vod_remarks' | 'vod_name' | 'source'>): QualityInfo {
  const remarks = (item.vod_remarks || '').trim();
  const title = (item.vod_name || '').trim();
  const combined = `${remarks} ${title}`.trim();

  if (combined) {
    // Check CAM / low-quality indicators first if explicitly marked in remarks
    if (remarks && QUALITY_RULES[QUALITY_RULES.length - 1].pattern.test(remarks)) {
      return QUALITY_RULES[QUALITY_RULES.length - 1].info;
    }

    for (const rule of QUALITY_RULES) {
      if (rule.pattern.test(combined)) {
        return rule.info;
      }
    }
  }

  return { score: 50, tier: 'unknown', label: '' };
}

/**
 * Compute a numeric quality score for sorting and relevance ranking.
 */
export function getQualityScore(item: Pick<VideoItem, 'vod_remarks' | 'vod_name' | 'source'>): number {
  const base = getVideoQualityInfo(item).score;
  const sourceBonus = item.source ? (HIGH_QUALITY_SOURCE_BONUS[item.source] || 0) : 0;
  return base + sourceBonus;
}
