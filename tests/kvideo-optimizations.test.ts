import assert from 'node:assert/strict';
import test from 'node:test';

import {
  traditionalToSimplified,
  simplifiedToTraditional,
  resolveSearchQueries,
  getPrimarySearchQuery,
} from '../lib/utils/chinese-convert';
import { hasMinimumMatch, calculateRelevanceScore } from '../lib/utils/search';
import { getVideoQualityInfo, getQualityScore } from '../lib/utils/quality';
import { sortVideos } from '../lib/utils/sort';
import { DEFAULT_SOURCES } from '../lib/api/default-sources';
import { getSourceName } from '../lib/utils/source-names';
import { filterM3u8Ad } from '../lib/utils/m3u8-utils';
import {
  computeEnhancerCanvasSize,
  getVideoEnhanceBadge,
  modeToShaderUniform,
  VIDEO_ENHANCE_OPTIONS,
} from '../lib/player/webgl-enhancer';
import { normalizeVideoEnhanceMode } from '../lib/store/settings-store';
import type { Video } from '../lib/types';

test('Traditional Chinese search queries convert and resolve regional movie/anime aliases', () => {
  assert.equal(traditionalToSimplified('進擊的巨人'), '进击的巨人');
  assert.equal(traditionalToSimplified('頭文字d'), '头文字d');
  assert.equal(traditionalToSimplified('頭文字D'), '头文字D');
  assert.equal(simplifiedToTraditional('视频搜索设置'), '視頻搜索設置');
  assert.deepEqual(resolveSearchQueries('神隱少女'), ['千与千寻', '神隐少女']);
  assert.deepEqual(resolveSearchQueries('駭客任務'), ['黑客帝国', '骇客任务']);
  assert.equal(getPrimarySearchQuery('玩命關頭9'), '速度与激情9');
  assert.equal(getPrimarySearchQuery('航海王'), '海贼王');
});

test('hasMinimumMatch matches Traditional queries against Simplified titles and 1-char queries', () => {
  assert.equal(hasMinimumMatch('进击的巨人 最终季', '進擊的巨人'), true);
  assert.equal(hasMinimumMatch('头文字D第一季', '頭文字d'), true);
  assert.equal(hasMinimumMatch('无间道', '無間道'), true);
  assert.equal(hasMinimumMatch('千与千寻', '神隱少女'), true);
  assert.equal(hasMinimumMatch('速度与激情9', '玩命關頭9'), true);
  assert.equal(hasMinimumMatch('黑客帝国', '駭客任務'), true);
  assert.equal(hasMinimumMatch('龙猫', '龍'), true);
  assert.equal(hasMinimumMatch('完全不相关的电影', '進擊的巨人'), false);
});

test('calculateRelevanceScore and sortVideos prioritize higher video quality', () => {
  const baseVideo: Video = {
    vod_id: '1',
    vod_name: '流浪地球2',
    source: 'lzi',
    latency: 300,
  };

  const camVideo: Video = { ...baseVideo, vod_id: 'cam', vod_remarks: 'TC抢先版' };
  const hdVideo: Video = { ...baseVideo, vod_id: 'hd', vod_remarks: 'HD中字' };
  const fhdVideo: Video = { ...baseVideo, vod_id: 'fhd', vod_remarks: '1080P蓝光' };
  const uhdVideo: Video = { ...baseVideo, vod_id: 'uhd', vod_remarks: '4K臻彩' };

  assert.equal(getVideoQualityInfo(uhdVideo).tier, 'uhd');
  assert.equal(getVideoQualityInfo(fhdVideo).tier, 'fhd');
  assert.equal(getVideoQualityInfo(hdVideo).tier, 'hd');
  assert.equal(getVideoQualityInfo(camVideo).tier, 'cam');

  assert.ok(getQualityScore(uhdVideo) > getQualityScore(fhdVideo));
  assert.ok(getQualityScore(fhdVideo) > getQualityScore(hdVideo));
  assert.ok(getQualityScore(hdVideo) > getQualityScore(camVideo));

  // Traditional Chinese query scores Simplified title accurately
  const uhdScore = calculateRelevanceScore(uhdVideo, '流浪地球2');
  const camScore = calculateRelevanceScore(camVideo, '流浪地球2');
  assert.ok(uhdScore > camScore);

  const sortedByQuality = sortVideos([camVideo, hdVideo, uhdVideo, fhdVideo], 'quality-desc');
  assert.deepEqual(sortedByQuality.map(v => v.vod_id), ['uhd', 'fhd', 'hd', 'cam']);
});

test('DEFAULT_SOURCES provides curated enabled HTTPS video sources with display names', () => {
  assert.ok(DEFAULT_SOURCES.length >= 15);
  const ids = new Set<string>();
  for (const src of DEFAULT_SOURCES) {
    assert.ok(src.id.length > 0);
    assert.equal(ids.has(src.id), false, `Duplicate source id: ${src.id}`);
    ids.add(src.id);
    assert.ok(src.baseUrl.startsWith('https://'), `Source ${src.id} should use HTTPS`);
    assert.equal(src.enabled, true);
    assert.notEqual(getSourceName(src.id), src.id);
  }
});

test('filterM3u8Ad strips ppvod-ad-injected blocks and comments (lzi live pattern)', () => {
  const playlist = [
    '#EXTM3U',
    '#EXT-X-VERSION:3',
    '#EXT-X-TARGETDURATION:8',
    '#EXTINF:7.040000,',
    'c5316b5e050000073.ts',
    '#EXTINF:3.920000,',
    'c5316b5e050000074.ts',
    '# ppvod-ad-injected v1',
    '#EXT-X-DISCONTINUITY',
    '#EXTINF:6,',
    '/20261224/gLe77TjI_lz/1500kb/hls/254be312024000000.ts',
    '#EXTINF:3,',
    '/20261224/gLe77TjI_lz/1500kb/hls/254be312024000001.ts',
    '#EXT-X-DISCONTINUITY',
    '#EXTINF:5.440000,',
    'c5316b5e050000075.ts',
    '#EXT-X-ENDLIST',
  ].join('\n');

  const filtered = filterM3u8Ad(
    playlist,
    'https://v.cdnlz28.com/20250923/2326_a9bf234a/2000k/hls/mixed.m3u8',
    'heuristic'
  );

  assert.equal(filtered.includes('ppvod-ad-injected'), false);
  assert.equal(filtered.includes('gLe77TjI_lz'), false);
  assert.equal(filtered.includes('#EXT-X-DISCONTINUITY'), false);
  assert.equal(filtered.includes('c5316b5e050000074.ts'), true);
  assert.equal(filtered.includes('c5316b5e050000075.ts'), true);
});

test('filterM3u8Ad strips METHOD=NONE ad block inside AES-128 stream without breaking encryption (360zy live pattern)', () => {
  const playlist = [
    '#EXTM3U',
    '#EXT-X-VERSION:3',
    '#EXT-X-TARGETDURATION:6',
    '#EXT-X-KEY:METHOD=AES-128,URI="/20240516/zN7aNzzK/955kb/hls/key.key"',
    '#EXTINF:3,',
    '/20240516/zN7aNzzK/955kb/hls/AxD9viPH.ts',
    '#EXTINF:3,',
    '/20240516/zN7aNzzK/955kb/hls/EiiWzd2x.ts',
    '#EXTINF:3,',
    '/20240516/zN7aNzzK/955kb/hls/CWLHnSpt.ts',
    '#EXTINF:3,',
    '/20240516/zN7aNzzK/955kb/hls/rmaeufJO.ts',
    '#EXT-X-DISCONTINUITY',
    '#EXT-X-KEY:METHOD=NONE',
    '#EXTINF:5,',
    'https://vod.360zyx.vip/20261119/ODbur2pn/hls/zmfm19ou.ts',
    '#EXTINF:5,',
    'https://vod.360zyx.vip/20261119/ODbur2pn/hls/ATEDLeE0.ts',
    '#EXT-X-DISCONTINUITY',
    '#EXT-X-KEY:METHOD=AES-128,URI="/20240516/zN7aNzzK/955kb/hls/key.key"',
    '#EXTINF:3,',
    '/20240516/zN7aNzzK/955kb/hls/BerXBfw7.ts',
    '#EXT-X-ENDLIST',
  ].join('\n');

  const filtered = filterM3u8Ad(
    playlist,
    'https://vod2.maowushi.com/20240516/zN7aNzzK/955kb/hls/index.m3u8',
    'heuristic'
  );

  assert.equal(filtered.includes('vod.360zyx.vip'), false);
  assert.equal(filtered.includes('METHOD=NONE'), false);
  assert.equal(filtered.includes('METHOD=AES-128'), true);
  assert.equal(filtered.includes('EiiWzd2x.ts'), true);
  assert.equal(filtered.includes('BerXBfw7.ts'), true);
});

test('filterM3u8Ad preserves legitimate obfuscated discontinuity streams (dytt live pattern)', () => {
  const playlist = [
    '#EXTM3U',
    '#EXT-X-VERSION:3',
    '#EXT-X-TARGETDURATION:9',
    '#EXT-X-DISCONTINUITY',
    '#EXTINF:4.250,',
    '8e5c34e86ee5eae72d31fec3d8e3186e.ts?hash=aaa',
    '#EXTINF:6.208,',
    '4854087293880fd18658eb6abe1d948f.ts?hash=bbb',
    '#EXT-X-DISCONTINUITY',
    '#EXTINF:6.625,',
    'fe8280a505e3fd2daa5dc52edceabdea.ts?hash=ccc',
    '#EXTINF:4.125,',
    'f9adc60bb00916d9b0c26a536dc13dd4.ts?hash=ddd',
    '#EXT-X-ENDLIST',
  ].join('\n');

  const filtered = filterM3u8Ad(
    playlist,
    'https://svip.dyttplay1.com/20251221/8140_e2db7186/3000k/hls/mixed.m3u8',
    'heuristic'
  );

  assert.equal(filtered.includes('8e5c34e86ee5eae72d31fec3d8e3186e.ts'), true);
  assert.equal(filtered.includes('fe8280a505e3fd2daa5dc52edceabdea.ts'), true);
  assert.equal(filtered.includes('f9adc60bb00916d9b0c26a536dc13dd4.ts'), true);
});

test('WebGL video enhancer sizing and modes validate cleanly', () => {
  assert.equal(VIDEO_ENHANCE_OPTIONS.length, 5);
  assert.equal(normalizeVideoEnhanceMode('anime'), 'anime');
  assert.equal(normalizeVideoEnhanceMode('anime_strong'), 'anime_strong');
  assert.equal(normalizeVideoEnhanceMode('cinema'), 'cinema');
  assert.equal(normalizeVideoEnhanceMode('vivid'), 'vivid');
  assert.equal(normalizeVideoEnhanceMode('invalid'), 'off');
  assert.equal(modeToShaderUniform('off'), 0);
  assert.equal(modeToShaderUniform('cinema'), 1);
  assert.equal(modeToShaderUniform('anime'), 2);
  assert.equal(modeToShaderUniform('anime_strong'), 3);
  assert.equal(modeToShaderUniform('vivid'), 4);
  assert.equal(getVideoEnhanceBadge('anime'), 'AI 动画2K');
  assert.equal(getVideoEnhanceBadge('anime_strong'), 'AI 极致2K+');

  // 720p video on 2K (2560x1440) display upscales natively to 2560x1440
  const upscaled2k = computeEnhancerCanvasSize(1280, 720, 2560, 1440, 1);
  assert.deepEqual(upscaled2k, { width: 2560, height: 1440 });

  // 608p video (1080x608) on 2K display also upscales to full 2K without CSS stretch
  const from608p = computeEnhancerCanvasSize(1080, 608, 2560, 1440, 1);
  assert.ok(from608p.width >= 2550 && from608p.height >= 1435);

  // Caps safely at 4K ceiling
  const capped = computeEnhancerCanvasSize(1920, 1080, 5120, 2880, 2);
  assert.deepEqual(capped, { width: 3840, height: 2160 });
});
