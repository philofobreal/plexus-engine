import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { parseTimedCaptions, captionAtTime, captionLimits } from '../src/presentation/timedCaptions.ts';
import { captionFonts, captionFrameAtTime, captionFrameInViewport, captionKey, layoutCaption, resolveCaption }
    from '../src/presentation/captionLayout.ts';
import { emptyCaptionDocument, readCaptionTrack, writeCaptionTrack } from '../src/ui/mvp/CaptionTrack.ts';

const block = (start, end, text, style = '') => `## ${start} --> ${end}${style ? ' [' + style + ']' : ''}\n${text}`;

test('timed Markdown retains accented text, styles and explicit paragraph breaks', () => {
    const parsed = parseTimedCaptions('\uFEFF' + block('00:12.500', '00:17.000',
        '**NEON** _Őrült ütem_\r\n\r\nÚj szakasz.', 'title').replace('\n', '\r\n'), 17000);
    assert.deepEqual(parsed, { ok: true, plan: [{ startMs: 12500, endMs: 17000, style: 'title', lines: [
        [{ text: 'NEON', emphasis: 'bold' }, { text: ' ', emphasis: 'none' }, { text: 'Őrült ütem', emphasis: 'italic' }],
        [], [{ text: 'Új szakasz.', emphasis: 'none' }],
    ] }] });
    assert.ok(Object.isFrozen(parsed.plan) && Object.isFrozen(parsed.plan[0]) && Object.isFrozen(parsed.plan[0].lines[0][0]));
    assert.throws(() => { parsed.plan[0].lines[0][0].text = 'edited'; }, TypeError);
});

test('half-open intervals preserve exact boundaries, gaps and backward seeks', () => {
    const parsed = parseTimedCaptions([
        block('00:03.000', '00:04.000', 'third'), block('00:01.000', '00:02.000', 'first'),
        block('00:02.000', '00:02.500', 'second', 'small'),
    ].join('\n\n'));
    assert.equal(parsed.ok, true);
    assert.deepEqual([999.99, 1000, 2000, 2500, 3000, 4000, 1999.99, NaN, -1].map(
        ms => captionAtTime(parsed.plan, ms)?.lines[0][0].text),
    [undefined, 'first', 'second', undefined, 'third', undefined, 'first', undefined, undefined]);
});

test('bad time, overlapping intervals and invalid track ranges publish no partial plan', () => {
    const parsed = parseTimedCaptions([
        'text before cues',
        block('00:00.000', '00:02.000', 'valid'),
        block('00:01.000', '00:01.200', 'overlap'),
        block('00:02.000', '00:01.500', 'reversed'),
        block('-00:01.000', '00:02.000', 'negative'),
        block('00:02.000', '00:04.001', 'past end'),
        block('00:02.000', '00:03.000', ''),
    ].join('\n'), 4000);
    assert.equal(parsed.ok, false);
    assert.equal('plan' in parsed, false);
    assert.deepEqual(parsed.diagnostics.map(d => [d.line, d.code]),
        [[1, 'outside-cue'], [6, 'interval'], [8, 'header'], [10, 'track-range'], [12, 'empty'], [4, 'overlap']]);
});

test('unsupported HTML, URLs and delimiters remain inert text', () => {
    const content = '<img src=x onerror=alert(1)> [x](javascript:alert(2)) foo_bar __not__ _yes_ ***literal***';
    const parsed = parseTimedCaptions(block('00:00.000', '00:01.000', content));
    assert.equal(parsed.ok, true);
    assert.deepEqual(parsed.plan[0].lines[0].map(run => run.emphasis), ['none', 'italic', 'none']);
    assert.equal(parsed.plan[0].lines[0].map(run => run.text).join(''), content.replace('_yes_', 'yes'));
});

test('rejects oversized source, long Unicode lines, too many lines and too many cues', () => {
    assert.equal(parseTimedCaptions('x'.repeat(captionLimits.sourceUnits + 1)).diagnostics[0].code, 'source-size');
    const line = '🎵'.repeat(captionLimits.codePointsPerLine);
    assert.equal(parseTimedCaptions(block('00:00.000', '00:01.000', line)).ok, true);
    assert.equal(parseTimedCaptions(block('00:00.000', '00:01.000', line + 'ő')).diagnostics[0].code, 'line-size');
    assert.equal(parseTimedCaptions(block('00:00.000', '00:01.000', 'a\n'.repeat(captionLimits.linesPerCue + 1))).diagnostics[0].code, 'line-count');
    const tiny = block('00:00.000', '00:00.001', 'a') + '\n';
    assert.equal(parseTimedCaptions(tiny.repeat(captionLimits.cues + 1)).diagnostics[0].code, 'cue-count');
    assert.deepEqual(parseTimedCaptions('\n'), { ok: true, plan: [] });
});

test('caption layout respects horizontal and vertical safe areas at all three output shapes', () => {
    const cue = parseTimedCaptions(block('00:00.000', '00:02.000', '**Árvíztűrő** tükörfúrógép')).plan[0];
    const places = [{x:0, y:0, width:.6, align:'left'}, {x:1, y:1, width:.6, align:'right'}];
    for (const aspect of ['16:9','9:16','1:1']) {
        const frame = captionFrameInViewport(1280,720,aspect);
        assert.ok(frame.width <= 1280 && frame.height <= 720);
        for (const place of places) {
            const { box, safe, lines, overflow } = layoutCaption(cue, place, frame.width, frame.height, aspect,
                (text, emphasis, size) => [...text].length * size * (emphasis === 'bold' ? .60 : .52));
            assert.equal(overflow, false);
            assert.ok(box.x >= safe.x && box.y >= safe.y);
            assert.ok(box.x + box.width <= safe.x + safe.width + 1e-9);
            assert.ok(box.y + box.height <= safe.y + safe.height + 1e-9);
            assert.equal(lines[0].segments[0].emphasis, 'bold');
        }
    }
});

test('wrapping preserves emphasized pieces of the same word and reports overflow without shrinking', () => {
    const cue = parseTimedCaptions(block('00:00.000', '00:02.000', 'a**bc**d fg ij\n\nlongwordwithoutbreak')).plan[0];
    const measure = (text, _face, size) => text.length * size;
    const placement = {x:.5,y:1,width:.35,align:'center'};
    const result = layoutCaption(cue, placement, 1280, 720, '16:9', measure);
    assert.equal(result.size, 34);
    assert.ok(result.overflow);
    assert.equal(result.lines[0].segments.slice(0,3).map(run => run.text).join(''), 'abcd');
    assert.ok(result.lines.some(row => row.segments.length === 0));
});

test('title fade derives opacity from song time across backward seeks, hard cuts and adjacency', () => {
    const plan = parseTimedCaptions([block('00:01.000','00:02.000','Ő','title'),block('00:02.000','00:03.000','Ű')].join('\n')).plan;
    const appearance = { font:'Inter', cues:{'1000-2000':{font:'Exo 2',fade:160},'2000-3000':{fade:200}} };
    assert.equal(resolveCaption(plan[0], appearance).font, 'Exo 2');
    assert.deepEqual([1000,1080,1160,1840,1920,2000,2999,3000,1080,999].map(
        time => captionFrameAtTime(plan, appearance, time)?.opacity), [0,.5,1,1,.5,1,1,undefined,.5,undefined]);
});

test('caption workspace persists by content hash and validates legacy or malformed values', () => {
    const cache = new Map();
    const storage = { getItem: key => cache.get(key) ?? null, setItem: (key,value) => { cache.set(key,value); } };
    const source = block('00:00.000','00:02.000','Őrült','title');
    const plan = parseTimedCaptions(source).plan;
    const key = captionKey(plan[0]);
    const style = { placement:{x:.1,y:.8,width:.7,align:'right'}, font:'IBM Plex Mono', fade:160 };
    const value = { source, plan, aspect:'9:16', appearance:{font:'Chakra Petch',cues:{[key]:style}} };
    writeCaptionTrack(storage, 'trackA', value);
    assert.deepEqual(readCaptionTrack(storage, 'trackA', 2000), value);
    assert.equal(readCaptionTrack(storage, 'trackB', 2000), emptyCaptionDocument);
    assert.throws(() => readCaptionTrack(storage, 'trackA', 1999), /timing/);
    cache.set('plexus.mvp.captions.v1.trackA', JSON.stringify({...value, aspect:'broken',
        appearance:{font:'script',cues:{[key]:{placement:{...style.placement,width:0},font:'invalid',fade:900}}} }));
    const recovered = readCaptionTrack(storage,'trackA',2000);
    assert.equal(recovered.aspect, '16:9');
    assert.equal(recovered.appearance.font, captionFonts[0]);
    assert.deepEqual(recovered.appearance.cues[key], { placement:undefined, font:undefined, fade:undefined });
    assert.ok(Object.isFrozen(recovered.appearance.cues[key]));
});

test('all shipped caption font faces and license notices match the pinned manifest', () => {
    const read = name => readFileSync(new URL('../public/fonts/captions/' + name, import.meta.url));
    const manifest = JSON.parse(read('manifest.json'));
    assert.match(manifest.googleFontsRevision, /^[0-9a-f]{40}$/);
    assert.equal(manifest.faces.length, captionFonts.length * 3);
    assert.equal(manifest.licenses.length, captionFonts.length);
    for (const entry of [...manifest.faces, ...manifest.licenses]) {
        const bytes = read(entry.file);
        const canonical = entry.file.endsWith('.txt') ? bytes.toString().replaceAll('\r\n', '\n') : bytes;
        assert.equal(createHash('sha256').update(canonical).digest('hex'), entry.sha256);
        if (entry.file.endsWith('.woff2')) assert.equal(bytes.toString('ascii', 0, 4), 'wOF2');
        else assert.match(bytes.toString(), /SIL OPEN FONT LICENSE/i);
    }
});
