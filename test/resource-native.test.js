import test from 'node:test';
import assert from 'node:assert/strict';
import { prepareNativeEdit } from '../modules/resource-native.js';

function fixture(t) {
    const previous = globalThis.document;
    globalThis.document = { getElementById: () => null };
    t.after(() => { globalThis.document = previous; });
    const handlers = new Set();
    const calls = [];
    const scriptApi = {
        characters: [{ avatar: 'private.png' }], this_chid: 0,
        event_types: { CHARACTER_EDITOR_OPENED: 'editor' },
        eventSource: {
            on(_name, callback) { handlers.add(callback); },
            removeListener(_name, callback) { handlers.delete(callback); },
        },
        async selectCharacterById(index) { for (const handler of handlers) handler(index); },
        select_selected_character(index) { calls.push(index); },
    };
    const prepare = (action = { kind: 'character', name: 'private.png' }) => prepareNativeEdit(action, { scriptApi, checkIdle() {} });
    return { scriptApi, handlers, calls, prepare };
}

test('native editor notification prevents a second editor build and preserves other listeners', async t => {
    const f = fixture(t);
    let nativeEvents = 0;
    const otherExtension = () => nativeEvents++;
    f.handlers.add(otherExtension);
    await (await f.prepare())();
    assert.deepEqual(f.calls, []);
    assert.equal(nativeEvents, 1);
    assert.deepEqual([...f.handlers], [otherExtension]);
});

test('unknown selection paths and unrelated editor events retain the fallback', async t => {
    const f = fixture(t);
    f.scriptApi.selectCharacterById = async () => { for (const callback of f.handlers) callback(5); };
    await (await f.prepare())();
    assert.deepEqual(f.calls, [0]);
    assert.equal(f.handlers.size, 0);
    delete f.scriptApi.event_types.CHARACTER_EDITOR_OPENED;
    await (await f.prepare())();
    assert.deepEqual(f.calls, [0, 0]);
});

test('selection failures release the temporary listener without running the fallback', async t => {
    const f = fixture(t);
    const failure = new Error('selection failed');
    f.scriptApi.selectCharacterById = async () => { throw failure; };
    await assert.rejects((await f.prepare())(), error => error === failure);
    assert.equal(f.handlers.size, 0);
    assert.deepEqual(f.calls, []);
});

test('native makeFirst observes the boundary before an asynchronous extension listener yields', async t => {
    const f = fixture(t);
    let finishExtension;
    f.handlers.add(() => new Promise(resolve => { finishExtension = resolve; }));
    f.scriptApi.eventSource.makeFirst = (_event, callback) => {
        const existing = [...f.handlers]; f.handlers.clear(); f.handlers.add(callback);
        for (const handler of existing) f.handlers.add(handler);
    };
    let emission;
    f.scriptApi.selectCharacterById = async index => {
        emission = (async () => { for (const callback of [...f.handlers]) await callback(String(index)); })();
    };
    await (await f.prepare())();
    assert.deepEqual(f.calls, []);
    assert.equal(f.handlers.size, 1);
    finishExtension();
    await emission;
});

test('a refused character switch cannot populate an unrelated editor', async t => {
    const f = fixture(t);
    f.scriptApi.this_chid = undefined;
    f.scriptApi.selectCharacterById = async () => {};
    await assert.rejects((await f.prepare())(), /未确认切换/);
    assert.equal(f.handlers.size, 0);
    assert.deepEqual(f.calls, []);
});

test('opening a chat retains native chat selection without adding an editor listener', async t => {
    const f = fixture(t);
    f.scriptApi.getCurrentChatId = () => 'old';
    f.scriptApi.openCharacterChat = async name => f.calls.push(name);
    f.scriptApi.selectCharacterById = async () => assert.equal(f.handlers.size, 0);
    await (await f.prepare({ kind: 'chat', name: 'target', avatar: 'private.png' }))();
    assert.deepEqual(f.calls, ['target']);
});
