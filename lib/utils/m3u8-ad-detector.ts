import type { Block } from './m3u8-ad-types';

export type { Block, MainPattern, Segment } from './m3u8-ad-types';
export { learnMainPattern } from './m3u8-ad-pattern';
export { findDuplicateSignatureBlockIndices } from './m3u8-ad-signatures';
export {
    AD_PATH_KEYWORDS,
    scoreBlock,
    shouldFilterBlock,
    THRESHOLDS,
} from './m3u8-ad-scoring';

const AD_COMMENT_MARKER_PATTERN = /^#\s*(?:ppvod-ad-injected|ad[-_ ]?injected|ad[-_ ]?start|ad[-_ ]?insert|ext-x-ad)/i;

export function isAdInjectionComment(trimmedLine: string): boolean {
    return AD_COMMENT_MARKER_PATTERN.test(trimmedLine);
}

export function parseBlocks(lines: string[]): Block[] {
    const blocks: Block[] = [];
    let pendingAdMarker = false;
    let currentBlock: Block = {
        segments: [],
        startLineIndex: 0,
        endLineIndex: 0,
        hasCueTag: false,
        hasAdMarker: false,
        hasKeyMethodNone: false,
        hasEncryptionKey: false,
        keyLine: null,
    };

    for (let index = 0; index < lines.length; index += 1) {
        const line = lines[index].trim();

        if (isAdInjectionComment(line)) {
            if (currentBlock.segments.length === 0) {
                currentBlock.hasAdMarker = true;
            } else {
                // Usually placed right before the ad block's #EXT-X-DISCONTINUITY
                pendingAdMarker = true;
            }
            continue;
        }

        if (line.startsWith('#EXT-X-CUE-OUT') || line.startsWith('#EXT-X-CUE-IN')) {
            currentBlock.hasCueTag = true;
        }

        if (line.startsWith('#EXT-X-KEY:')) {
            if (/METHOD=NONE/i.test(line)) {
                currentBlock.hasKeyMethodNone = true;
            } else {
                currentBlock.hasEncryptionKey = true;
                currentBlock.keyLine = line;
            }
        }

        if (line === '#EXT-X-DISCONTINUITY') {
            if (currentBlock.segments.length > 0) {
                currentBlock.endLineIndex = index - 1;
                blocks.push(currentBlock);
            }
            currentBlock = {
                segments: [],
                startLineIndex: index + 1,
                endLineIndex: 0,
                hasCueTag: false,
                hasAdMarker: pendingAdMarker,
                hasKeyMethodNone: false,
                hasEncryptionKey: false,
                keyLine: null,
            };
            pendingAdMarker = false;
            continue;
        }

        if (!line.startsWith('#EXTINF:')) continue;

        const durationMatch = line.match(/#EXTINF:([\d.]+)/);
        const duration = durationMatch ? Number.parseFloat(durationMatch[1]) : 0;
        const url = lines[index + 1]?.trim();
        if (url && !url.startsWith('#')) {
            currentBlock.segments.push({
                url,
                duration,
                lineIndex: index + 1,
            });
        }
    }

    if (currentBlock.segments.length > 0) {
        currentBlock.endLineIndex = lines.length - 1;
        blocks.push(currentBlock);
    }

    return blocks;
}
