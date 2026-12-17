import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { chromium, webkit } from 'playwright';

const root = fileURLToPath(new URL('../', import.meta.url));
const server = createServer(async (request, response) => {
    try {
        const pathname = new URL(request.url, 'http://localhost').pathname;
        if (pathname === '/') { response.setHeader('Content-Type', 'text/html'); response.end('<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><body></body>'); return; }
        const file = path.resolve(root, '.' + pathname);
        if (!file.startsWith(path.resolve(root) + path.sep)) { response.writeHead(403).end(); return; }
        response.setHeader('Content-Type', 'application/javascript'); response.end(await readFile(file));
    } catch (error) { response.writeHead(404).end(error.message); }
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const origin = `http://127.0.0.1:${server.address().port}`;
const systemChrome = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
for (const [name, engine] of [['chromium', chromium], ['webkit', webkit]]) {
    const browser = await engine.launch({ headless: true, ...(name === 'chromium' && existsSync(systemChrome) ? { executablePath: systemChrome } : {}) });
    try {
        const page = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true,
            userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Version/18.0 Mobile/15E148 Safari/604.1' });
        const errors = []; page.on('pageerror', error => errors.push(error.message));
        await page.goto(origin);
        const result = await page.evaluate(async () => {
            const { ChatScrollActivity } = await import('/modules/chat-scroll-activity.js');
            const { ChatOptimizer } = await import('/modules/chat-optimizer.js');
            const { InputRevealGuard } = await import('/modules/interaction-diagnostics.js');
            const { preservePresetAnchor } = await import('/modules/preset-scroll-anchor.js');
            const { StreamingRenderOptimizer } = await import('/modules/streaming-render-optimizer.js');
            const chat = document.createElement('div'); chat.id = 'chat';
            Object.assign(chat.style, { height: '300px', overflowY: 'auto' });
            const anchor = document.createElement('div'); anchor.className = 'mes'; anchor.setAttribute('mesid', '0');
            anchor.textContent = 'anchor'; anchor.style.height = '40px'; chat.append(anchor); document.body.append(chat);
            let cancellations = 0, idles = 0;
            const activity = new ChatScrollActivity({ onUserScroll: () => cancellations++, onIdle: () => idles++ });
            activity.start(chat);
            const touchEvent = (type, touches) => {
                const event = new Event(type, { bubbles: true });
                Object.defineProperty(event, 'touches', { value: touches });
                return event;
            };
            chat.dispatchEvent(new Event('scroll'));
            const programmaticCancellations = cancellations;
            chat.dispatchEvent(touchEvent('touchstart', [{ identifier: 0, clientX: 20, clientY: 200 }]));
            chat.dispatchEvent(touchEvent('touchend', []));
            const plainTouchCancellations = cancellations;
            chat.dispatchEvent(touchEvent('touchstart', [{ identifier: 1, clientX: 20, clientY: 200 }]));
            chat.dispatchEvent(touchEvent('touchmove', [{ identifier: 1, clientX: 20, clientY: 150 }]));
            chat.dispatchEvent(touchEvent('touchend', []));
            const activeAfterLift = activity.userActive;
            chat.dispatchEvent(new Event('scrollend'));
            await new Promise(resolve => setTimeout(resolve, 20));
            const scrollEndIdle = !activity.userActive;
            await new Promise(resolve => setTimeout(resolve, 260));

            const optimizer = new ChatOptimizer({ getCurrentChatId: () => 'chat' });
            optimizer.started = true; optimizer.chatElement = chat; optimizer.scrollActivity = activity;
            optimizer.position.captureHistoryAnchor(); optimizer.position.settleHistoryAnchor(); optimizer.position.cancelInitialBottom(); optimizer.position.cancelHistoryAnchor();
            const topAfterCancel = chat.scrollTop;
            await new Promise(resolve => setTimeout(resolve, 1450));
            const anchorCancelled = optimizer.position.historyAnchor === null && chat.scrollTop === topAfterCancel;

            document.body.setAttribute('data-fq-scroll-owner', 'reader');
            await new Promise(resolve => setTimeout(resolve, 0));
            const reader = activity.reader;
            optimizer.position.settleInitialBottom();
            const readerTimers = optimizer.position.bottomSettleTimers.size;
            document.body.removeAttribute('data-fq-scroll-owner');
            await new Promise(resolve => setTimeout(resolve, 0));
            const readerReleased = !activity.reader;

            const follow = new StreamingRenderOptimizer({ documentRef: document,
                getScrollSettings: () => ({ auto_scroll_chat_to_bottom: false, waifuMode: false }),
                getFollow: () => true, scrollActivity: activity,
                scrollToBottom: () => {}, requestFrame: callback => requestAnimationFrame(callback) });
            follow.started = true; follow.current = {};
            const independentCapture = follow.captureFollow(follow.current) !== null;
            follow.getScrollSettings = () => ({ auto_scroll_chat_to_bottom: true, waifuMode: false });
            const nativeCapture = follow.captureFollow(follow.current);
            follow.getScrollSettings = () => ({ auto_scroll_chat_to_bottom: false, waifuMode: false });
            document.body.setAttribute('data-fq-scroll-owner', 'reader');
            await new Promise(resolve => setTimeout(resolve, 0));
            const readerCapture = follow.captureFollow(follow.current);
            follow.current = null; follow.started = false;

            const viewportListeners = new Map();
            const viewport = { height: 500, offsetTop: 0,
                addEventListener: (type, callback) => viewportListeners.set(type, callback),
                removeEventListener: type => viewportListeners.delete(type) };
            const textarea = document.createElement('textarea'); textarea.id = 'send_textarea'; document.body.append(textarea); textarea.focus();
            let bottom = 760, reveals = 0;
            textarea.getBoundingClientRect = () => ({ bottom });
            textarea.scrollIntoView = () => { reveals++; };
            const guard = new InputRevealGuard({ documentRef: document,
                windowRef: { visualViewport: viewport }, navigatorRef: { userAgent: 'iPhone', maxTouchPoints: 5 } });
            guard.start(); guard.onFocusIn({ target: textarea });
            viewport.height = 450; viewportListeners.get('resize')();
            const addressBarReveals = reveals;
            viewport.height = 400; viewportListeners.get('resize')();
            const keyboardReveals = reveals;
            bottom = 300; guard.onViewportChange();
            const visibleReveals = reveals;
            guard.stop(); activity.stop();

            const preset = document.createElement('div');
            Object.assign(preset.style, { height: '200px', overflowY: 'auto' });
            const presetAnchor = document.createElement('div'); presetAnchor.style.height = '30px'; preset.append(presetAnchor);
            const presetTail = document.createElement('div'); presetTail.style.height = '500px'; preset.append(presetTail); document.body.append(preset);
            preservePresetAnchor(presetAnchor, () => { presetAnchor.style.height = '20px'; });
            preset.scrollTop = 123;
            await new Promise(requestAnimationFrame); await new Promise(requestAnimationFrame);
            const presetStable = preset.scrollTop === 123;
            return { programmaticCancellations, plainTouchCancellations, cancellations, activeAfterLift, scrollEndIdle, idles, anchorCancelled,
                reader, readerTimers, readerReleased, independentCapture, readerCapture, nativeCapture,
                addressBarReveals, keyboardReveals, visibleReveals, viewportListeners: viewportListeners.size, presetStable };
        });
        assert.equal(result.programmaticCancellations, 0);
        assert.equal(result.plainTouchCancellations, 0);
        assert.equal(result.cancellations, 1); assert.equal(result.activeAfterLift, true); assert.ok(result.idles >= 1);
        assert.equal(result.scrollEndIdle, true);
        assert.equal(result.anchorCancelled, true);
        assert.equal(result.reader, true); assert.equal(result.readerTimers, 0); assert.equal(result.readerReleased, true);
        assert.equal(result.independentCapture, true); assert.equal(result.readerCapture, null);
        assert.equal(result.nativeCapture, null);
        assert.equal(result.addressBarReveals, 0); assert.equal(result.keyboardReveals, 1); assert.equal(result.visibleReveals, 1);
        assert.equal(result.viewportListeners, 0); assert.equal(result.presetStable, true);
        assert.deepEqual(errors, []);
        console.log(`${name}: touch/momentum cancellation, delayed media anchor, keyboard/address-bar, preset anchor passed`);
    } finally { await browser.close(); }
}
await new Promise(resolve => server.close(resolve));
