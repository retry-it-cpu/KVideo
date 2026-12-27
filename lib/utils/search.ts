/**
 * Search Utilities
 * Search relevance scoring and optimization with Traditional/Simplified Chinese support
 */

import type { VideoItem } from '@/lib/types';
import { normalizeChineseForMatch, resolveSearchQueries } from './chinese-convert';
import { getVideoQualityInfo } from './quality';

function matchesSingleQuery(normalizedTitle: string, normalizedQuery: string): boolean {
  if (!normalizedQuery) return false;

  // Support 1-character queries directly
  if (normalizedQuery.length === 1) {
    return normalizedTitle.includes(normalizedQuery);
  }

  // Extract all 2-character consecutive substrings from query
  for (let i = 0; i <= normalizedQuery.length - 2; i++) {
    const substring = normalizedQuery.slice(i, i + 2);
    if (normalizedTitle.includes(substring)) {
      return true;
    }
  }

  return false;
}

/**
 * Check if title contains at least 2 consecutive characters (or 1 char for 1-char queries)
 * from the search query, normalized across Traditional and Simplified Chinese
 * as well as Taiwan/HK ↔ Mainland title aliases.
 */
export function hasMinimumMatch(title: string, query: string): boolean {
  const normalizedTitle = normalizeChineseForMatch(title);
  if (!normalizedTitle) return false;

  const candidateQueries = resolveSearchQueries(query).map(q => q.toLowerCase().trim());
  const rawNormalized = normalizeChineseForMatch(query);
  if (rawNormalized && !candidateQueries.includes(rawNormalized)) {
    candidateQueries.push(rawNormalized);
  }

  return candidateQueries.some(candidate => matchesSingleQuery(normalizedTitle, candidate));
}

function scoreAgainstNormalizedQuery(
  item: VideoItem,
  normalizedTitle: string,
  normalizedQuery: string
): number {
  let score = 0;

  // Split query into words for partial matching
  const queryWords = normalizedQuery.split(/\s+/).filter(Boolean);

  // 1. Exact title match (highest priority)
  if (normalizedTitle === normalizedQuery) {
    score += 1000;
  } else {
    // 2. Title starts with query (very high priority)
    if (normalizedTitle.startsWith(normalizedQuery)) {
      score += 500;
    }

    // 3. Title contains full query as substring
    if (normalizedTitle.includes(normalizedQuery)) {
      score += 200;

      // Bonus for query appearing earlier in title
      const position = normalizedTitle.indexOf(normalizedQuery);
      score += Math.max(0, 50 - position * 2);
    }

    // 4. All query words present in title
    const allWordsPresent = queryWords.length > 1 && queryWords.every(word =>
      normalizedTitle.includes(word)
    );
    if (allWordsPresent) {
      score += 100;
    }

    // 5. Individual word matches
    queryWords.forEach(word => {
      if (word.length < 2) return;

      if (normalizedTitle.includes(word)) {
        score += 30;
        if (normalizedTitle.startsWith(word)) {
          score += 20;
        }
      }
    });
  }

  // 6. Actor match
  if (item.vod_actor) {
    const normalizedActor = normalizeChineseForMatch(item.vod_actor);
    if (normalizedActor.includes(normalizedQuery)) {
      score += 80;
    }
    queryWords.forEach(word => {
      if (word.length >= 2 && normalizedActor.includes(word)) {
        score += 15;
      }
    });
  }

  // 7. Director match
  if (item.vod_director) {
    const normalizedDirector = normalizeChineseForMatch(item.vod_director);
    if (normalizedDirector.includes(normalizedQuery)) {
      score += 60;
    }
    queryWords.forEach(word => {
      if (word.length >= 2 && normalizedDirector.includes(word)) {
        score += 10;
      }
    });
  }

  // 8. Content/description match (if available)
  if (item.vod_content) {
    const normalizedContent = normalizeChineseForMatch(item.vod_content);
    if (normalizedContent.includes(normalizedQuery)) {
      score += 20;
    }
  }

  return score;
}

/**
 * Calculate search relevance score
 * Higher score = more relevant and higher quality for the search query
 */
export function calculateRelevanceScore(item: VideoItem, query: string): number {
  const normalizedTitle = normalizeChineseForMatch(item.vod_name);
  const candidateQueries = resolveSearchQueries(query).map(q => q.toLowerCase().trim()).filter(Boolean);
  const rawNormalized = normalizeChineseForMatch(query);
  if (rawNormalized && !candidateQueries.includes(rawNormalized)) {
    candidateQueries.push(rawNormalized);
  }

  let score = 0;
  for (const candidate of candidateQueries) {
    const candidateScore = scoreAgainstNormalizedQuery(item, normalizedTitle, candidate);
    if (candidateScore > score) {
      score = candidateScore;
    }
  }

  // 9. Recent year bonus (favor newer content)
  const currentYear = new Date().getFullYear();
  const itemYear = parseInt(item.vod_year || '0');
  if (itemYear > 0) {
    const yearDiff = currentYear - itemYear;
    if (yearDiff === 0) {
      score += 15;
    } else if (yearDiff === 1) {
      score += 10;
    } else if (yearDiff <= 3) {
      score += 5;
    }
  }

  // 10. Penalty for very long titles (might be less relevant)
  if (item.vod_name.length > 50) {
    score -= 5;
  }

  // 11. Quality bonus / low-quality penalty
  const qualityInfo = getVideoQualityInfo(item);
  if (qualityInfo.tier === 'uhd') {
    score += 25;
  } else if (qualityInfo.tier === 'fhd') {
    score += 18;
  } else if (qualityInfo.tier === 'hd') {
    score += 10;
  } else if (qualityInfo.tier === 'cam') {
    score -= 25;
  }

  if (item.vod_remarks) {
    const remarks = item.vod_remarks.toLowerCase();
    if (remarks.includes('完结') || remarks.includes('完結') || remarks.includes('全集')) {
      score += 3;
    }
  }

  return Math.max(0, score);
}
