import { captionAtTime, type CaptionCue, type CaptionPlan, type CaptionRun } from './timedCaptions.ts';

export const captionFonts = ['Inter', 'Barlow Semi Condensed', 'Exo 2', 'Chakra Petch', 'IBM Plex Mono'] as const;
export type CaptionFont = typeof captionFonts[number];
export const captionAspects = ['16:9', '9:16', '1:1'] as const;
export type CaptionAspect = typeof captionAspects[number];
export type CaptionPlacement = Readonly<{
    x: number; y: number; width: number; align: 'left' | 'center' | 'right';
}>;
export type CaptionStyleOverride = Readonly<{
    placement?: CaptionPlacement;
    font?: CaptionFont;
    fade?: 0 | 120 | 160 | 200;
}>;
export type CaptionAppearance = Readonly<{
    font: CaptionFont;
    cues: Readonly<Record<string, CaptionStyleOverride>>;
}>;
export type CaptionRect = Readonly<{ x: number; y: number; width: number; height: number }>;

const safeInsets = { '16:9': [0.05, 0.05], '9:16': [0.10, 0.12], '1:1': [0.08, 0.08] } as const;
const defaults: CaptionPlacement = Object.freeze({ x: 0.5, y: 1, width: 0.88, align: 'center' });
const fontSizes = { small: 24, normal: 34, title: 50 } as const;

export function captionKey(cue: CaptionCue): string {
    return `${cue.startMs}-${cue.endMs}`;
}

export function captionSafeRect(width: number, height: number, aspect: CaptionAspect): CaptionRect {
    const [x, y] = safeInsets[aspect];
    return { x: width * x, y: height * y, width: width * (1 - 2 * x), height: height * (1 - 2 * y) };
}

export function captionFrameInViewport(width: number, height: number, aspect: CaptionAspect): CaptionRect {
    const ratio = aspect === '16:9' ? 16 / 9 : aspect === '9:16' ? 9 / 16 : 1;
    const frameWidth = Math.min(width, height * ratio);
    const frameHeight = frameWidth / ratio;
    return { x: (width - frameWidth) / 2, y: (height - frameHeight) / 2, width: frameWidth, height: frameHeight };
}

export function resolveCaption(cue: CaptionCue, appearance: CaptionAppearance) {
    const override = appearance.cues[captionKey(cue)];
    return { placement: override?.placement ?? defaults, font: override?.font ?? appearance.font,
        fade: cue.style === 'title' ? override?.fade ?? 0 : 0 };
}

export function captionFrameAtTime(plan: CaptionPlan, appearance: CaptionAppearance, timeMs: number) {
    const cue = captionAtTime(plan, timeMs);
    if (!cue) return undefined;
    const { fade } = resolveCaption(cue, appearance);
    const opacity = fade ? Math.min(1, (timeMs - cue.startMs) / fade, (cue.endMs - timeMs) / fade) : 1;
    return { cue, opacity };
}

type Segment = Readonly<{ text: string; emphasis: CaptionRun['emphasis']; width: number }>;
type LayoutLine = Readonly<{ x: number; baseline: number; segments: readonly Segment[] }>;
type Measure = (text: string, emphasis: CaptionRun['emphasis'], size: number) => number;

export function layoutCaption(cue: CaptionCue, placement: CaptionPlacement, width: number, height: number,
    aspect: CaptionAspect, measure: Measure) {
    const safe = captionSafeRect(width, height, aspect);
    const size = fontSizes[cue.style] * Math.min(width, height) / 720;
    const leading = size * 1.24;
    const padding = size * 0.42;
    const boxWidth = safe.width * placement.width;
    const available = boxWidth - 2 * padding;
    const rows: { width: number; segments: Segment[] }[] = [];
    let overflow = available <= 0;
    for (const explicit of cue.lines) {
        const words: Segment[][] = [];
        let word: Segment[] = [];
        let spaces: Segment[] = [];
        for (const run of explicit) {
            for (const text of run.text.match(/\s+|\S+/gu) ?? []) {
                const segment = { text, emphasis: run.emphasis, width: measure(text, run.emphasis, size) };
                if (/^\s/u.test(text)) {
                    if (word.length) { words.push(word); word = []; }
                    spaces.push(segment);
                } else {
                    if (spaces.length && words.length) words.push(spaces);
                    spaces = [];
                    word.push(segment);
                }
            }
        }
        if (word.length) words.push(word);
        let row = { width: 0, segments: [] as Segment[] };
        let gap: Segment[] = [];
        for (const parts of words) {
            if (/^\s/u.test(parts[0].text)) { gap = parts; continue; }
            const wordWidth = parts.reduce((sum, part) => sum + part.width, 0);
            overflow ||= wordWidth > available;
            const gapWidth = gap.reduce((sum, part) => sum + part.width, 0);
            if (row.segments.length && row.width + gapWidth + wordWidth > available) {
                rows.push(row);
                row = { width: 0, segments: [] };
            }
            if (row.segments.length) { row.segments.push(...gap); row.width += gapWidth; }
            row.segments.push(...parts);
            row.width += wordWidth;
            gap = [];
        }
        rows.push(row);
    }
    const boxHeight = leading * rows.length + 2 * padding;
    overflow ||= boxHeight > safe.height;
    const x = safe.x + (safe.width - boxWidth) * placement.x;
    const y = safe.y + Math.max(0, safe.height - boxHeight) * placement.y;
    const lines: LayoutLine[] = rows.map((row, i) => ({
        x: x + padding + (available - row.width) * (placement.align === 'left' ? 0 : placement.align === 'right' ? 1 : 0.5),
        baseline: y + padding + leading * i + size,
        segments: row.segments,
    }));
    return { box: { x, y, width: boxWidth, height: boxHeight }, safe, lines, size, overflow };
}
