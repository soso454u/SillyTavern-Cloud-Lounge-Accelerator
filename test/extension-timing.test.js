import test from 'node:test';
import assert from 'node:assert/strict';
import { StartupDiagnostics } from '../modules/startup-diagnostics.js';
import { extensionTiming } from '../modules/extension-timing.js';

test('join parallel styles and modules without charging the next interval to a hook or retaining local names', () => {
    const origin = 'https://fixture.test';
    const paths = ['/scripts/extensions/third-party/Private%20Name/index.js', '/scripts/extensions/third-party/Private%20Name/style.css',
        '/scripts/extensions/other/index.js', '/scripts/extensions/other/chunk.js'];
    const tags = [{ src: origin + paths[0] + '?secret', id: 'private-js' }, { href: origin + paths[1], id: 'private-css' },
        { src: origin + paths[2], id: 'other-js' }];
    const handlers = new Map();
    const documentRef = { querySelector: () => null, querySelectorAll: () => tags,
        addEventListener: (type, fn) => handlers.set(type, fn), removeEventListener: type => handlers.delete(type) };
    let now = 100;
    const diag = new StartupDiagnostics({ documentRef, performanceRef: { now: () => now }, locationRef: { origin }, storage: null });
    diag.start();
    diag.recordTransfers(paths.map((path, i) => ({ name: origin + path + '?secret', startTime: [110,111,220,245][i],
        responseEnd: [120,150,260,290][i], initiatorType: i === 1 ? 'link' : 'script' })));
    diag.report.transfers.extensionManifests = { endMs: 100 };
    for (const [i, target] of tags.entries()) {
        now = [160, 151, 300][i];
        handlers.get('load')({ target, type: 'load' });
    }
    now = 320;
    diag.mark('EXTENSION_SETTINGS_LOADED_DISPATCH_START');
    diag.finish();
    assert.equal(handlers.size, 0);
    const result = extensionTiming(diag, { documentRef, origin, local: true });
    assert.equal(result.rows[0].name, 'third-party/Private Name');
    assert.equal(result.rows[0].spanMs, 50);
    assert.equal(result.rows[0].entryTransferMs, 40);
    assert.equal(result.rows[0].gapAfterMs, 60);
    assert.equal(result.rows[1].spanMs, 80);
    assert.equal(result.uncoveredMs, 90);
    assert.doesNotMatch(JSON.stringify([diag.getReport(), extensionTiming(diag, { documentRef, origin })]), /private|secret|other|index\.js/i);
});

test('missing load events, old hosts, overlapping entries and absent resource timing', () => {
    const origin = 'https://fixture.test';
    const tags = ['a', 'b'].map(name => ({ src: '/scripts/extensions/' + name + '/entry.js' }));
    const doc = { querySelectorAll: () => tags };
    const diag = { report: { markers: { SETTINGS_LOADED: 100 }, transfers: { extensionManifests: { endMs: 10 } } },
        assets: new Map([[tags[0].src, [20, 80]], [tags[1].src, [40, 55]]]) };
    const result = extensionTiming(diag, { origin, documentRef: doc });
    assert.equal(result.coveredMs, 60);
    assert.equal(result.rows[0].loadObserved, false);
    assert.equal(result.beforeFirstMs, 10);
    assert.equal(result.rows[0].gapAfterMs, 20);
    assert.equal(result.rows[1].gapAfterMs, 0);
    assert.equal(extensionTiming({}), null);
});
