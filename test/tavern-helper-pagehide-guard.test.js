import test from 'node:test';
import assert from 'node:assert/strict';
import { TavernHelperPagehideGuard } from '../modules/tavern-helper-pagehide-guard.js';
import { DEFAULT_SETTINGS, normalizeSettings } from '../settings.js';

function fixture(version = '4.12.2') {
    let unloads = 0, otherCalls = 0;
    const $9 = { unmount() { unloads++; } };
    const original = ()=>{$9.unmount()};
    original.guid = 17;
    const entry = { origType: 'pagehide', namespace: '', guid: 17, handler: original };
    const other = { origType: 'pagehide', namespace: '', handler: () => { otherCalls++; } };
    const handlers = [other, entry];
    const w = {
        TavernHelper: { getTavernHelperVersion: () => version },
        document: { getElementById: () => ({ querySelector: () => ({}) }) },
        jQuery: { _data: () => ({ pagehide: handlers }) },
    };
    return { w, entry, other, handlers, original, counts: () => [unloads, otherCalls] };
}

test('only the verified callback skips cached pagehide, is idempotent and restores exactly', () => {
    const f = fixture();
    const guard = new TavernHelperPagehideGuard(f.w);
    const other = f.other.handler;
    assert.equal(guard.start(), 'active');
    const wrapper = f.entry.handler;
    assert.equal(guard.start(), 'active');
    assert.equal(f.entry.handler, wrapper);
    assert.equal(wrapper.guid, 17);
    assert.equal(f.handlers.length, 2);
    assert.equal(f.other.handler, other);

    for (const h of f.handlers) h.handler({ originalEvent: { persisted: true } });
    assert.deepEqual(f.counts(), [0, 1]);

    for (const h of f.handlers) h.handler({ originalEvent: { persisted: false } });
    assert.deepEqual(f.counts(), [1, 2]);

    guard.stop();
    guard.stop();
    assert.equal(f.entry.handler, f.original);
    assert.equal(f.other.handler, other);
});

test('unknown builds, duplicate signatures and later handler replacement are not modified', () => {
    const f = fixture('4.12.3');
    const guard = new TavernHelperPagehideGuard(f.w);
    assert.equal(guard.start(), 'unsupported');
    assert.equal(f.entry.handler, f.original);

    const g = fixture();
    const second = { ...g.entry };
    g.handlers.push(second);
    const guard2 = new TavernHelperPagehideGuard(g.w);
    assert.equal(guard2.start(), 'no-match');
    assert.equal(g.entry.handler, g.original);
    g.handlers.pop();
    assert.equal(guard2.start(), 'active');
    const newer = () => {};
    g.entry.handler = newer;
    guard2.stop();
    assert.equal(g.entry.handler, newer);
});

test('the guard defaults off and only an explicit boolean opts in', () => {
    assert.equal(DEFAULT_SETTINGS.tavernHelperPagehideGuard, false);
    for (const value of [undefined, null, {}, { enabled: true }, { tavernHelperPagehideGuard: 'true' }]) {
        assert.equal(normalizeSettings(value).tavernHelperPagehideGuard, false);
    }
    assert.equal(normalizeSettings({ tavernHelperPagehideGuard: true }).tavernHelperPagehideGuard, true);
});

test('native persisted events are skipped while ordinary and synthetic pagehide still unload', () => {
    const f = fixture();
    const guard = new TavernHelperPagehideGuard(f.w);
    assert.equal(guard.start(), 'active');
    f.entry.handler({ persisted: true });
    assert.deepEqual(f.counts(), [0, 0]);
    f.entry.handler({ persisted: false });
    f.entry.handler({});
    assert.deepEqual(f.counts(), [2, 0]);
    guard.stop();
});

test('missing prerequisites, unsafe registrations and altered signatures fail closed', () => {
    const changes = [
        f => { delete f.w.TavernHelper; },
        f => { f.w.document.getElementById = () => null; },
        f => { delete f.w.jQuery._data; },
        f => { f.entry.namespace = 'other'; },
        f => { f.entry.selector = '.other'; },
        f => { f.entry.guid = 99; },
        f => { Object.freeze(f.entry); },
        f => { f.entry.handler = () => {}; },
    ];
    for (const change of changes) {
        const f = fixture();
        change(f);
        const before = f.entry.handler;
        const guard = new TavernHelperPagehideGuard(f.w);
        assert.notEqual(guard.start(), 'active');
        assert.equal(f.entry.handler, before);
        guard.stop();
        assert.equal(f.entry.handler, before);
    }
});
