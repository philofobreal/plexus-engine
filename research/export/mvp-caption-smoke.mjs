// Exercises the real MVP with a supplied local audio file, on loopback or Pages.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

const [file, directory, release] = process.argv.slice(2);
const out = path.resolve(directory ?? '');
assert.ok(file && path.relative(path.resolve('logs/t21b'), out).split(path.sep)[0] !== '..' && path.relative(path.resolve('logs/t21b'), out));
assert.ok(!release || /^t21b-[a-zA-Z0-9]+$/.test(release));
await mkdir(out);
const base = '/plexus-engine/';
const root = path.resolve('dist');
const mime = { '.html':'text/html', '.js':'text/javascript', '.css':'text/css', '.json':'application/json',
    '.woff2':'font/woff2', '.wasm':'application/wasm', '.svg':'image/svg+xml' };
const server = createServer(async (req, res) => {
    try {
        const url = new URL(req.url, 'http://127.0.0.1');
        if (req.method !== 'GET' || !url.pathname.startsWith(base)) return res.writeHead(404).end();
        const relative = decodeURIComponent(url.pathname.slice(base.length));
        const target = path.resolve(root, relative.endsWith('/') ? relative + 'index.html' : relative);
        if (!target.startsWith(root + path.sep)) return res.writeHead(404).end();
        const contents = await readFile(target);
        res.writeHead(200, { 'Content-Type':mime[path.extname(target)] ?? 'application/octet-stream' }).end(contents);
    } catch { res.writeHead(404).end(); }
});
await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
const origin = release ? 'https://philofobreal.github.io' : 'http://127.0.0.1:' + server.address().port;
const chrome = process.env.PLEXUS_CHROME ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const profile = path.join(out, 'chrome');
const child = spawn(chrome, ['--headless', '--window-size=1440,1000', '--remote-debugging-port=0',
    '--user-data-dir=' + profile, '--no-first-run', '--autoplay-policy=no-user-gesture-required', 'about:blank'],
{ windowsHide:true, stdio:'ignore' });
let socket, sequence = 0;
const wait = async (description, check, count = 150) => {
    for (let i = 0; i < count; i++) {
        const value = await check();
        if (value) return value;
        await sleep(100);
    }
    throw Error('Timed out: ' + description);
};
function send(method, params = {}) {
    return new Promise((resolve, reject) => {
        const id = ++sequence;
        const timer = setTimeout(() => finish(Error('CDP timed out: ' + method)), 30000);
        function finish(error, result) {
            clearTimeout(timer);
            socket.removeEventListener('message', listener);
            if (error) reject(error); else resolve(result);
        }
        function listener(event) {
            const reply = JSON.parse(event.data);
            if (reply.id === id) finish(reply.error && Error(JSON.stringify(reply.error)), reply.result);
        }
        socket.addEventListener('message', listener);
        socket.send(JSON.stringify({ id, method, params }));
    });
}
async function evaluate(expression) {
    const result = await send('Runtime.evaluate', { expression, returnByValue:true, awaitPromise:true, userGesture:true });
    if (result.exceptionDetails) throw Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text);
    return result.result.value;
}
const click = selector => evaluate(`document.querySelector(${JSON.stringify(selector)}).click()`);
const change = (selector, value) => evaluate(`(() => {
    const target = document.querySelector(${JSON.stringify(selector)});
    target.value = ${JSON.stringify(value)};
    target.dispatchEvent(new Event('change', { bubbles:true }));
})()`);
const read = selector => evaluate(`document.querySelector(${JSON.stringify(selector)}).textContent`);
const source = '## 00:00.000 --> 00:02.000 [title]\n**Árvíztűrő** _tükörfúrógép_\n\n## 00:03.000 --> 00:05.000\nMásodik cue';
const storage = () => evaluate(`(() => {
    const key = Object.keys(localStorage).find(key => key.startsWith('plexus.mvp.captions.v1.'));
    return key ? JSON.parse(localStorage.getItem(key)) : null;
})()`);
const pixels = (outsideFrame = false) => evaluate(`(() => {
    const canvas = document.querySelector('.mvp-caption-overlay');
    const d = canvas.getContext('2d').getImageData(0,0,canvas.width,canvas.height).data;
    let white = 0, visible = 0;
    for (let i = 0; i < d.length; i += 4) {
        if (d[i+3] && d[i]>220 && d[i+1]>220 && d[i+2]>220) white++;
        if (d[i+3]) visible++;
    }
    return ${outsideFrame} ? visible : white;
})()`);
async function loadTrack() {
    await wait('audio input', () => evaluate('Boolean(document.querySelector(".mvp-centered-screen .mvp-file-input"))'));
    const { result } = await send('Runtime.evaluate', { expression:'document.querySelector(".mvp-centered-screen .mvp-file-input")' });
    await send('DOM.setFileInputFiles', { objectId:result.objectId, files:[path.resolve(file)] });
    await wait('analysis and captions button', () => evaluate('document.querySelector(".mvp-caption-editor [data-open]")?.disabled === false'), 600);
}
const screenshot = async name => {
    const data = await send('Page.captureScreenshot', { format:'png' });
    await writeFile(path.join(out, name + '.png'), Buffer.from(data.data, 'base64'));
};
try {
    const port = await wait('Chrome debug port', async () => {
        try { return Number((await readFile(path.join(profile, 'DevToolsActivePort'), 'utf8')).split('\n')[0]); }
        catch (error) { if (error.code !== 'ENOENT') throw error; }
    });
    const tabs = await (await fetch('http://127.0.0.1:' + port + '/json/list')).json();
    socket = new WebSocket(tabs.find(tab => tab.type === 'page').webSocketDebuggerUrl);
    await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = reject; });
    await send('Page.enable');
    const url = origin + base + 'mvp/' + (release ? '?release=' + release : '');
    await send('Page.navigate', { url });
    await loadTrack();
    await click('.mvp-caption-editor [data-open]');
    const cap = '.mvp-caption-panel ';
    const imported = path.join(out, 'captions.md');
    await writeFile(imported, source);
    const { result } = await send('Runtime.evaluate', { expression:`document.querySelector('${cap}[data-file]')` });
    await send('DOM.setFileInputFiles', { objectId:result.objectId, files:[imported] });
    await wait('Markdown saved', async () => (await storage())?.source === source);
    await wait('title pixels', () => pixels());
    const original = await pixels();
    const stage = await evaluate(`(() => {
        const box = document.querySelector('.mvp-caption-overlay').getBoundingClientRect();
        return { x: box.left + box.width * .70, y: box.top + box.height * .88, delta: box.height * .20 };
    })()`);
    await send('Input.dispatchMouseEvent', { type:'mousePressed', x:stage.x, y:stage.y, button:'left', buttons:1, clickCount:1 });
    await send('Input.dispatchMouseEvent', { type:'mouseMoved', x:stage.x, y:stage.y-stage.delta, button:'left', buttons:1 });
    await send('Input.dispatchMouseEvent', { type:'mouseReleased', x:stage.x, y:stage.y-stage.delta, button:'left', clickCount:1 });
    assert.ok((await storage()).appearance.cues['0-2000'].placement.y < .95);
    await click(cap + '[data-undo]');
    assert.equal((await storage()).appearance.cues['0-2000'], undefined);
    await change(cap + '[data-y]', '8');
    assert.equal((await storage()).appearance.cues['0-2000'].placement.y, .08);
    await click(cap + '[data-undo]');
    assert.equal((await storage()).appearance.cues['0-2000'], undefined);
    await click(cap + '[data-redo]');
    assert.equal((await storage()).appearance.cues['0-2000'].placement.y, .08);
    for (const family of ['Inter', 'Barlow Semi Condensed', 'Exo 2', 'Chakra Petch', 'IBM Plex Mono']) {
        await change(cap + '[data-font]', family);
        await wait(family, async () => (await read(cap + '[data-sample]')).includes('Árvíztűrő') && await pixels());
    }
    await change(cap + '[data-cue-font]', 'Exo 2');
    await change(cap + '[data-fade]', '160');
    await click(cap + '[data-jump]');
    await wait('title preview after seeking to end of fade-in', () => pixels());
    await change(cap + '[data-aspect]', '9:16');
    await wait('portrait preview', () => pixels());
    await screenshot('desktop');
    await evaluate(`document.querySelector('${cap}textarea').value='invalid';`);
    await click(cap + '[type=submit]');
    assert.match(await read(cap + '[data-status]'), /Line 1/);
    assert.equal((await storage()).source, source);
    await change(cap + 'textarea', source.replace('Második cue', 'Második **cue**'));
    await click(cap + '[type=submit]');
    assert.match((await storage()).source, /Második \*\*cue\*\*/);
    await change(cap + '[data-cue]', '3000-5000');
    await wait('second cue', () => pixels());
    await click('.mvp-transport-play');
    await sleep(2600);
    await click('.mvp-transport-play');
    await click('.mvp-caption-editor [data-open]');
    assert.equal(await pixels(), 0, 'The cue must end during playback');
    // A normal hard refresh goes through the host's beforeunload guard.
    socket.addEventListener('message', event => {
        const message = JSON.parse(event.data);
        if (message.method === 'Page.javascriptDialogOpening' && message.params.type === 'beforeunload') {
            void send('Page.handleJavaScriptDialog', { accept:true });
        }
    });
    await send('Page.navigate', { url });
    await loadTrack();
    await click('.mvp-caption-editor [data-open]');
    await click(cap + '[data-jump]');
    await wait('reloaded captions', () => pixels());
    const saved = await storage();
    assert.equal(saved.aspect, '9:16');
    assert.equal(saved.appearance.font, 'IBM Plex Mono');
    assert.equal(saved.appearance.cues['0-2000'].font, 'Exo 2');
    assert.equal(saved.appearance.cues['0-2000'].fade, 160);
    await send('Emulation.setDeviceMetricsOverride', { width:390, height:844, deviceScaleFactor:1, mobile:false });
    await evaluate(`document.querySelector('${cap}textarea').scrollIntoView({block:'center'})`);
    await wait('responsive canvas has visible caption', () => pixels());
    assert.equal(await evaluate('document.documentElement.scrollWidth <= innerWidth'), true);
    await screenshot('mobile-layout');
    await writeFile(path.join(out, 'result.json'), JSON.stringify({ pass:true, release, checks:
        ['import', 'accented canvas text', 'all five font samples', 'pointer drag and slider placement', 'undo and redo', 'portrait', 'title fade',
            'invalid apply keeps plan', 'cue seek', 'playback cue exit', 'reload by track hash', 'responsive width'], original, saved }, null, 2) + '\n');
    console.log('MVP captions passed', out);
} finally {
    socket?.close();
    child.kill();
    server.close();
}
