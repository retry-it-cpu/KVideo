import { useState, useEffect, useCallback, useRef } from 'react';
import { useInfiniteScroll } from '@/lib/hooks/useInfiniteScroll';

export interface SeasonalAnimeMovie {
  id: string;
  title: string;
  cover: string;
  rate: string;
  url: string;
  weekday?: number;
  weekdayLabel?: string;
}

const PAGE_LIMIT = 24;

export function getTodayIsoWeekday(): number {
  const day = new Date().getDay();
  return day === 0 ? 7 : day; // 1=Mon ... 7=Sun
}

export function useSeasonalAnime(enabled: boolean, weekday: number = 0) {
  const [movies, setMovies] = useState<SeasonalAnimeMovie[]>([]);
  const [loading, setLoading] = useState(false);
  const [hasMore, setHasMore] = useState(false);
  const [page, setPage] = useState(0);
  const loadingRef = useRef(false);

  const loadAnime = useCallback(async (selectedWeekday: number, pageStart: number, append = false) => {
    if (loadingRef.current) return;

    loadingRef.current = true;
    setLoading(true);
    try {
      const response = await fetch(
        `/api/anime/seasonal?weekday=${selectedWeekday}&page_limit=${PAGE_LIMIT}&page_start=${pageStart}`
      );
      if (!response.ok) throw new Error('Failed to fetch seasonal anime');

      const data = await response.json();
      const newItems: SeasonalAnimeMovie[] = Array.isArray(data.subjects) ? data.subjects : [];
      const total = typeof data.total === 'number' ? data.total : newItems.length;

      setMovies(prev => (append ? [...prev, ...newItems] : newItems));
      setHasMore(pageStart + newItems.length < total && newItems.length > 0);
    } catch (error) {
      console.error('Failed to load seasonal anime:', error);
      setHasMore(false);
    } finally {
      loadingRef.current = false;
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!enabled) return;
    setPage(0);
    setMovies([]);
    setHasMore(true);
    loadAnime(weekday, 0, false);
  }, [enabled, weekday, loadAnime]);

  const { prefetchRef, loadMoreRef } = useInfiniteScroll({
    hasMore: enabled && hasMore,
    loading,
    page,
    onLoadMore: (nextPage) => {
      setPage(nextPage);
      loadAnime(weekday, nextPage * PAGE_LIMIT, true);
    },
  });

  return {
    movies,
    loading,
    hasMore,
    prefetchRef,
    loadMoreRef,
  };
}
