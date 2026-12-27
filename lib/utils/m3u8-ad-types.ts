export interface Segment {
    url: string;
    duration: number;
    lineIndex: number;
}

export interface Block {
    segments: Segment[];
    startLineIndex: number;
    endLineIndex: number;
    hasCueTag: boolean;
    hasAdMarker?: boolean;
    hasKeyMethodNone?: boolean;
    hasEncryptionKey?: boolean;
    keyLine?: string | null;
}

export interface MainPattern {
    filenameRegex: RegExp | null;
    avgDuration: number;
    commonPrefix: string;
    pathPrefix: string;
    origin: string;
    usesNtscLikeGrid: boolean;
    usesFilm24LikeGrid: boolean;
    isEncrypted?: boolean;
    mainKeyLine?: string | null;
}

export interface SegmentLocation {
    origin: string;
    pathPrefix: string;
}
