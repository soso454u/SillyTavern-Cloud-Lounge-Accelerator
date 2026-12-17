import test from 'node:test';
import assert from 'node:assert/strict';
import { InteractionOptimizer } from '../modules/interaction-optimizer.js';

test('a failed gesture adapter never prevents unrelated startup or teardown', async t => {
    const warnings = [];
    t.mock.method(console, 'warn', (...args) => warnings.push(args[1]));
    const optimizer = new InteractionOptimizer();
    const stopped = [];
    for (const key of ['presetDragGuard', 'topDrawers', 'promptToggle', 'recoveryGuard', 'mobileGuard', 'diagnostics']) {
        optimizer[key] = {
            start() { if (key === 'topDrawers') throw new Error('fixture'); return true; },
            async stop() { if (key === 'promptToggle') throw new Error('fixture'); stopped.push(key); },
        };
    }
    await optimizer.start();
    assert.equal(optimizer.features.topDrawersActive, false);
    assert.equal(optimizer.features.mobileGuardActive, true);
    await optimizer.stop();
    assert.ok(stopped.includes('mobileGuard'));
    assert.deepEqual(warnings, ['topDrawers', 'promptToggle']);
});
