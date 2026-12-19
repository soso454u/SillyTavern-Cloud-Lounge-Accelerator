import test from 'node:test';
import assert from 'node:assert/strict';
import { createDeferredRuntime } from '../modules/deferred-runtime.js';

function runtime(scriptApi = {}) {
    return createDeferredRuntime({
        chat: [], chatOptimizer: null,
        eventSource: { on() {}, removeListener() {} }, eventTypes: {},
        getCurrentChatId: () => null, getRequestHeaders: () => ({}), isGenerating: () => false,
        scheduler: { schedule: callback => callback() }, onStatus() {},
        getStreamingProcessor: () => null, extensionSettings: {}, scriptApi,
    });
}

test('deferred ChatGuard uses the live global context API without wrapping native saves', async t => {
    const previous = globalThis.SillyTavern;
    t.after(() => { if (previous === undefined) delete globalThis.SillyTavern; else globalThis.SillyTavern = previous; });
    let saves = 0;
    const native = {
        chat: [], characters: [], groups: [], characterId: null, groupId: null, chatId: null, chatMetadata: {},
        async saveChat() { saves++; return 'native-result'; },
    };
    const getContext = () => ({ ...native });
    globalThis.SillyTavern = { getContext };
    const guard = await runtime().miniFeatures.factories.chatGuard();
    assert.equal(guard.getContext().chat, native.chat);
    assert.equal(guard.getContext().saveChat, native.saveChat);
    assert.equal(await guard.getContext().saveChat(), 'native-result');
    assert.equal(saves, 1);
    assert.equal(globalThis.SillyTavern.getContext, getContext);
});

test('missing global context API fails with an explicit compatibility error', async t => {
    const previous = globalThis.SillyTavern;
    t.after(() => { if (previous === undefined) delete globalThis.SillyTavern; else globalThis.SillyTavern = previous; });
    globalThis.SillyTavern = {};
    const guard = await runtime({ getContext: undefined }).miniFeatures.factories.chatGuard();
    assert.throws(() => guard.getContext(), /globalThis\.SillyTavern\.getContext\(\) 不可用/);
    assert.equal(await guard.start(), false);
    assert.match(guard.getStatus().storageError, /兼容性错误/);
});
