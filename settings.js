import { CHAT_PAGE_SIZE, CLIENT_VERSION, normalizeChatPageSize, normalizeChatTags } from './client-core.js';

export const DEFAULT_SETTINGS = Object.freeze({
    pageAcceleration: true,
    chatOptimization: true,
    interactionOptimization: true,
    tavernHelperChoiceGuard: false,
    iosTouchRecovery: false,
    exportOptimization: false,
    generationSound: false,
    generationNotification: false,
    generationSoundPreset: 'soft',
    generationSoundVolume: 100,
    autoConnect: true,
    separatePresetConnection: true,
    modelListPreview: true,
    regexCollections: true,
    transferTools: true,
    transferWandShortcut: false,
    characterManagement: true,
    worldBookManagement: true,
    presetEntryActions: true,
    presetTokenPreview: true,
    secretKeyBatch: true,
    chatHistoryBatch: true,
    chatPageSize: CHAT_PAGE_SIZE,
    resourceChatTags: Object.freeze(normalizeChatTags()),
    settingsVersion: CLIENT_VERSION,
});

export function normalizeGenerationSoundVolume(value) {
    return Number.isFinite(value) ? Math.round(Math.max(0, Math.min(100, value))) : 100;
}

export function normalizeSettings(value) {
    const source = value && typeof value === 'object' ? value : {};
    return {
        pageAcceleration: source.pageAcceleration ?? source.enabled !== false,
        chatOptimization: source.chatOptimization ?? source.takeoverEnabled !== false,
        interactionOptimization: source.interactionOptimization !== false,
        tavernHelperChoiceGuard: source.tavernHelperChoiceGuard === true,
        iosTouchRecovery: source.iosTouchRecovery === true,
        exportOptimization: source.exportOptimization === true,
        generationSound: source.generationSound === true,
        generationNotification: source.generationNotification === true,
        generationSoundPreset: ['soft', 'bell', 'short', 'chime'].includes(source.generationSoundPreset) ? source.generationSoundPreset : 'soft',
        generationSoundVolume: normalizeGenerationSoundVolume(source.generationSoundVolume),
        autoConnect: source.autoConnect !== false,
        separatePresetConnection: source.separatePresetConnection !== false,
        modelListPreview: source.modelListPreview !== false,
        regexCollections: source.regexCollections !== false,
        transferTools: source.transferTools !== false,
        transferWandShortcut: source.transferWandShortcut === true,
        characterManagement: source.characterManagement !== false,
        worldBookManagement: source.worldBookManagement !== false,
        presetEntryActions: source.presetEntryActions !== false,
        presetTokenPreview: source.presetTokenPreview !== false,
        secretKeyBatch: source.secretKeyBatch !== false,
        chatHistoryBatch: source.chatHistoryBatch !== false,
        chatPageSize: normalizeChatPageSize(source.chatPageSize),
        resourceChatTags: normalizeChatTags(source.resourceChatTags),
        settingsVersion: CLIENT_VERSION,
    };
}

export function getLegacyChatTruncation(value) {
    const source = value && typeof value === 'object' ? value : {};
    const candidates = [source.adaptivePreviousChatTruncation, source.previousChatTruncation];
    return candidates.find(Number.isFinite) ?? null;
}
