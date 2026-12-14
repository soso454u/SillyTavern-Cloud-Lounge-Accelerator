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

test('deferred ChatGuard uses the live global context API and observer wrapping stays single', async t => {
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
    assert.equal(guard.observer.start(globalThis.SillyTavern), true);
    guard.captureForSave = async () => null;
    const wrapped = guard.getContext();
    assert.notEqual(wrapped.saveChat, native.saveChat);
    assert.equal(await wrapped.saveChat(), 'native-result');
    assert.equal(saves, 1);
    guard.observer.stop();
    assert.equal(globalThis.SillyTavern.getContext, getContext);
    assert.equal(guard.getContext().saveChat, native.saveChat);
    guard.observer.start(globalThis.SillyTavern);
    await guard.getContext().saveChat();
    assert.equal(saves, 2, 'restarting does not duplicate the native save');
    guard.observer.stop();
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
