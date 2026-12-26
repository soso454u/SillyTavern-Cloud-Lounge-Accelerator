import { isCloudMoonWorker } from './worker-ownership.js';
import { AvatarLoading } from './avatar-loading.js';
import { MiniFeatures } from './mini-features.js';
import { MiniFeatureRegions } from './mini-feature-regions.js';
// Loaded after APP_READY so these dependencies cannot hold up extension activation.
import { OptionalRequests } from './status-read.js';
import { startupSummary } from '../ui/advanced-panel.js';
import { CacheController } from './cache-controller.js';
import { InteractionOptimizer } from './interaction-optimizer.js';
import { PerformanceConfigController } from './performance-config.js';
import { RegexRefreshController } from './regex-refresh.js';
import { StreamingRenderOptimizer } from './streaming-render-optimizer.js';
import { TransferMenu } from './transfer-menu.js';
import { copyDiagnosticText } from '../utils/copy-diagnostic-text.js';
import { ChatScrollActivity } from './chat-scroll-activity.js';
import { ChatGenerationCode } from './chat-generation-code.js';
import { observeEntryLayout } from './chat-entry-layout.js';
import { ChatCodeScanner } from './chat-code-scanner.js';
export { repairAccelerator } from './repair.js';
export { SettingsPanel } from '../ui/panel.js';

function getChatGuardContext() {
    const host = globalThis.SillyTavern;
    if (typeof host?.getContext !== 'function') {
        throw new Error('ChatGuard 兼容性错误：globalThis.SillyTavern.getContext() 不可用');
    }
    return host.getContext();
}

export function createDeferredRuntime({
    chat, startupOptimizer, chatOptimizer, eventSource, eventTypes, getCurrentChatId, getRequestHeaders,
    isGenerating, scheduler, onStatus,
    getStreamingProcessor,
    getFollow,
    extensionSettings,
    scriptApi,
}) {
    let miniFeatures, streamingRender;
    const requests = new OptionalRequests();
    const interruptFollow = () => {
        chatOptimizer?.position.cancel();
        streamingRender?.noteScrollInput();
    };
    const chatScrollActivity = new ChatScrollActivity({
        getFollow, onUserScroll: interruptFollow,
        onIdle: () => { chatOptimizer?.queueCodeScan(); miniFeatures?.modules.chatRendering?.schedule(); },
        onOwnerChange: owned => { if (owned) interruptFollow(); },
    });
    const chatGenerationCode = chatOptimizer ? new ChatGenerationCode(chatOptimizer) : null;
    chatOptimizer?.attachReadyTools({
        scrollActivity: chatScrollActivity, generationCode: chatGenerationCode,
        scanner: new ChatCodeScanner(), observeEntryLayout,
    });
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
    let notification;
    const getNotification = async () => {
        const { GenerationNotification } = await import('./generation-feedback.js');
        return notification ??= new GenerationNotification({ ownsWorker: isCloudMoonWorker });
    };
    miniFeatures = new MiniFeatures({ regions: new MiniFeatureRegions(), factories: {
        chatGuard: async () => {
            const { ChatGuard } = await import('./chat-safety.js');
            return new ChatGuard({ eventSource, eventTypes, scheduler,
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
            return new GenerationFeedback({ notification: await getNotification(), eventSource, eventTypes, chat, getCurrentChatId,
                isGenerating, getStreamingProcessor });
        },
    } });
    return {
        miniFeatures,
        cacheController: new CacheController({ requests, onStatus }),
        interactionOptimizer: new InteractionOptimizer({ isGenerating, eventSource, eventTypes, toggleDrawer: scriptApi?.doNavbarIconClick, onStatus }),
        performanceConfig: new PerformanceConfigController({ requests, getRequestHeaders }),
        regexRefresh,
        streamingRender,
        chatScrollActivity,
        performanceDiagnostics,
        getResourceOptions() {
            return {
                openEmptyReplyRetry: (settings, onChange, scope) => import('./chat-safety.js').then(({ openEmptyReplySettings }) => openEmptyReplySettings(settings, onChange, scope)),
                openChatGuard: scope => import('./chat-safety.js').then(({ openChatGuardPanel }) => openChatGuardPanel(miniFeatures.modules.chatGuard, scope)),
                openTransfer: () => transferMenu.open(),
                closeTransfer: () => transferMenu.close(),
                openExport: () => miniFeatures.modules.exportOptimization?.open(),
                previewGenerationSound: () => miniFeatures.modules.generationSound?.preview(),
                getNotification,
                setPresetDebug: enabled => miniFeatures.modules.presetEntryActions?.setDebug(enabled),
                chat, getChatId: getCurrentChatId, getRequestHeaders, eventSource, generationStarted: eventTypes.GENERATION_STARTED,
                cacheController: this.cacheController, performanceDiagnostics, scriptApi,
                settingsTransfer: startupOptimizer?.diagnostics?.report?.transfers?.['/api/settings/get'],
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
                startupDiagnostic: startupSummary(startupOptimizer.getDiagnosticReport()),
                interactionDiagnostic: interactionOptimizer.getDiagnosticSummary(),
                performance: backendMissing ? performance : (performanceConfig.status || performance),
            };
        },
        async inspectStartup(target) {
            const { showStartupDetails } = await import('./memory-diagnostics.js');
            if (target.isConnected) await showStartupDetails(target, this, scriptApi, extensionSettings);
        },
        copyDiagnostics(settings) {
            return copyDiagnosticText(Promise.all([
                import('./memory-diagnostics.js'),
                this.interactionOptimizer.loadDiagnostics(),
            ]).then(([{ diagnosticText }]) => diagnosticText(this, {
                settings, chat, scriptApi, extensionSettings, getCurrentChatId, isGenerating, getLifecycleDiagnostics,
            })));
        },
    };
}
