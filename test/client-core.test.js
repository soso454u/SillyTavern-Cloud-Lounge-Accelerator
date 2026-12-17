import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

import {
    CHAT_PAGE_SIZE,
    CHAT_PAGE_SIZE_MAX,
    CHAT_PAGE_SIZE_MIN,
    CLIENT_VERSION,
    chooseAdaptiveChatLimit,
    classifyStartupRequest,
    connectionAllowsWarmup,
    detectSwipeAxis,
    estimateRenderComplexity,
    getAdaptiveBatchSize,
    looksLikeHeavyHtml,
    measureChatPayload,
    normalizeChatPageSize,
    prioritizeMessageDescriptors,
    selectLiveMessageIndexes,
} from '../client-core.js';
import { isHeavyHtmlCodeText } from '../modules/chat-optimizer.js';
import { getLegacyChatTruncation, normalizeSettings } from '../settings.js';
import { ACCELERATOR_VERSION } from '../server/worker-template.js';

test('keeps every published version source in sync', async () => {
    const [{ default: manifest }, { default: packageJson }] = await Promise.all([
        import('../manifest.json', { with: { type: 'json' } }),
        import('../package.json', { with: { type: 'json' } }),
    ]);
    assert.equal(CLIENT_VERSION, '2.8.2');
    assert.equal(manifest.version, CLIENT_VERSION);
    assert.equal(packageJson.version, CLIENT_VERSION);
    assert.equal(ACCELERATOR_VERSION, CLIENT_VERSION);
});

test('migrates legacy expert settings into three user-facing switches', () => {
    const settings = normalizeSettings({
        enabled: false,
        takeoverEnabled: true,
        interactionOptimization: false,
        iosTouchRecovery: true, // Removed option from 2.4.14–2.4.15 must not be restored.
        adaptivePreviousChatTruncation: 100,
        autoLoadBatch: 20,
    });
    assert.deepEqual(settings, {
        pageAcceleration: false,
        chatOptimization: true,
        interactionOptimization: false,
        chatRendering: false,
        follow: true,
        emptyReplyRetry: false,
        emptyReplyRetryCount: 3,
        retryMin: 0,
        retryTail: '',
        chatGuard: false,
        autoConnect: true,
        exportOptimization: false,
        generationSound: false,
        generationNotification: false,
        generationSoundPreset: 'soft',
        generationSoundVolume: 100,
        separatePresetConnection: true,
        modelListPreview: true,
        regexCollections:true,transferTools:true,transferWandShortcut:false,characterManagement:true,worldBookManagement:true,presetEntryActions:true,presetTokenPreview:true,secretKeyBatch:true,chatHistoryBatch:true,
        chatPageSize: CHAT_PAGE_SIZE,
        resourceChatTags: { includeTags: '', excludeTags: '' },
        settingsVersion: CLIENT_VERSION,
    });
    assert.equal(getLegacyChatTruncation({ adaptivePreviousChatTruncation: 80 }), 80);
    assert.equal(getLegacyChatTruncation({ previousChatTruncation: 50 }), 50);
    assert.equal(normalizeSettings({ emptyReplyRetryCount: 0 }).emptyReplyRetryCount, 1);
    assert.equal(normalizeSettings({ emptyReplyRetryCount: 99 }).emptyReplyRetryCount, 99);
    assert.equal(normalizeSettings({ emptyReplyRetryCount: 1000 }).emptyReplyRetryCount, 1000);
    assert.equal(normalizeSettings({ emptyReplyRetryCount: NaN }).emptyReplyRetryCount, 3);
});

test('defaults to five rendered messages and accepts a bounded user page size', () => {
    assert.equal(CHAT_PAGE_SIZE, 5);
    assert.equal(chooseAdaptiveChatLimit({ averageTextLength: 400, richMarkerCount: 0, hardwareConcurrency: 8, deviceMemory: 8 }), 5);
    assert.equal(chooseAdaptiveChatLimit({ pageSize: 12, averageTextLength: 5000, richMarkerCount: 12 }), 12);
    assert.equal(normalizeChatPageSize(0), CHAT_PAGE_SIZE_MIN);
    assert.equal(normalizeChatPageSize(500), CHAT_PAGE_SIZE_MAX);
    assert.equal(normalizeChatPageSize('not-a-number'), CHAT_PAGE_SIZE);
    assert.ok(measureChatPayload([{ mes: '<details><table>heavy</table></details>' }]).richMarkerCount >= 2);
});

test('detects full HTML documents while keeping the chosen message page size', () => {
    const fullDocument = `<!DOCTYPE html><html><head><style>${'x'.repeat(3100)}</style></head><body></body></html>`;
    const fencedDocument = `\`\`\`html\n<html>${'x'.repeat(6000)}</html>\n\`\`\``;
    assert.equal(looksLikeHeavyHtml(fullDocument), true);
    assert.equal(looksLikeHeavyHtml(fencedDocument), true);
    assert.equal(looksLikeHeavyHtml(`<div>${'x'.repeat(4000)}</div>`), false);

    const metrics = measureChatPayload([{ mes: 'plain' }, { mes: fullDocument }]);
    assert.equal(metrics.heavyHtmlCount, 1);
    assert.equal(metrics.maxHtmlLength, fullDocument.length);
    assert.equal(chooseAdaptiveChatLimit({ ...metrics, pageSize: 8, hardwareConcurrency: 8, deviceMemory: 8 }), 8);
    assert.equal(chooseAdaptiveChatLimit({ ...metrics, pageSize: 3, hardwareConcurrency: 4, deviceMemory: 4 }), 3);
    assert.equal(chooseAdaptiveChatLimit({ maxHtmlLength: 10000, pageSize: 10, hardwareConcurrency: 8, deviceMemory: 8 }), 10);
    const longPlain = measureChatPayload([{ mes: 'x'.repeat(12000) }]);
    assert.equal(longPlain.heavyHtmlCount, 0);
    assert.equal(longPlain.maxHtmlLength, 0);
});

test('skips highlighting for full HTML documents even without a language class', () => {
    const html = `<!doctype html><html><head></head><body>${'x'.repeat(4000)}</body></html>`;
    assert.equal(isHeavyHtmlCodeText({ text: html, classNames: ['language-html'] }), true);
    assert.equal(isHeavyHtmlCodeText({ text: html, classNames: ['language-javascript'] }), true);
    assert.equal(isHeavyHtmlCodeText({ text: '<!doctype html><html><head></head></html>' }), true);
    assert.equal(isHeavyHtmlCodeText({ text: `<!doctype html><html>${'x'.repeat(2600)}</html>` }), true);
    assert.equal(isHeavyHtmlCodeText({ text: '<!doctype html><html></html>' }), false);
    assert.equal(isHeavyHtmlCodeText({ text: `<div>${'x'.repeat(5000)}</div>` }), false);
});

test('keeps visible messages, their neighbors, and only a generating tail live', () => {
    assert.deepEqual(selectLiveMessageIndexes([false, false, true, false, false]), [1, 2, 3]);
    assert.deepEqual(selectLiveMessageIndexes([false, true, false, false, false], { generating: true }), [0, 1, 2, 4]);
    assert.deepEqual(selectLiveMessageIndexes([false, false, false, false, false]), [2, 3, 4]);
    assert.deepEqual(selectLiveMessageIndexes([]), []);
});

test('strictly scopes startup request observation and reuse', () => {
    for (const pathname of ['/api/characters/all', '/api/avatars/get', '/api/backgrounds/all']) {
        assert.equal(classifyStartupRequest({ pathname, method: 'POST' }), 'native');
    }
    assert.equal(classifyStartupRequest({ pathname: '/scripts/extensions/regex/editor.html', method: 'GET' }), 'reuse');
    assert.equal(classifyStartupRequest({ pathname: '/api/chats/get', method: 'POST' }), 'native');
    assert.equal(classifyStartupRequest({ pathname: '/api/chats/group/get', method: 'POST' }), 'native');
    assert.equal(classifyStartupRequest({ pathname: '/api/chats/recent', method: 'POST' }), 'stale-recent');
    assert.equal(classifyStartupRequest({ pathname: '/api/chats/save', method: 'POST' }), 'invalidate');
    assert.equal(classifyStartupRequest({ pathname: '/api/chats/group/delete', method: 'POST' }), 'invalidate');
    assert.equal(classifyStartupRequest({ pathname: '/api/groups/edit', method: 'POST' }), 'invalidate');
    assert.equal(classifyStartupRequest({ pathname: '/api/characters/delete', method: 'POST' }), 'invalidate');
    assert.equal(classifyStartupRequest({ pathname: '/api/settings/save', method: 'POST' }), 'native');
});

test('keeps gesture and frame algorithms automatic', () => {
    assert.equal(detectSwipeAxis({ deltaX: 8, deltaY: 40 }), 'vertical');
    assert.equal(detectSwipeAxis({ deltaX: 40, deltaY: 8 }), 'horizontal');
    assert.equal(detectSwipeAxis({ deltaX: 20, deltaY: 18 }), 'ambiguous');
    const heavy = estimateRenderComplexity({ domNodes: 900, htmlLength: 24000, richElements: 8 });
    assert.equal(getAdaptiveBatchSize({ complexity: heavy, currentBatch: 6 }), 1);
    assert.equal(connectionAllowsWarmup({ saveData: true, effectiveType: '4g' }), false);
});

test('prioritizes visible then recent messages without reordering peers', () => {
    const descriptors = [{ id: 1 }, { id: 2, recent: true }, { id: 3, visible: true }, { id: 4 }];
    assert.deepEqual(prioritizeMessageDescriptors(descriptors).map(item => item.id), [3, 2, 1, 4]);
});

test('removes the public safe-mode navigation entry and global takeover wording', async () => {
    const source = await readFile(new URL('../index.js', import.meta.url), 'utf8');
    assert.doesNotMatch(source, /cla-safe/);
    assert.doesNotMatch(source, /location\.assign/);
    assert.doesNotMatch(source, /全局前端接管/);
});

test('pauses chat scanning during generation and leaves native sortable ownership untouched', async () => {
    const [chatSource, generationSource, interactionSource, promptToggleSource, regexRefreshSource, regexUiSource, styles] = await Promise.all([
        Promise.all(['chat-optimizer', 'chat-positioning', 'chat-code-scanner'].map(name => readFile(new URL(`../modules/${name}.js`, import.meta.url), 'utf8'))).then(parts => parts.join('\n')),
        readFile(new URL('../modules/chat-generation-code.js', import.meta.url), 'utf8'),
        readFile(new URL('../modules/interaction-optimizer.js', import.meta.url), 'utf8'),
        readFile(new URL('../adapters/prompt-toggle.js', import.meta.url), 'utf8'),
        readFile(new URL('../modules/regex-refresh.js', import.meta.url), 'utf8'),
        readFile(new URL('../modules/regex-ui-adapter.js', import.meta.url), 'utf8'),
        readFile(new URL('../style.css', import.meta.url), 'utf8'),
    ]);
    assert.doesNotMatch(chatSource, /showMoreMessages|maybeLoadEarlier/);
    assert.match(chatSource, /MORE_MESSAGES_LOADED/);
    assert.match(chatSource, /#show_more_messages/);
    assert.match(chatSource, /restoreHistoryAnchor/);
    assert.match(chatSource, /settleInitialBottom/);
    assert.match(chatSource, /scrollToBottom/);
    assert.match(generationSource, /GENERATE_AFTER_DATA/);
    assert.match(generationSource, /GENERATION_STOPPED/);
    assert.match(generationSource, /GENERATION_ENDED/);
    assert.match(chatSource, /if \(this\.isGenerating\?\.\(\)\) return/);
    assert.doesNotMatch(interactionSource, /SortableBridge|PointerDragEngine|PresetPanelAdapter|DrawerAnimationAdapter/);
    assert.doesNotMatch(interactionSource, /KeyboardOverlayGuard|MobileViewportGuard|visualViewport/);
    assert.match(promptToggleSource, /saveServiceSettings/);
    assert.match(promptToggleSource, /renderDebounced/);
    assert.doesNotMatch(promptToggleSource, /PromptManager\.prototype|\.render\s*=/);
    assert.match(promptToggleSource, /pointerup/);
    for (const source of [regexRefreshSource, regexUiSource]) {
        assert.match(source, /observe\(regexRoot, \{ childList: true, subtree: true \}\)/);
        assert.match(source, /observe\(document\.body, \{ childList: true \}\)/);
    }
    assert.doesNotMatch(styles, /content-visibility|contain-intrinsic-size|cla-drag-ghost/);
    assert.doesNotMatch(styles, /cla-keyboard-overlay|--cla-keyboard-inset|--cla-keyboard-shift/);
    assert.match(styles, /@media \(pointer: coarse\)/);
});
