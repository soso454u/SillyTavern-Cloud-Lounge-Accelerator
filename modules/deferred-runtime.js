import { GenerationNotification } from './generation-notification.js';
import { AvatarLoading } from './avatar-loading.js';
import { MiniFeatures } from './mini-features.js';
import { MiniFeatureRegions } from './mini-feature-regions.js';
// Loaded after APP_READY so these dependencies cannot hold up extension activation.
import { CacheController } from './cache-controller.js';
import { InteractionOptimizer } from './interaction-optimizer.js';
import { PerformanceConfigController } from './performance-config.js';
import { RegexRefreshController } from './regex-refresh.js';
import { StreamingRenderOptimizer } from './streaming-render-optimizer.js';
import { TransferMenu } from './transfer-menu.js';
import { copyDiagnosticText } from '../utils/copy-diagnostic-text.js';
import { ChatScrollActivity } from './chat-scroll-activity.js';
import { ChatGenerationCode } from './chat-generation-code.js';
import { canFollow } from '../client-core.js';
export { repairAccelerator } from './repair.js';
export { SettingsPanel } from '../ui/panel.js';

function getChatGuardContext() {
    const host = globalThis.SillyTavern;
    if (typeof host?.getContext !== 'function') {
        throw new Error('ChatGuard 兼容性错误：globalThis.SillyTavern.getContext() 不可用');
    }
    return host.getContext();
}

// Only after APP_READY. Bound observation to the currently rendered rows
// and disconnect with the existing entry-settle lifecycle.
function observeEntryLayout(chatElement, expectedLastId, optimizer) {
    if (!canFollow(optimizer) || optimizer.powerUser?.waifuMode
        || typeof globalThis.ResizeObserver !== 'function' || typeof globalThis.requestAnimationFrame !== 'function') return undefined;
    const tail = chatElement.querySelector?.(`.mes[mesid="${expectedLastId}"]`);
    if (!tail) return undefined;
    let frame = null;
    let active = true;
    const observer = new ResizeObserver(() => {
        if (!active || frame !== null) return;
        frame = requestAnimationFrame(() => {
            frame = null;
            if (!active || !optimizer.started || optimizer.chatElement !== chatElement
                || !canFollow(optimizer)
                || optimizer.powerUser?.auto_scroll_chat_to_bottom !== true || optimizer.powerUser.waifuMode
                || optimizer.chat.length - 1 !== expectedLastId || !tail.isConnected || !chatElement.contains(tail)) return;
            if (chatElement.scrollHeight - chatElement.clientHeight - chatElement.scrollTop > 5) {
                optimizer.scrollToBottom?.({ waitForFrame: false });
            }
        });
    });
    for (let row = tail, count = 0; row && count < 50; row = row.previousElementSibling) {
        if (row.matches?.('.mes[mesid]')) { observer.observe(row); count++; }
    }
    observer.observe(chatElement);
    return () => {
        active = false;
        observer.disconnect();
        if (frame !== null) cancelAnimationFrame(frame);
    };
}

export function createDeferredRuntime({
    chat, chatOptimizer, eventSource, eventTypes, getCurrentChatId, getRequestHeaders,
    isGenerating, scheduler, onStatus,
    getStreamingProcessor,
    getFollow,
    extensionSettings,
    scriptApi,
}) {
    let miniFeatures, streamingRender;
    const chatScrollActivity = new ChatScrollActivity({
        onIdle: () => { chatOptimizer?.queueCodeScan(); miniFeatures?.modules.chatRendering?.schedule(); },
        onUserScroll: () => {
            chatOptimizer?.cancelInitialBottom();
            chatOptimizer?.cancelHistoryAnchor();
            streamingRender.noteScrollInput();
        },
        onOwnerChange: owned => {
            if (!owned) return;
            chatOptimizer?.cancelInitialBottom();
            chatOptimizer?.cancelHistoryAnchor();
            streamingRender.noteScrollInput();
        },
    });
    chatScrollActivity.getFollow = getFollow;
    const chatGenerationCode = chatOptimizer ? new ChatGenerationCode(chatOptimizer) : null;
    if (chatOptimizer) {
        chatOptimizer.scrollActivity = chatScrollActivity;
        chatOptimizer.generationCode = chatGenerationCode;
        chatOptimizer.observeEntryLayout = observeEntryLayout;
    }
    const regexRefresh = new RegexRefreshController({
        chat, eventSource, eventTypes, getCurrentChatId, isGenerating, scheduler, onStatus,
    });
    streamingRender = new StreamingRenderOptimizer({
        eventSource, eventTypes, getStreamingProcessor,
        getScrollSettings: () => chatOptimizer?.powerUser,
        getFollow, scrollActivity: chatScrollActivity,
        scrollToBottom: typeof scriptApi?.scrollChatToBottom === 'function' ? scriptApi.scrollChatToBottom : null,
    });
    const getLifecycleDiagnostics = () => ({
        chat: chatGenerationCode?.getDiagnostics() || null,
        streaming: streamingRender.getLifecycleDiagnostics(),
        scheduler: scheduler?.getDiagnostics?.() || null,
        regex: { refreshing: regexRefresh.refreshing, dirty: regexRefresh.dirty },
        preset: miniFeatures.modules.presetEntryActions?.getLifecycleDiagnostics() ?? null,
        miniFeatures: miniFeatures.getLifecycleDiagnostics(),
        generationFeedback: miniFeatures.modules.generationSound?.getLifecycleDiagnostics() ?? null,
    });
    let diagnostics, diagnosticLoad, diagnosticGeneration = 0;
    const performanceDiagnostics = {
        get active() { return diagnostics?.active ?? false; },
        get report() { return diagnostics?.report ?? null; },
        async start(onFinish, { canStart, ...options } = {}) {
            const generation = diagnosticGeneration;
            diagnosticLoad ??= import('./performance-diagnostics.js').then(({ PerformanceDiagnostics }) => {
                return new PerformanceDiagnostics(globalThis.window, { eventSource, eventTypes, scheduler, getLifecycleDiagnostics });
            }).catch(error => { diagnosticLoad = null; throw error; });
            diagnostics = await diagnosticLoad;
            return generation === diagnosticGeneration && (canStart?.() ?? true) && diagnostics.start(onFinish, options);
        },
        stop() {
            diagnosticGeneration++;
            return diagnostics?.stop() ?? null;
        },
    };
    const transferMenu = new TransferMenu({ scriptApi, extensionSettings, isGenerating, onRegexSaved: () => regexRefresh.noteChange() });
    const generationNotification = new GenerationNotification();
    miniFeatures = new MiniFeatures({ regions: new MiniFeatureRegions(), factories: {
        chatGuard: async () => {
            const { ChatGuard } = await import('./chat-safety.js');
            return new ChatGuard({ eventSource, eventTypes, scheduler, host: globalThis.SillyTavern,
                getContext: getChatGuardContext, getRequestHeaders,
                getAccountHandle: async () => {
                    const users = await import('../../../../user.js');
                    if (typeof users.getCurrentUserHandle !== 'function') throw new Error('酒馆账户接口不可用');
                    return users.getCurrentUserHandle();
                } });
        },
        emptyReplyRetry: async () => {
            const { EmptyReplyRetry } = await import('./chat-safety.js');
            return new EmptyReplyRetry({ eventSource, eventTypes,
                getContext: () => scriptApi.getContext?.() ?? { chat, chatId: getCurrentChatId() } });
        },
        presetEntryActions: async () => {
            const { PresetEntryActions } = await import('./preset-entry-actions.js');
            return new PresetEntryActions({ isGenerating, extensionSettings, saveSettings: () => scriptApi.saveSettingsDebounced() });
        },
        presetTokenPreview: async () => {
            const { PresetTokenPreview } = await import('./preset-token-preview.js');
            return new PresetTokenPreview({ getRows: () => {
                const actions = miniFeatures.modules.presetEntryActions;
                return actions?.active ? actions.rows() : null;
            }, sentOptions: { eventSource, eventTypes, getCurrentChatId, getRequestHeaders } });
        },
        chatHistoryBatch: async () => {
            const { ChatHistoryBatchActions } = await import('./chat-history-batch.js');
            return new ChatHistoryBatchActions({ scriptApi });
        },
        secretKeyBatch: async () => {
            const { SecretKeyBatchActions } = await import('./secret-key-batch.js');
            return new SecretKeyBatchActions();
        },
        transferTools: () => transferMenu,
        autoConnect: async () => {
            const { AutoConnectController } = await import('./auto-connect.js');
            return new AutoConnectController({ scriptApi, isGenerating, isSecretBusy: () => miniFeatures.modules.secretKeyBatch?.busy });
        },
        separatePresetConnection: async () => {
            const { PresetConnectionSeparation } = await import('./connection-tools.js');
            return new PresetConnectionSeparation();
        },
        modelListPreview: async () => {
            const { ModelListPreview } = await import('./connection-tools.js');
            return new ModelListPreview({ scriptApi });
        },
        exportOptimization: async () => {
            const { ExportOptimizer } = await import('./export-optimizer.js');
            return new ExportOptimizer({ scriptApi, getRequestHeaders });
        },
        avatarLoading: () => new AvatarLoading({ eventSource, eventTypes }),
        chatRendering: async () => {
            const { ChatRendering } = await import('./chat-rendering.js');
            return new ChatRendering({ eventSource, eventTypes, getCurrentChatId, scheduler, scrollActivity: chatScrollActivity });
        },
        regexUiAdapter: async () => {
            const { RegexUiAdapter } = await import('./regex-ui-adapter.js');
            return new RegexUiAdapter({ onSaved: () => regexRefresh.noteChange(), extensionSettings });
        },
        generationSound: async () => {
            const { GenerationFeedback } = await import('./generation-feedback.js');
            return new GenerationFeedback({ notification: generationNotification, eventSource, eventTypes, chat, getCurrentChatId,
                isGenerating, getStreamingProcessor });
        },
    } });
    return {
        miniFeatures,
        cacheController: new CacheController({ onStatus }),
        interactionOptimizer: new InteractionOptimizer({ isGenerating, eventSource, eventTypes, toggleDrawer: scriptApi?.doNavbarIconClick, onStatus }),
        performanceConfig: new PerformanceConfigController({ getRequestHeaders }),
        regexRefresh,
        streamingRender,
        chatScrollActivity,
        performanceDiagnostics,
        getResourceOptions() {
            return {
                openEmptyReplyRetry: (settings, onChange) => import('./chat-safety.js').then(({ openEmptyReplySettings }) => openEmptyReplySettings(settings, onChange)),
                openChatGuard: () => import('./chat-safety.js').then(({ openChatGuardPanel }) => openChatGuardPanel(miniFeatures.modules.chatGuard)),
                openTransfer: () => transferMenu.open(),
                closeTransfer: () => transferMenu.close(),
                openExport: () => miniFeatures.modules.exportOptimization?.open(),
                previewGenerationSound: () => miniFeatures.modules.generationSound?.preview(),
                getNotificationStatus: () => generationNotification.status(),
                requestNotificationPermission: () => generationNotification.requestPermission(),
                testGenerationNotification: () => generationNotification.show({ test: true }),
                setPresetDebug: enabled => miniFeatures.modules.presetEntryActions?.setDebug(enabled),
                chat, getChatId: getCurrentChatId, getRequestHeaders, eventSource, generationStarted: eventTypes.GENERATION_STARTED,
                cacheController: this.cacheController, performanceDiagnostics, scriptApi,
                getLifecycleDiagnostics: () => ({
                    ...getLifecycleDiagnostics(),
                    startup: this.startupOptimizer?.getLifecycleDiagnostics(),
                }),
                isBusy: () => document.hidden || isGenerating() || scriptApi?.isChatSaving || regexRefresh.refreshing || chatScrollActivity.active,
            };
        },
        async getPanelStatus(settings, runtimeStatus) {
            const { cacheController, interactionOptimizer, performanceConfig, startupOptimizer } = this;
            const backendMissing = cacheController.backendMissing === true;
            const [, performance] = await Promise.all([
                cacheController.state === 'available' ? cacheController.refreshStats() : null,
                backendMissing ? {
                    available: false,
                    settings: { keepAlive: null, lazyCharacters: null, chatCompression: null },
                    error: '服务端插件未安装或接口不存在',
                } : performanceConfig.refresh(),
            ]);
            return {
                ...cacheController.getStatus(),
                chat: settings.chatOptimization ? runtimeStatus.chat : '关闭',
                interaction: settings.interactionOptimization ? runtimeStatus.interaction : '关闭',
                startupDiagnostic: startupOptimizer.getDiagnosticSummary(),
                interactionDiagnostic: interactionOptimizer.getDiagnosticSummary(),
                performance: backendMissing ? performance : (performanceConfig.status || performance),
            };
        },
        copyDiagnostics(settings) {
            return copyDiagnosticText(Promise.all([
                import('./memory-diagnostics.js'),
                this.interactionOptimizer.loadDiagnostics(),
            ]).then(([{ collectMemoryDiagnostics }]) => {
                const report = {
                    schema: 2,
                    pluginVersion: settings.settingsVersion,
                    exportedAt: new Date().toISOString(),
                    sillyTavernVersion: document.querySelector('#version_display')?.textContent?.match(
                        /SillyTavern \d+\.\d+\.\d+(?: '[\w./-]{1,48}' \([a-f\d]{4,40}\))?/i,
                    )?.[0] || 'unknown',
                    chatState: {
                        active: getCurrentChatId() != null,
                        messages: chat.length,
                        renderedMessages: document.querySelectorAll('#chat .mes[mesid]').length,
                        generating: Boolean(isGenerating()),
                    },
                    startup: this.startupOptimizer.getDiagnosticReport(),
                    interaction: this.interactionOptimizer.getDiagnosticReport(),
                    previousPageInteraction: this.interactionOptimizer.getPreviousDiagnosticReport(),
                    streaming: this.streamingRender.getReport(),
                    scrolling: this.chatScrollActivity.getReport(),
                    performanceCapture: this.performanceDiagnostics.stop(),
                    resourceLifecycle: getLifecycleDiagnostics(),
                    memory: collectMemoryDiagnostics({ chat, characters: scriptApi?.characters }),
                };
                return JSON.stringify(report, null, 2);
            }));
        },
    };
}
