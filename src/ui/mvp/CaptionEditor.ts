import { captionAspects, captionFonts, captionKey, resolveCaption, type CaptionAspect, type CaptionFont,
    type CaptionPlacement, type CaptionStyleOverride } from '../../presentation/captionLayout';
import { captionLimits, parseTimedCaptions, type CaptionCue, type CaptionDiagnostic } from '../../presentation/timedCaptions';
import { CaptionPreview } from './CaptionPreview';
import { captionFontCSS, loadCaptionFont } from './CaptionFonts';
import { emptyCaptionDocument, readCaptionTrack, writeCaptionTrack, type CaptionDocument } from './CaptionTrack';

const errors: Record<CaptionDiagnostic['code'], string> = {
    'source-size': 'Markdown exceeds 64,000 characters.', duration: 'The track duration is unavailable.',
    header: 'Expected a time range such as 00:00.000 --> 00:04.000.', 'outside-cue': 'Add a timestamp header before the text.',
    interval: 'End time must be after start time.', 'track-range': 'The cue ends after the track.',
    empty: 'This cue needs text.', 'line-size': 'Use at most 200 characters per line.', 'line-count': 'Use at most eight lines.',
    'cue-count': 'Use at most 256 cues.', overlap: 'This cue overlaps another cue.',
};
const timestamp = (ms: number) => {
    const minutes = Math.floor(ms / 60000);
    const seconds = (ms % 60000) / 1000;
    return String(minutes).padStart(2, '0') + ':' + seconds.toFixed(3).padStart(6, '0');
};
const example = '## 00:00.000 --> 00:02.000 [title]\n**NEON PULSE**\n_Árvíztűrő tükörfúrógép_';

export class CaptionEditor {
    readonly root = document.createElement('section');
    private readonly preview: CaptionPreview;
    private readonly button: HTMLButtonElement;
    private readonly panel: HTMLElement;
    private readonly source: HTMLTextAreaElement;
    private readonly status: HTMLElement;
    private readonly layoutStatus: HTMLElement;
    private readonly lint: HTMLElement;
    private readonly timeline: HTMLElement;
    private readonly cueSelect: HTMLSelectElement;
    private readonly position: HTMLFieldSetElement;
    private readonly form: HTMLFormElement;
    private readonly sample: HTMLElement;
    private readonly defaults: HTMLSelectElement;
    private readonly undo: HTMLButtonElement;
    private readonly redo: HTMLButtonElement;
    private readonly seek: (seconds: number) => void;
    private track: string | null = null;
    private duration = 0;
    private model = emptyCaptionDocument;
    private past: CaptionDocument[] = [];
    private future: CaptionDocument[] = [];
    private selected = '';
    private timeMs = 0;
    private playing = false;
    private sampleRevision = 0;
    private importRevision = 0;
    private projectedPlan = emptyCaptionDocument.plan;

    constructor(stage: HTMLElement, seek: (seconds: number) => void) {
        this.seek = seek;
        this.root.className = 'mvp-caption-editor';
        const options = captionFonts.map(font => `<option>${font}</option>`).join('');
        this.root.innerHTML = `
            <button type="button" class="mvp-btn" data-open disabled aria-expanded="false" aria-controls="mvp-caption-panel">Captions</button>
            <div id="mvp-caption-panel" class="mvp-caption-panel" hidden>
                <form>
                    <div class="mvp-caption-actions">
                        <label class="mvp-btn mvp-caption-import">Import Markdown<input data-file type="file" accept=".md,.markdown,.txt,text/markdown,text/plain" aria-label="Import Markdown file"></label>
                        <button type="submit" class="mvp-btn mvp-btn-accent">Apply Markdown</button>
                        <button type="button" class="mvp-btn" data-undo>Undo</button>
                        <button type="button" class="mvp-btn" data-redo>Redo</button>
                    </div>
                    <label>Timed Markdown<textarea rows="5" spellcheck="false"></textarea></label>
                    <p data-status role="status"></p>
                    <div class="mvp-caption-settings">
                        <label>Preview frame<select data-aspect>${captionAspects.map(aspect => `<option>${aspect}</option>`).join('')}</select></label>
                        <label>Track font<select data-font>${options}</select></label>
                    </div>
                    <p class="mvp-caption-font-sample" data-sample>Árvíztűrő tükörfúrógép · 0123</p>
                    <div class="mvp-caption-timeline" data-timeline aria-label="Caption timeline" role="group"></div>
                    <div class="mvp-caption-cue-picker">
                        <label>Cue<select data-cue></select></label>
                        <button type="button" class="mvp-btn" data-jump>Jump to cue</button>
                    </div>
                    <fieldset>
                        <legend>Cue placement</legend>
                        <div class="mvp-caption-settings">
                            <label>Horizontal<input data-x type="range" min="0" max="100" step="1"></label>
                            <label>Vertical<input data-y type="range" min="0" max="100" step="1"></label>
                            <label>Width<input data-width type="range" min="35" max="100" step="1"></label>
                            <label>Alignment<select data-align><option value="left">Left</option><option value="center">Center</option><option value="right">Right</option></select></label>
                            <label>Cue font<select data-cue-font><option value="">Use track font</option>${options}</select></label>
                            <label data-fade-label>Title transition<select data-fade><option value="0">Cut</option><option value="120">Fade 120 ms</option><option value="160">Fade 160 ms</option><option value="200">Fade 200 ms</option></select></label>
                        </div>
                    </fieldset>
                    <p data-lint></p>
                    <p data-layout role="status"></p>
                </form>
            </div>`;
        const get = <T extends HTMLElement>(selector: string) => this.root.querySelector<T>(selector)!;
        this.button = get('[data-open]');
        this.panel = get('.mvp-caption-panel');
        this.source = get('textarea');
        this.source.placeholder = example;
        this.form = get('form');
        this.status = get('[data-status]');
        this.layoutStatus = get('[data-layout]');
        this.lint = get('[data-lint]');
        this.timeline = get('[data-timeline]');
        this.cueSelect = get('[data-cue]');
        this.position = get('fieldset');
        this.defaults = get('[data-font]');
        this.undo = get('[data-undo]');
        this.redo = get('[data-redo]');
        this.sample = get('[data-sample]');
        this.preview = new CaptionPreview(stage, notice => { this.layoutStatus.textContent = notice; },
            (cue, placement) => this.override(cue, { placement }));
        this.button.addEventListener('click', () => this.toggle(this.panel.hasAttribute('hidden')));
        this.form.addEventListener('submit', event => { event.preventDefault(); this.applySource(this.source.value); });
        this.source.addEventListener('input', () => { this.importRevision++; this.notice('Apply Markdown to update the preview.'); });
        get<HTMLInputElement>('[data-file]').addEventListener('change', event => void this.importFile(event.currentTarget as HTMLInputElement));
        this.undo.addEventListener('click', () => this.restore(this.past, this.future));
        this.redo.addEventListener('click', () => this.restore(this.future, this.past));
        this.panel.addEventListener('keydown', event => {
            if (event.target === this.source || event.isComposing || event.altKey || !(event.ctrlKey || event.metaKey)) return;
            const key = event.key.toLowerCase();
            if (key !== 'z' && key !== 'y') return;
            event.preventDefault();
            if (!event.repeat) {
                if (key === 'y' || event.shiftKey) this.restore(this.future, this.past);
                else this.restore(this.past, this.future);
            }
        });
        get<HTMLSelectElement>('[data-aspect]').addEventListener('change', event => this.commit({ ...this.model,
            aspect: (event.currentTarget as HTMLSelectElement).value as CaptionAspect }));
        this.defaults.addEventListener('change', () => this.commit({ ...this.model,
            appearance: { ...this.model.appearance, font: this.defaults.value as CaptionFont } }));
        this.cueSelect.addEventListener('change', () => this.activate(this.cueSelect.value));
        get('[data-jump]').addEventListener('click', () => this.activate(this.selected));
        this.position.addEventListener('change', event => this.changeCue(event.target as HTMLInputElement | HTMLSelectElement));
    }

    loadTrack(hash: string | null, seconds: number): void {
        this.importRevision++;
        this.track = hash;
        this.duration = Math.floor(seconds * 1000);
        this.timeMs = 0;
        this.playing = false;
        this.past = [];
        this.future = [];
        this.selected = '';
        this.model = emptyCaptionDocument;
        this.button.disabled = !hash;
        this.toggle(false);
        this.notice('');
        if (hash) {
            try { this.model = readCaptionTrack(localStorage, hash, this.duration); }
            catch { this.notice('Saved captions could not be loaded. You can import the Markdown again.'); }
        }
        this.publish(true);
    }

    updateTime(seconds: number, playing: boolean): void {
        this.timeMs = seconds * 1000;
        this.playing = playing;
        this.updatePreview();
    }

    close(): void { this.toggle(false); }
    hasCues(): boolean { return this.model.plan.length > 0; }
    ownsInput(target: EventTarget | null): boolean { return target instanceof Node && this.root.contains(target); }

    private updatePreview(force = false): void {
        this.preview.setEditing(!this.panel.hidden && !this.playing);
        this.preview.show(this.timeMs, force);
    }

    private toggle(open: boolean): void {
        this.panel.hidden = !open;
        this.button.setAttribute('aria-expanded', String(open));
        if (!open && this.panel.contains(document.activeElement)) this.button.focus();
        if (open) { this.refreshCue(); this.renderSample(); }
        this.updatePreview(open);
    }

    private notice(message: string): void { this.status.textContent = message; }

    private applySource(source: string): void {
        if (!this.track) return;
        this.importRevision++;
        const parsed = parseTimedCaptions(source, this.duration);
        if (!parsed.ok) {
            this.notice(parsed.diagnostics.map(issue => `Line ${issue.line} · ${errors[issue.code]}`).join('\n'));
            return;
        }
        const cues = Object.fromEntries(parsed.plan.flatMap(cue => {
            const key = captionKey(cue);
            const style = this.model.appearance.cues[key];
            return style ? [[key, { ...style, fade: cue.style === 'title' ? style.fade : undefined }]] : [];
        }));
        this.commit({ ...this.model, source, plan: parsed.plan, appearance: { ...this.model.appearance, cues } }, true);
    }

    private async importFile(input: HTMLInputElement): Promise<void> {
        const file = input.files?.[0];
        input.value = '';
        if (!file || !this.track) return;
        const revision = ++this.importRevision;
        if (file.size > captionLimits.sourceUnits * 4 + 3) { this.notice('The Markdown file is too large.'); return; }
        try {
            const contents = await file.text();
            if (revision !== this.importRevision) return;
            this.source.value = contents;
            this.applySource(contents);
        } catch {
            if (revision === this.importRevision) this.notice('Could not read this file.');
        }
    }

    private commit(model: CaptionDocument, replaceSource = false): void {
        if (!this.track) return;
        this.past.push(this.model);
        if (this.past.length > 20) this.past.shift();
        this.future = [];
        this.model = model;
        this.save();
        this.publish(replaceSource);
    }

    private restore(from: CaptionDocument[], to: CaptionDocument[]): void {
        const model = from.pop();
        if (!model) return;
        this.importRevision++;
        to.push(this.model);
        this.model = model;
        this.save();
        this.publish(true);
    }

    private save(): void {
        try {
            writeCaptionTrack(localStorage, this.track!, this.model);
            this.notice(this.source.value === this.model.source ? 'Saved for this track.'
                : 'Caption settings saved. Apply Markdown to save the text draft.');
        }
        catch { this.notice('Browser storage could not save the edit. It is available in this session.'); }
    }

    private publish(replaceSource: boolean): void {
        if (replaceSource) this.source.value = this.model.source;
        this.undo.disabled = !this.past.length;
        this.redo.disabled = !this.future.length;
        this.defaults.value = this.model.appearance.font;
        this.form.querySelector<HTMLSelectElement>('[data-aspect]')!.value = this.model.aspect;
        this.preview.setDocument(this.model);
        this.updatePreview();
        this.renderTimeline();
        if (!this.panel.hidden) { this.refreshCue(); this.renderSample(); }
    }

    private renderTimeline(): void {
        const rebuild = this.projectedPlan !== this.model.plan || !this.cueSelect.options.length;
        this.projectedPlan = this.model.plan;
        if (rebuild) {
            this.cueSelect.replaceChildren();
            this.timeline.replaceChildren();
        }
        this.timeline.hidden = !this.model.plan.length;
        if (!this.model.plan.length) {
            if (rebuild) this.cueSelect.add(new Option('No cues', ''));
            this.cueSelect.disabled = true;
            this.selected = '';
            return;
        }
        this.cueSelect.disabled = false;
        if (!this.model.plan.some(cue => captionKey(cue) === this.selected)) this.selected = captionKey(this.model.plan[0]);
        for (const [index, cue] of this.model.plan.entries()) {
            const id = captionKey(cue);
            const label = `${timestamp(cue.startMs)} – ${timestamp(cue.endMs)} · ${cue.lines[0].map(run => run.text).join('')}`;
            const marker = rebuild ? document.createElement('button') : this.timeline.children[index] as HTMLButtonElement;
            if (rebuild) {
                this.cueSelect.add(new Option(label, id));
                marker.type = 'button';
                marker.dataset.cue = id;
                marker.setAttribute('aria-label', label);
                marker.title = label;
                marker.style.setProperty('--cue-start', `${cue.startMs / this.duration * 100}%`);
                marker.style.setProperty('--cue-width', `${(cue.endMs - cue.startMs) / this.duration * 100}%`);
                marker.addEventListener('click', () => this.activate(id));
                this.timeline.appendChild(marker);
            }
            const { fade } = resolveCaption(cue, this.model.appearance);
            if (fade) marker.style.setProperty('--cue-fade', `${Math.min(50, 100 * fade / (cue.endMs - cue.startMs))}%`);
            else marker.style.removeProperty('--cue-fade');
        }
    }

    private activate(id: string): void {
        this.selected = id;
        this.refreshCue();
        this.renderSample();
        const cue = this.currentCue();
        if (cue) {
            const { fade } = resolveCaption(cue, this.model.appearance);
            const time = cue.startMs + Math.min(fade, (cue.endMs - cue.startMs) / 2);
            this.seek(time / 1000);
        }
    }

    private currentCue(): CaptionCue | undefined {
        return this.model.plan.find(cue => captionKey(cue) === this.selected);
    }

    private refreshCue(): void {
        const cue = this.currentCue();
        this.position.disabled = !cue;
        this.form.querySelector<HTMLButtonElement>('[data-jump]')!.disabled = !cue;
        this.cueSelect.value = this.selected;
        for (const marker of this.timeline.querySelectorAll('button'))
            marker.setAttribute('aria-pressed', String(marker.dataset.cue === this.selected));
        this.lint.textContent = '';
        if (!cue) {
            this.position.querySelector<HTMLElement>('[data-fade-label]')!.hidden = true;
            return;
        }
        const resolved = resolveCaption(cue, this.model.appearance);
        for (const [key, value] of Object.entries(resolved.placement)) {
            this.position.querySelector<HTMLInputElement | HTMLSelectElement>(`[data-${key}]`)!.value =
                typeof value === 'number' ? String(Math.round(value * 100)) : value;
        }
        this.position.querySelector<HTMLSelectElement>('[data-cue-font]')!.value = this.model.appearance.cues[this.selected]?.font ?? '';
        this.position.querySelector<HTMLElement>('[data-fade-label]')!.hidden = cue.style !== 'title';
        this.position.querySelector<HTMLSelectElement>('[data-fade]')!.value = String(resolved.fade);
        const hold = cue.endMs - cue.startMs - 2 * resolved.fade;
        const characters = cue.lines.flatMap(line => line).reduce((count, run) => count + [...run.text].length, 0);
        if (hold < 800 || characters * 1000 > 20 * hold)
            this.lint.textContent = 'Short reading time. Consider extending or splitting this cue.';
    }

    private changeCue(target: HTMLInputElement | HTMLSelectElement): void {
        const cue = this.currentCue();
        if (!cue) return;
        if ('cueFont' in target.dataset) this.override(cue, { font: (target.value || undefined) as CaptionFont | undefined });
        else if ('fade' in target.dataset) this.override(cue, { fade: Number(target.value) as CaptionStyleOverride['fade'] });
        else {
            const get = (key: string) => this.position.querySelector<HTMLInputElement | HTMLSelectElement>(`[data-${key}]`)!.value;
            this.override(cue, { placement: { x: Number(get('x')) / 100, y: Number(get('y')) / 100,
                width: Number(get('width')) / 100, align: get('align') as CaptionPlacement['align'] } });
        }
    }

    private override(cue: CaptionCue, value: CaptionStyleOverride): void {
        this.selected = captionKey(cue);
        const cues = this.model.appearance.cues;
        this.commit({ ...this.model, appearance: { ...this.model.appearance,
            cues: { ...cues, [this.selected]: { ...cues[this.selected], ...value } } } });
    }

    private renderSample(): void {
        const cue = this.currentCue();
        const font = cue ? resolveCaption(cue, this.model.appearance).font : this.model.appearance.font;
        const revision = ++this.sampleRevision;
        this.sample.style.font = '';
        this.sample.textContent = 'Loading ' + font + '…';
        void loadCaptionFont(font, 'none').then(() => {
            if (revision !== this.sampleRevision) return;
            this.sample.style.font = captionFontCSS(font, 'none', 22);
            this.sample.textContent = 'Árvíztűrő tükörfúrógép · 0123';
        }, () => {
            if (revision === this.sampleRevision) this.sample.textContent = 'Could not load ' + font + '.';
        });
    }
}
