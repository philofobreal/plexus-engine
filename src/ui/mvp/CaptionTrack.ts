import { captionAspects, captionFonts, captionKey, type CaptionAppearance, type CaptionAspect, type CaptionFont,
    type CaptionPlacement, type CaptionStyleOverride } from '../../presentation/captionLayout.ts';
import { captionLimits, parseTimedCaptions, type CaptionPlan } from '../../presentation/timedCaptions.ts';

export type CaptionDocument = Readonly<{ source: string; plan: CaptionPlan; aspect: CaptionAspect; appearance: CaptionAppearance }>;
export const emptyCaptionDocument: CaptionDocument = Object.freeze({
    source: '', plan: Object.freeze([]), aspect: '16:9', appearance: Object.freeze({ font: 'Inter', cues: Object.freeze({}) })
});
const storageKey = (hash: string) => 'plexus.mvp.captions.v1.' + hash;
const record = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const unit = (value: unknown, min: number): value is number => typeof value === 'number' && value >= min && value <= 1;
const font = (value: unknown): value is CaptionFont => captionFonts.some(name => name === value);

function placement(value: unknown): CaptionPlacement | undefined {
    if (!record(value) || !unit(value.x, 0) || !unit(value.y, 0) || !unit(value.width, 0.35)
        || (value.align !== 'left' && value.align !== 'center' && value.align !== 'right')) return undefined;
    return Object.freeze({ x: value.x, y: value.y, width: value.width, align: value.align });
}

export function readCaptionTrack(storage: Pick<Storage, 'getItem'>, hash: string, durationMs: number): CaptionDocument {
    const raw = storage.getItem(storageKey(hash));
    if (raw === null) return emptyCaptionDocument;
    if (raw.length > captionLimits.sourceUnits * 6 + 64000) throw new Error('Saved captions exceed the storage limit.');
    const value: unknown = JSON.parse(raw);
    if (!record(value) || typeof value.source !== 'string' || !record(value.appearance)) throw new Error('Invalid saved captions.');
    const parsed = parseTimedCaptions(value.source, durationMs);
    if (!parsed.ok) throw new Error('Saved caption timing does not fit this track.');
    const overrides = record(value.appearance.cues) ? value.appearance.cues : {};
    const cues: Record<string, CaptionStyleOverride> = {};
    for (const cue of parsed.plan) {
        const key = captionKey(cue);
        const override = overrides[key];
        if (!record(override)) continue;
        const fade = override.fade;
        cues[key] = Object.freeze({
            placement: placement(override.placement), font: font(override.font) ? override.font : undefined,
            fade: cue.style === 'title' && (fade === 0 || fade === 120 || fade === 160 || fade === 200) ? fade : undefined,
        });
    }
    const aspect = captionAspects.find(aspect => aspect === value.aspect) ?? '16:9';
    return Object.freeze({ source: value.source, plan: parsed.plan, aspect,
        appearance: Object.freeze({ font: font(value.appearance.font) ? value.appearance.font : 'Inter', cues: Object.freeze(cues) }) });
}

export function writeCaptionTrack(storage: Pick<Storage, 'setItem'>, hash: string, document: CaptionDocument): void {
    const { source, aspect, appearance } = document;
    storage.setItem(storageKey(hash), JSON.stringify({ source, aspect, appearance }));
}
