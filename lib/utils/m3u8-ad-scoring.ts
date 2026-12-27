import {
    isSmallIntegerDurationBlock,
    isSmallNtscLikeBlock,
} from './m3u8-duration-grid';
import { extractFilename, extractSegmentLocation } from './m3u8-ad-pattern';
import type { Block, MainPattern } from './m3u8-ad-types';

export const AD_PATH_KEYWORDS = [
    'advert', 'preroll', 'midroll', 'postroll',
    'dai', 'vast', 'ima', 'adjump', 'commercial', 'sponsor',
    'guanggao', 'ppvod', '/ads/', '/ad/', 'ad_ts', 'ad-ts',
    'adinsert', 'advideo', 'bc_ad', 'gg_ad', 'v_ad_',
    'aomen', 'macau',
];

function scoreKeywords(block: Block, extraKeywords: string[]): number {
    const keywords = [
        ...AD_PATH_KEYWORDS,
        ...extraKeywords.filter(keyword => keyword.length > 2),
    ];

    return block.segments.reduce((score, segment) => {
        const url = segment.url.toLowerCase();
        return keywords.some(keyword => url.includes(keyword.toLowerCase()))
            ? score + 2.5
            : score;
    }, 0);
}

function scoreFilenameMismatch(block: Block, mainPattern: MainPattern): number {
    if (!mainPattern.filenameRegex || block.segments.length === 0) return 0;

    const allMismatch = block.segments.every(segment => (
        !mainPattern.filenameRegex?.test(extractFilename(segment.url))
    ));
    return allMismatch ? 1.5 : 0;
}

function scoreLocationMismatch(block: Block, mainPattern: MainPattern): number {
    if ((!mainPattern.pathPrefix && !mainPattern.origin) || block.segments.length === 0) {
        return 0;
    }

    const locations = block.segments.map(segment => extractSegmentLocation(segment.url));
    const allPathsMismatch = locations.every(location => (
        location.pathPrefix !== mainPattern.pathPrefix
    ));
    if (allPathsMismatch) return 5;

    const allOriginsMismatch = locations.every(location => (
        Boolean(mainPattern.origin && location.origin) && location.origin !== mainPattern.origin
    ));
    return allOriginsMismatch ? 3.5 : 0;
}

function scoreDurationMismatch(block: Block, mainPattern: MainPattern): number {
    if (mainPattern.avgDuration <= 0 || block.segments.length === 0 || block.segments.length > 6) {
        return 0;
    }

    const blockAverage = block.segments.reduce((sum, segment) => (
        sum + segment.duration
    ), 0) / block.segments.length;
    const durationRatio = blockAverage / mainPattern.avgDuration;
    return durationRatio < 0.6 || durationRatio > 1.8 ? 1.5 : 0;
}

function scoreDurationGrid(block: Block, mainPattern: MainPattern): number {
    if (!mainPattern.usesNtscLikeGrid && isSmallNtscLikeBlock(block.segments)) {
        return 3.5;
    }
    if (mainPattern.usesFilm24LikeGrid && isSmallIntegerDurationBlock(block.segments)) {
        return 3.5;
    }
    return 0;
}

function scoreEncryptionMismatch(block: Block, mainPattern: MainPattern): number {
    // Common CMS ad pattern: main video uses AES-128, inserted ad switches to METHOD=NONE
    if (mainPattern.isEncrypted && block.hasKeyMethodNone && block.segments.length <= 12) {
        return 4.0;
    }
    return 0;
}

export function scoreBlock(
    block: Block,
    mainPattern: MainPattern,
    extraKeywords: string[] = [],
    isDuplicateSignature: boolean = false,
): number {
    if (block.hasCueTag || block.hasAdMarker || isDuplicateSignature) return 10;

    return scoreKeywords(block, extraKeywords) +
        scoreFilenameMismatch(block, mainPattern) +
        scoreLocationMismatch(block, mainPattern) +
        scoreDurationMismatch(block, mainPattern) +
        scoreDurationGrid(block, mainPattern) +
        scoreEncryptionMismatch(block, mainPattern);
}

export const THRESHOLDS = {
    HIGH: 5,
    LOW: 3,
};

export function shouldFilterBlock(
    score: number,
    threshold: number = THRESHOLDS.HIGH,
): boolean {
    return score >= threshold;
}
