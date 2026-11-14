import type { CaptionFont } from '../../presentation/captionLayout';
import type { CaptionRun } from '../../presentation/timedCaptions';

const families: Record<CaptionFont, string> = {
    Inter: 'inter', 'Barlow Semi Condensed': 'barlowsemicondensed', 'Exo 2': 'exo2',
    'Chakra Petch': 'chakrapetch', 'IBM Plex Mono': 'ibmplexmono',
};
const pending = new Map<string, Promise<void>>();
const family = (font: CaptionFont) => 'mvp-caption-' + families[font];
const face = (emphasis: CaptionRun['emphasis']) => emphasis === 'bold' ? 'bold' : emphasis === 'italic' ? 'italic' : 'medium';

export function captionFontCSS(font: CaptionFont, emphasis: CaptionRun['emphasis'], size: number): string {
    return `${emphasis === 'italic' ? 'italic' : 'normal'} ${emphasis === 'bold' ? 700 : 500} ${size}px "${family(font)}", sans-serif`;
}

export function loadCaptionFont(font: CaptionFont, emphasis: CaptionRun['emphasis']): Promise<void> {
    const key = families[font] + '-' + face(emphasis);
    const current = pending.get(key);
    if (current) return current;
    const url = import.meta.env.BASE_URL + 'fonts/captions/' + key + '.woff2';
    const result = new FontFace(family(font), `url("${url}") format("woff2")`, {
        weight: emphasis === 'bold' ? '700' : '500', style: emphasis === 'italic' ? 'italic' : 'normal',
    }).load().then(loaded => { document.fonts.add(loaded); }, error => { pending.delete(key); throw error; });
    pending.set(key, result);
    return result;
}
