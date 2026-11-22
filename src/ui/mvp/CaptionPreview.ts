import { captionFrameAtTime, captionFrameInViewport, captionSafeRect, layoutCaption, resolveCaption,
    type CaptionFont, type CaptionPlacement } from '../../presentation/captionLayout';
import type { CaptionCue, CaptionRun } from '../../presentation/timedCaptions';
import { captionFontCSS, loadCaptionFont } from './CaptionFonts';
import { emptyCaptionDocument, type CaptionDocument } from './CaptionTrack';

/** MVP canvas adapter. The layout consumes fixed metrics and has no dependency on the DOM. */
export class CaptionPreview {
    readonly root = document.createElement('canvas');
    private readonly ctx = this.root.getContext('2d')!;
    private model = emptyCaptionDocument;
    private editing = false;
    private currentTime = 0;
    private shown?: CaptionCue;
    private opacity = 0;
    private layout?: ReturnType<typeof layoutCaption>;
    private width = 0;
    private height = 0;
    private revision = 0;
    private fontsReady = false;
    private drag?: { x: number; y: number; placement: CaptionPlacement };
    private readonly onNotice: (notice: string) => void;
    private readonly onDrop: (cue: CaptionCue, placement: CaptionPlacement) => void;

    constructor(stage: HTMLElement, onNotice: (notice: string) => void,
        onDrop: (cue: CaptionCue, placement: CaptionPlacement) => void) {
        this.onNotice = onNotice;
        this.onDrop = onDrop;
        this.root.className = 'mvp-caption-overlay';
        this.root.setAttribute('aria-hidden', 'true');
        stage.appendChild(this.root);
        new ResizeObserver(([entry]) => {
            this.width = entry.contentRect.width;
            this.height = entry.contentRect.height;
            const dpr = Math.min(window.devicePixelRatio || 1, 2);
            this.root.width = Math.round(this.width * dpr);
            this.root.height = Math.round(this.height * dpr);
            this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
            this.layout = undefined;
            if (this.fontsReady) this.relayout(); else this.paint();
        }).observe(stage);
        this.root.addEventListener('pointerdown', e => this.startDrag(e));
        this.root.addEventListener('pointermove', e => this.moveDrag(e));
        this.root.addEventListener('pointerup', e => {
            if (!this.drag || !this.shown) return;
            const placement = this.dragPlacement(e);
            this.drag = undefined;
            this.onDrop(this.shown, placement);
        });
        this.root.addEventListener('pointercancel', () => { this.drag = undefined; this.relayout(); });
    }

    setDocument(model: CaptionDocument): void {
        this.model = model;
        this.drag = undefined;
        const needed = new Map<CaptionFont, Set<CaptionRun['emphasis']>>();
        for (const cue of model.plan) {
            const font = resolveCaption(cue, model.appearance).font;
            let faces = needed.get(font);
            if (!faces) { faces = new Set(); needed.set(font, faces); }
            for (const line of cue.lines) for (const run of line) faces.add(run.emphasis);
        }
        for (const [font, faces] of needed) {
            for (const face of faces) void loadCaptionFont(font, face).catch(() => { /* The active cue reports font errors. */ });
        }
        this.show(this.currentTime, true);
    }

    setEditing(editing: boolean): void {
        if (editing === this.editing) return;
        this.editing = editing;
        this.drag = undefined;
        this.root.classList.toggle('is-editing', editing);
        this.paint();
    }

    show(timeMs: number, force = false): void {
        this.currentTime = timeMs;
        const frame = captionFrameAtTime(this.model.plan, this.model.appearance, timeMs);
        const next = frame?.cue;
        const opacity = frame?.opacity ?? 0;
        if (next === this.shown && !force) {
            if (opacity !== this.opacity) { this.opacity = opacity; this.paint(); }
            return;
        }
        this.shown = next;
        this.fontsReady = false;
        this.opacity = opacity;
        this.drag = undefined;
        const revision = ++this.revision;
        this.layout = undefined;
        this.paint();
        this.onNotice('');
        if (!next) return;
        const font = resolveCaption(next, this.model.appearance).font;
        const faces = new Set<CaptionRun['emphasis']>(next.lines.flatMap(line => line.map(run => run.emphasis)));
        void Promise.all([...faces].map(face => loadCaptionFont(font, face))).then(() => {
            if (this.revision === revision) { this.fontsReady = true; this.relayout(); }
        }, () => {
            if (this.revision === revision) this.onNotice(`Could not load ${font}. Reopen the editor to retry.`);
        });
    }

    private frame() { return captionFrameInViewport(this.width, this.height, this.model.aspect); }

    private calculate(cue: CaptionCue, placement?: CaptionPlacement) {
        const frame = this.frame();
        const settings = resolveCaption(cue, this.model.appearance);
        return layoutCaption(cue, placement ?? settings.placement, frame.width, frame.height, this.model.aspect,
            (text, face, size) => {
                this.ctx.font = captionFontCSS(settings.font, face, size);
                return this.ctx.measureText(text).width;
            });
    }

    private relayout(placement?: CaptionPlacement): void {
        if (!this.shown || !this.width || !this.height) return;
        this.layout = this.calculate(this.shown, placement);
        this.onNotice(this.layout.overflow ? 'This text does not fit the safe area. Widen the box or split the cue.' : '');
        this.paint();
    }

    private paint(): void {
        const ctx = this.ctx;
        ctx.clearRect(0, 0, this.width, this.height);
        if (!this.width || !this.height) return;
        const frame = this.frame();
        ctx.save();
        if (this.model.aspect !== '16:9') {
            ctx.fillStyle = 'rgba(0,0,0,.55)';
            ctx.fillRect(0, 0, frame.x, this.height);
            ctx.fillRect(frame.x + frame.width, 0, frame.x, this.height);
            ctx.fillRect(frame.x, 0, frame.width, frame.y);
            ctx.fillRect(frame.x, frame.y + frame.height, frame.width, frame.y);
        }
        ctx.translate(frame.x, frame.y);
        if (this.editing) {
            const safe = captionSafeRect(frame.width, frame.height, this.model.aspect);
            ctx.strokeStyle = 'rgba(255,255,255,.55)';
            ctx.setLineDash([4, 4]);
            ctx.strokeRect(safe.x, safe.y, safe.width, safe.height);
            ctx.setLineDash([]);
        }
        const layout = this.layout;
        if (layout && this.shown) {
            const { box, lines, size } = layout;
            if (!layout.overflow) {
                ctx.globalAlpha = this.opacity;
                ctx.fillStyle = 'rgba(3,5,12,.84)';
                ctx.beginPath();
                ctx.roundRect(box.x, box.y, box.width, box.height, size * .22);
                ctx.fill();
                ctx.fillStyle = '#fff';
                const { font } = resolveCaption(this.shown, this.model.appearance);
                for (const line of lines) {
                    let x = line.x;
                    for (const segment of line.segments) {
                        ctx.font = captionFontCSS(font, segment.emphasis, size);
                        ctx.fillText(segment.text, x, line.baseline);
                        x += segment.width;
                    }
                }
                ctx.globalAlpha = 1;
            }
            if (this.editing) {
                ctx.strokeStyle = layout.overflow ? '#ff8fa5' : '#00e5ff';
                ctx.strokeRect(box.x, box.y, box.width, box.height);
            }
        }
        ctx.restore();
    }

    private startDrag(event: PointerEvent): void {
        if (!this.editing || !this.shown || !this.layout || event.button !== 0) return;
        const frame = this.frame();
        const { box } = this.layout;
        const rect = this.root.getBoundingClientRect();
        const x = event.clientX - rect.left - frame.x;
        const y = event.clientY - rect.top - frame.y;
        if (x < box.x || x > box.x + box.width || y < box.y || y > box.y + box.height) return;
        this.drag = { x: event.clientX, y: event.clientY, placement: resolveCaption(this.shown, this.model.appearance).placement };
        this.root.setPointerCapture(event.pointerId);
    }

    private dragPlacement(event: PointerEvent): CaptionPlacement {
        const { x, y, placement } = this.drag!;
        const { safe, box } = this.layout!;
        const clamp = (value: number) => Math.max(0, Math.min(1, value));
        return { ...placement,
            x: clamp(placement.x + (event.clientX - x) / Math.max(1, safe.width - box.width)),
            y: clamp(placement.y + (event.clientY - y) / Math.max(1, safe.height - box.height)) };
    }

    private moveDrag(event: PointerEvent): void {
        if (this.drag) this.relayout(this.dragPlacement(event));
    }
}
