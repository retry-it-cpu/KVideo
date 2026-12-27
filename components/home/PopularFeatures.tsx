/**
 * PopularFeatures - Main component for popular movies, TV shows, and seasonal anime section
 * Displays Douban recommendations, Bangumi seasonal airing anime, and personalized "为你推荐".
 */

'use client';

import { useState } from 'react';
import { TagManager } from './TagManager';
import { MovieGrid } from './MovieGrid';
import { useTagManager } from './hooks/useTagManager';
import { usePopularMovies } from './hooks/usePopularMovies';
import { usePersonalizedRecommendations } from './hooks/usePersonalizedRecommendations';
import { useSeasonalAnime, getTodayIsoWeekday } from './hooks/useSeasonalAnime';
import { Icons } from '@/components/ui/Icon';

interface DoubanMovie {
  id: string;
  title: string;
  cover: string;
  rate: string;
  url: string;
}

interface PopularFeaturesProps {
  onSearch?: (query: string) => void;
}

const ANIME_WEEKDAY_TABS = [
  { id: 0, label: '全部当季' },
  { id: 1, label: '周一' },
  { id: 2, label: '周二' },
  { id: 3, label: '周三' },
  { id: 4, label: '周四' },
  { id: 5, label: '周五' },
  { id: 6, label: '周六' },
  { id: 7, label: '周日' },
];

export function PopularFeatures({ onSearch }: PopularFeaturesProps) {
  const {
    tags,
    selectedTag,
    contentType,
    newTagInput,
    showTagManager,
    justAddedTag,
    setContentType,
    setSelectedTag,
    setNewTagInput,
    setShowTagManager,
    setJustAddedTag,
    handleAddTag,
    handleDeleteTag,
    handleRestoreDefaults,
    handleDragEnd,
    isLoadingTags,
  } = useTagManager();

  const {
    movies: recommendMovies,
    loading: recommendLoading,
    hasMore: recommendHasMore,
    hasHistory,
    prefetchRef: recommendPrefetchRef,
    loadMoreRef: recommendLoadMoreRef,
  } = usePersonalizedRecommendations(false);

  const [isRecommendSelected, setIsRecommendSelected] = useState(false);
  const [animeWeekday, setAnimeWeekday] = useState<number>(0);

  const effectiveRecommendSelected = hasHistory && isRecommendSelected;
  const isTagManagementMode = showTagManager;
  const isAnimeMode = contentType === 'anime';

  const {
    movies,
    loading,
    hasMore,
    prefetchRef,
    loadMoreRef,
  } = usePopularMovies(
    effectiveRecommendSelected || isAnimeMode ? '' : selectedTag,
    tags,
    contentType
  );

  const {
    movies: animeMovies,
    loading: animeLoading,
    hasMore: animeHasMore,
    prefetchRef: animePrefetchRef,
    loadMoreRef: animeLoadMoreRef,
  } = useSeasonalAnime(isAnimeMode && !effectiveRecommendSelected && !isTagManagementMode, animeWeekday);

  const todayWeekday = getTodayIsoWeekday();

  const handleMovieClick = (movie: DoubanMovie) => {
    if (onSearch) {
      onSearch(movie.title);
    }
  };

  const handleRecommendSelect = () => {
    setIsRecommendSelected(true);
  };

  const handleRegularTagSelect = (tagId: string) => {
    if (tagId === 'custom_高级' || tags.find(t => t.id === tagId)?.label === '高级') {
      window.location.href = '/premium';
      return;
    }
    setIsRecommendSelected(false);
    setSelectedTag(tagId);
  };

  const activeTabIndex = contentType === 'movie' ? 0 : contentType === 'tv' ? 1 : 2;

  return (
    <div className="animate-fade-in">
      {/* Content Type Toggle (Capsule Liquid Glass - Fixed & Centered) */}
      {!isTagManagementMode && !effectiveRecommendSelected && (
        <div className="mb-10 flex justify-center">
          <div className="relative w-full max-w-[420px] p-1 bg-[var(--glass-bg)] border border-[var(--glass-border)] rounded-full grid grid-cols-3 backdrop-blur-2xl shadow-lg ring-1 ring-white/10 overflow-hidden">
            {/* Sliding Indicator */}
            <div
              className="absolute top-1 bottom-1 left-1 w-[calc(33.3333%-2.67px)] bg-[var(--accent-color)] rounded-full transition-transform duration-400 cubic-bezier(0.4, 0, 0.2, 1) shadow-[0_0_15px_rgba(0,122,255,0.4)]"
              style={{
                transform: `translateX(${activeTabIndex * 100}%)`,
              }}
            />

            <button
              onClick={() => {
                setIsRecommendSelected(false);
                setContentType('movie');
              }}
              className={`relative z-10 py-2.5 text-sm font-bold transition-colors duration-300 cursor-pointer flex justify-center items-center ${contentType === 'movie' ? 'text-white' : 'text-[var(--text-color-secondary)] hover:text-[var(--text-color)]'
                }`}
            >
              电影
            </button>
            <button
              onClick={() => {
                setIsRecommendSelected(false);
                setContentType('tv');
              }}
              className={`relative z-10 py-2.5 text-sm font-bold transition-colors duration-300 cursor-pointer flex justify-center items-center ${contentType === 'tv' ? 'text-white' : 'text-[var(--text-color-secondary)] hover:text-[var(--text-color)]'
                }`}
            >
              电视剧
            </button>
            <button
              onClick={() => {
                setIsRecommendSelected(false);
                setContentType('anime');
              }}
              className={`relative z-10 py-2.5 text-sm font-bold transition-colors duration-300 cursor-pointer flex justify-center items-center gap-1 ${contentType === 'anime' ? 'text-white' : 'text-[var(--text-color-secondary)] hover:text-[var(--text-color)]'
                }`}
            >
              <Icons.Sparkles size={14} />
              当季新动画
            </button>
          </div>
        </div>
      )}

      {isAnimeMode && !effectiveRecommendSelected ? (
        <div className="mb-8 flex items-center gap-2.5 overflow-x-auto pb-3 pt-2 px-1 scrollbar-hide">
          {ANIME_WEEKDAY_TABS.map((tab) => {
            const isSelected = animeWeekday === tab.id;
            const isToday = tab.id === todayWeekday;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setAnimeWeekday(tab.id)}
                className={`px-5 py-2 text-sm font-semibold transition-all whitespace-nowrap rounded-[var(--radius-full)] cursor-pointer select-none flex items-center gap-1.5 ${
                  isSelected
                    ? 'bg-[var(--accent-color)] text-white shadow-md scale-105'
                    : 'bg-[var(--glass-bg)] backdrop-blur-xl text-[var(--text-color)] border border-[var(--glass-border)] hover:border-[var(--accent-color)] hover:scale-105'
                }`}
              >
                <span>{tab.label}</span>
                {isToday && (
                  <span className={`text-[10px] px-1.5 py-0.5 rounded-full ${isSelected ? 'bg-white/25 text-white' : 'bg-[var(--accent-color)]/15 text-[var(--accent-color)]'}`}>
                    今日
                  </span>
                )}
              </button>
            );
          })}
        </div>
      ) : (
        <TagManager
          tags={tags}
          selectedTag={effectiveRecommendSelected ? '' : selectedTag}
          showTagManager={showTagManager}
          newTagInput={newTagInput}
          justAddedTag={justAddedTag}
          onTagSelect={handleRegularTagSelect}
          onTagDelete={handleDeleteTag}
          onToggleManager={() => setShowTagManager(!showTagManager)}
          onRestoreDefaults={handleRestoreDefaults}
          onNewTagInputChange={setNewTagInput}
          onAddTag={handleAddTag}
          onDragEnd={handleDragEnd}
          onJustAddedTagHandled={() => setJustAddedTag(false)}
          isLoadingTags={isLoadingTags}
          recommendTag={hasHistory ? {
            label: '为你推荐',
            isSelected: effectiveRecommendSelected,
            onSelect: handleRecommendSelect,
          } : undefined}
        />
      )}

      {!isTagManagementMode && (
        effectiveRecommendSelected ? (
          <MovieGrid
            movies={recommendMovies}
            loading={recommendLoading}
            hasMore={recommendHasMore}
            onMovieClick={handleMovieClick}
            prefetchRef={recommendPrefetchRef}
            loadMoreRef={recommendLoadMoreRef}
          />
        ) : isAnimeMode ? (
          <MovieGrid
            movies={animeMovies}
            loading={animeLoading}
            hasMore={animeHasMore}
            onMovieClick={handleMovieClick}
            prefetchRef={animePrefetchRef}
            loadMoreRef={animeLoadMoreRef}
          />
        ) : (
          <MovieGrid
            movies={movies}
            loading={loading}
            hasMore={hasMore}
            onMovieClick={handleMovieClick}
            prefetchRef={prefetchRef}
            loadMoreRef={loadMoreRef}
          />
        )
      )}
    </div>
  );
}
