import test from 'node:test';
import assert from 'node:assert/strict';
import { RegexRefreshController } from '../modules/regex-refresh.js';
import { createRegexSnapshot } from '../modules/regex-impact.js';

test('missing rendering API preserves the entire chat without a network reload', async () => {
    const chat = Object.freeze(Array.from({ length: 1000 }, (_, id) => Object.freeze({ mes: `message-${id}` })));
    let reloads = 0;
    const controller = new RegexRefreshController({
        chat,
        reloadCurrentChat: () => { reloads += 1; },
        importChatApi: async () => ({}),
    });
    const result = await controller.reapply();
    assert.equal(result.unavailable, true);
    assert.equal(reloads, 0);
    assert.equal(chat.length, 1000);
    assert.equal(chat[999].mes, 'message-999');
});

test('stops a queued regex refresh when another chat becomes active', async () => {
    let chatId = 'a';
    let resume;
    let updates = 0;
    const controller = new RegexRefreshController({
        chat: [{ mes: 'a' }],
        getCurrentChatId: () => chatId,
        importChatApi: async () => ({ updateMessageBlock: () => { updates += 1; } }),
        scheduler: { schedule: callback => new Promise(resolve => { resume = () => resolve(callback(Infinity)); }) },
    });
    controller.getDescriptors = () => [{ messageId: 0, visible: true, complexity: 1 }];
    const pending = controller.reapply();
    await Promise.resolve();
    chatId = 'b';
    resume();
    assert.equal((await pending).cancelled, true);
    assert.equal(updates, 0);
});

test('stopping the controller cancels a refresh awaiting the native module', async () => {
    let resolveApi;
    const controller = new RegexRefreshController({
        chat: [{}],
        importChatApi: () => new Promise(resolve => { resolveApi = resolve; }),
    });
    controller.getDescriptors = () => assert.fail('stopped refresh must not inspect the current chat');
    const pending = controller.reapply();
    controller.stop();
    resolveApi({ updateMessageBlock() {} });
    assert.equal((await pending).cancelled, true);
});


test('automatic refresh queries chat once and measures only matched messages', async t => {
    const originalDocument = globalThis.document;
    t.after(() => { globalThis.document = originalDocument; });
    const rect = { top: 0, bottom: 100 };
    let scans = 0;
    const element = {
        getAttribute: () => '1',
        getBoundingClientRect: () => rect,
        querySelectorAll: () => assert.fail('matched message must not need a subtree scan'),
        get innerHTML() { assert.fail('matched message must not be serialized'); },
    };
    const unrelated = {
        getAttribute: () => '0',
        getBoundingClientRect: () => assert.fail('unmatched message must not be measured'),
        get innerHTML() { assert.fail('unmatched message must not be serialized'); },
    };
    globalThis.document = { querySelector: () => ({
        getBoundingClientRect: () => rect,
        querySelectorAll: () => { scans++; return [unrelated, element]; },
    }) };
    const updated = [];
    let scheduled = 0;
    const controller = new RegexRefreshController({
        chat: [{ mes: 'other' }, { mes: 'needle' }],
        importChatApi: async () => ({ updateMessageBlock: id => updated.push(id) }),
        scheduler: { schedule: callback => { scheduled++; return callback(0); } },
    });
    controller.compileRegex = source => new RegExp(source);
    const snapshot = scripts => createRegexSnapshot([{ type: 0, scripts }]);
    const rule = { id: 'r', findRegex: 'needle', replaceString: 'changed', placement: [2], markdownOnly: true };

    const result = await controller.reapply({ automatic: true, before: snapshot([]), after: snapshot([rule]) });
    assert.equal(result.mode, 'matched');
    assert.equal(scans, 1);
    assert.equal(scheduled, 3, 'two matching slices followed by one render slice');
    assert.deepEqual(updated, [1]);
});

test('a queued re-render skips an active message editor and any row replaced before its turn', async () => {
    const chat = [{ mes: 'editing' }, { mes: 'old tail' }, { mes: 'renderable' }];
    const textarea = {};
    const rows = chat.map((_, id) => ({
        isConnected: true,
        getAttribute: () => String(id),
        querySelector: selector => id === 0 && selector === '.mes_text > textarea#curEditTextarea' ? textarea : null,
    }));
    const updated = [], events = [];
    const controller = new RegexRefreshController({
        chat,
        eventSource: { emit: (_type, id) => events.push(id) },
        eventTypes: { MESSAGE_UPDATED: 'message-updated' },
        scheduler: { schedule(callback) {
            rows[1].isConnected = false;
            chat[1] = { mes: 'new tail sharing the same ID' };
            return callback(Infinity);
        } },
        importChatApi: async () => ({ updateMessageBlock: id => updated.push(id) }),
    });
    controller.getDescriptors = () => rows.map((element, messageId) => ({ element, messageId, visible: true }));
    const result = await controller.reapply();
    assert.equal(result.completed, 1);
    assert.deepEqual(updated, [2]);
    assert.deepEqual(events, [2]);
});
