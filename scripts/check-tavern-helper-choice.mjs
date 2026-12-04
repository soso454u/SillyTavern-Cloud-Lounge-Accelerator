// Isolated browser check. CLOUDMOON_PLAYWRIGHT can point to playwright-core.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.CLOUDMOON_PLAYWRIGHT || 'playwright');
const source = await readFile(new URL('../modules/tavern-helper-choice-guard.js', import.meta.url));
const server = createServer((request, response) => {
    if (request.url === '/guard.js') {
        response.setHeader('Content-Type', 'text/javascript');
        response.end(source);
        return;
    }
    response.setHeader('Content-Type', 'text/html');
    response.end(`<!doctype html><button id="outside">Outside</button>
        <style>.TH-popup {position:fixed;inset:0;z-index:10000}.TH-popup [role=dialog] {pointer-events:auto}</style>
        <script type="module">
        import {TavernHelperChoiceGuard} from '/guard.js';
        window.guard = new TavernHelperChoiceGuard();
        window.ready = true;
        </script>`);
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
let browser;
try {
    browser = await chromium.launch({ headless: true,
        ...(process.env.CLOUDMOON_CHROME ? { executablePath: process.env.CLOUDMOON_CHROME } : {}) });
    const page = await browser.newPage();
    await page.goto(`http://127.0.0.1:${server.address().port}`);
    await page.waitForFunction(() => window.ready);
    const marker = '[data-cloudmoon-choice-hidden="true"]';
    await page.evaluate(() => {
        guard.start(); guard.start();
        const popup = document.createElement('div');
        popup.className = 'TH-popup';
        popup.innerHTML = '<div role="dialog" aria-modal="true">Normal popup</div>';
        document.body.append(popup);
    });
    assert.equal(await page.locator(marker).count(), 0);
    assert.equal(await page.evaluate(() => guard.records.size), 1);
    await page.locator('.TH-popup').evaluate(popup => { popup.style.opacity = '0'; });
    await page.locator(marker).waitFor({ state: 'attached' });
    await page.locator('#outside').click({ timeout: 2000 });
    assert.equal(await page.locator('.TH-popup [role=dialog]').evaluate(node => getComputedStyle(node).pointerEvents), 'none');
    await page.locator('.TH-popup').evaluate(popup => { popup.style.opacity = '1'; });
    await page.locator(marker).waitFor({ state: 'detached' });
    assert.equal(await page.locator('.TH-popup [role=dialog]').evaluate(node => getComputedStyle(node).pointerEvents), 'auto');
    // A delayed opening animation is still owned by the modal.
    await page.locator('.TH-popup').evaluate(popup => {
        popup.style.opacity = '0';
        window.opening = popup.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 50, delay: 1500 });
    });
    await page.waitForTimeout(1000);
    assert.equal(await page.locator(marker).count(), 0);
    await page.evaluate(() => opening.cancel());
    await page.locator('.TH-popup').evaluate(popup => {
        popup.style.opacity = '1'; popup.style.opacity = '0';
    });
    await page.locator(marker).waitFor({ state: 'attached' });
    await page.evaluate(() => { guard.stop(); guard.stop(); });
    assert.equal(await page.locator(marker).count(), 0);
    assert.equal(await page.locator('.TH-popup [role=dialog]').evaluate(node => getComputedStyle(node).pointerEvents), 'auto');
    assert.deepEqual(await page.evaluate(() => ({ records: guard.records.size, observer: guard.bodyObserver, style: guard.style })),
        { records: 0, observer: null, style: null });
    await page.evaluate(() => { guard.start(); document.querySelector('.TH-popup').remove(); });
    await page.waitForFunction(() => guard.records.size === 0);
    await page.evaluate(() => { guard.destroy(); guard.destroy(); });
    console.log('PASS helper transparent layer, visible modal, delayed opening, stop/restart/destroy and detached root cleanup');
} finally {
    await browser?.close();
    await new Promise(resolve => server.close(resolve));
}
