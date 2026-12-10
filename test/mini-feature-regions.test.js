import test from 'node:test';
import assert from 'node:assert/strict';
import { MiniFeatureRegions } from '../modules/mini-feature-regions.js';

function fixture() {
    let scans = 0, observes = 0, disconnects = 0, callback;
    const listeners = new Map(), targets = new Map();
    const body = {}, html = {}, popup = { parentElement: body, isConnected: true, style: {} };
    const secret = { parentElement: popup, isConnected: true, style: {} };
    const documentRef = { body, documentElement: html, hidden: false,
        getElementById() { scans++; return null; }, querySelector() { scans++; return secret; },
        addEventListener(type, fn) { assert.equal(listeners.has(type), false); listeners.set(type, fn); },
        removeEventListener(type) { listeners.delete(type); },
        defaultView: { getComputedStyle: node => ({ display: node.style?.display || 'block', visibility: 'visible' }),
            MutationObserver: class { constructor(fn) { callback = fn; } observe(node, options) { observes++; targets.set(node, options); } disconnect() { disconnects++; targets.clear(); } },
        },
    };
    body.parentElement = html;
    const regions = new MiniFeatureRegions({ documentRef });
    return { regions, documentRef, targets, secret, popup, listeners, get scans() { return scans; }, get observes() { return observes; }, get disconnects() { return disconnects; }, mutate: records => callback(records) };
}

test('unchanged settings and popup style changes reuse roots and observer targets; no popup content observation', () => {
    const f = fixture(), settings = { chatHistoryBatch: true, secretKeyBatch: true };
    f.regions.configure(settings);
    assert.equal(f.regions.allows('secretKeyBatch'), true);
    const before = { scans: f.scans, observes: f.observes, disconnects: f.disconnects };
    for (let i = 0; i < 20; i++) {
        f.regions.configure({ ...settings, generationSoundVolume: i });
        f.mutate([{ type: 'attributes', target: f.popup }]);
    }
    assert.deepEqual({ scans: f.scans, observes: f.observes, disconnects: f.disconnects }, before);
    assert.equal(f.targets.get(f.documentRef.body).subtree, undefined);
    assert.equal(f.targets.get(f.secret).childList, false);
    assert.equal(f.targets.get(f.popup).childList, true);
    f.regions.stop(); assert.equal(f.targets.size, 0); assert.equal(f.listeners.size, 0);
});

test('hidden pages release popup roots; returning and closing re-evaluate only the corresponding region', () => {
    const f = fixture(); let changes = 0;
    f.regions.onChange = () => changes++;
    f.regions.configure({ chatHistoryBatch: true, secretKeyBatch: true });
    f.documentRef.hidden = true; f.listeners.get('visibilitychange')();
    assert.equal(f.targets.size, 0); assert.equal(f.regions.secret, null); assert.equal(f.regions.allows('secretKeyBatch'), false);
    f.documentRef.hidden = false; f.listeners.get('visibilitychange')();
    assert.equal(f.regions.secret, f.secret); assert.equal(f.regions.allows('secretKeyBatch'), true);
    f.popup.style.display = 'none'; f.mutate([{ type: 'attributes', target: f.popup }]);
    assert.equal(f.regions.allows('secretKeyBatch'), false); assert.equal(changes, 3);
    f.regions.configure({ chatHistoryBatch: false, secretKeyBatch: false, regexCollections: false });
    assert.equal(f.regions.secret, null); assert.equal(f.targets.size, 0); assert.equal(f.listeners.size, 0);
});

test('the first visible regex drawer unlocks the adapter for native editor saves after closing', () => {
    const f = fixture();
    const drawer = { isConnected: true, parentElement: f.documentRef.body, style: { display: 'none' } };
    f.documentRef.getElementById = id => id === 'regex_container' ? { querySelector: () => drawer } : null;
    f.regions.configure({ chatHistoryBatch: false, secretKeyBatch: false, regexCollections: true });
    assert.equal(f.regions.allows('regexUiAdapter'), false);
    assert.equal(f.targets.has(drawer), true);
    drawer.style.display = 'block';
    f.mutate([{ type: 'attributes', target: drawer }]);
    assert.equal(f.regions.allows('regexUiAdapter'), true);
    assert.equal(f.targets.has(drawer), false);
    drawer.style.display = 'none';
    f.regions.configure({ chatHistoryBatch: false, secretKeyBatch: false, regexCollections: true });
    assert.equal(f.regions.allows('regexUiAdapter'), true);
    f.regions.stop();
    assert.equal(f.regions.allows('regexUiAdapter'), false);
});
