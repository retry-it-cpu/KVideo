import { NextResponse } from 'next/server';

export const runtime = 'edge';

interface BangumiCalendarItem {
  id: number;
  url?: string;
  name?: string;
  name_cn?: string;
  air_date?: string;
  air_weekday?: number;
  rating?: {
    total?: number;
    score?: number;
  };
  collection?: {
    doing?: number;
  };
  images?: {
    large?: string;
    common?: string;
    medium?: string;
  };
}

interface BangumiCalendarDay {
  weekday?: {
    id?: number;
    cn?: string;
  };
  items?: BangumiCalendarItem[];
}

export interface SeasonalAnimeItem {
  id: string;
  title: string;
  originalTitle: string;
  cover: string;
  rate: string;
  url: string;
  weekday: number;
  weekdayLabel: string;
  airDate: string;
  popularity: number;
}

const WEEKDAY_LABELS: Record<number, string> = {
  1: '周一',
  2: '周二',
  3: '周三',
  4: '周四',
  5: '周五',
  6: '周六',
  7: '周日',
};

function toHttpsCover(rawUrl?: string): string {
  if (!rawUrl) return '';
  return rawUrl.replace(/^http:\/\//i, 'https://');
}

function normalizeBangumiCalendar(calendar: BangumiCalendarDay[]): SeasonalAnimeItem[] {
  const seen = new Set<string>();
  const items: SeasonalAnimeItem[] = [];

  for (const day of calendar) {
    const weekdayId = day.weekday?.id || 0;
    const weekdayLabel = WEEKDAY_LABELS[weekdayId] || day.weekday?.cn || '';

    for (const raw of day.items || []) {
      const id = `bgm_${raw.id}`;
      if (seen.has(id)) continue;

      const cover = toHttpsCover(raw.images?.large || raw.images?.common || raw.images?.medium);
      const title = (raw.name_cn || raw.name || '').trim();
      if (!title || !cover) continue;

      seen.add(id);

      const score = raw.rating?.score ?? 0;
      const ratingTotal = raw.rating?.total ?? 0;
      const doing = raw.collection?.doing ?? 0;

      items.push({
        id,
        title,
        originalTitle: (raw.name || title).trim(),
        cover,
        rate: score > 0 ? score.toFixed(1) : '',
        url: raw.url || `https://bgm.tv/subject/${raw.id}`,
        weekday: raw.air_weekday || weekdayId,
        weekdayLabel,
        airDate: raw.air_date || '',
        // Weight by active viewers + ratings + score so popular seasonal hits float to the top
        popularity: doing * 3 + ratingTotal * 2 + score * 40,
      });
    }
  }

  return items.sort((a, b) => b.popularity - a.popularity);
}

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const weekdayParam = Number.parseInt(searchParams.get('weekday') || '0', 10);
  const pageLimit = Math.min(100, Math.max(1, Number.parseInt(searchParams.get('page_limit') || '40', 10) || 40));
  const pageStart = Math.max(0, Number.parseInt(searchParams.get('page_start') || '0', 10) || 0);

  try {
    const response = await fetch('https://api.bgm.tv/calendar', {
      headers: {
        'User-Agent': 'KVideo/4.9.20 (https://github.com/retry-it-cpu/KVideo)',
        'Accept': 'application/json',
      },
      next: { revalidate: 3600 },
    });

    if (!response.ok) {
      throw new Error(`Bangumi API returned ${response.status}`);
    }

    const calendar: BangumiCalendarDay[] = await response.json();
    let items = normalizeBangumiCalendar(Array.isArray(calendar) ? calendar : []);

    if (weekdayParam >= 1 && weekdayParam <= 7) {
      items = items.filter((item) => item.weekday === weekdayParam);
    }

    const total = items.length;
    const subjects = items.slice(pageStart, pageStart + pageLimit);

    return NextResponse.json(
      {
        subjects,
        total,
        weekday: weekdayParam,
      },
      {
        headers: {
          'Cache-Control': 'public, max-age=1800, s-maxage=3600',
        },
      }
    );
  } catch (error) {
    console.error('[SeasonalAnime] Bangumi calendar fetch failed, trying Douban fallback:', error);

    // Fallback to Douban Japanese anime recommendations
    try {
      const doubanUrl = `https://movie.douban.com/j/search_subjects?type=tv&tag=${encodeURIComponent('日本动画')}&sort=time&page_limit=${pageLimit}&page_start=${pageStart}`;
      const fallbackRes = await fetch(doubanUrl, {
        headers: {
          'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36',
          'Referer': 'https://movie.douban.com/',
        },
      });
      if (fallbackRes.ok) {
        const data = await fallbackRes.json();
        const subjects = Array.isArray(data.subjects)
          ? data.subjects.map((item: any) => ({
              ...item,
              cover: item.cover ? `/api/douban/image?url=${encodeURIComponent(item.cover)}` : item.cover,
            }))
          : [];
        return NextResponse.json({ subjects, total: subjects.length, fallback: 'douban' });
      }
    } catch {
      // Fall through to error response
    }

    return NextResponse.json(
      { subjects: [], total: 0, error: 'Failed to fetch seasonal anime' },
      { status: 500 }
    );
  }
}
