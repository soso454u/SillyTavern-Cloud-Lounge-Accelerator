import { CLIENT_VERSION, normalizeChatPageSize, normalizeChatTags, normalizeEmptyReplyRetryCount, normalizeGenerationSoundVolume } from './client-core.js';

// These switches historically accept every value except explicit false.
// Opt-in and migrated keys below deliberately use different coercion.
const ENABLED_UNLESS_FALSE = [
    'interactionOptimization', 'autoConnect', 'separatePresetConnection',
    'modelListPreview', 'regexCollections', 'transferTools',
    'characterManagement', 'worldBookManagement', 'presetEntryActions',
    'presetTokenPreview', 'secretKeyBatch', 'chatHistoryBatch',
];

const defaults = normalizeSettings();
Object.freeze(defaults.resourceChatTags);
export const DEFAULT_SETTINGS = Object.freeze(defaults);

export { normalizeGenerationSoundVolume };

export function normalizeSettings(value) {
    const source = value && typeof value === 'object' ? value : {};
    const enabled = {};
    for (const key of ENABLED_UNLESS_FALSE) enabled[key] = source[key] !== false;
    return {
        ...enabled,
        pageAcceleration: source.pageAcceleration ?? source.enabled !== false,
        chatOptimization: source.chatOptimization ?? source.takeoverEnabled !== false,
        chatRendering: source.chatRendering === true,
        follow: source.follow ?? true,
        emptyReplyRetry: !!source.emptyReplyRetry,
        emptyReplyRetryCount: normalizeEmptyReplyRetryCount(source.emptyReplyRetryCount),
        retryMin: Math.max(0, source.retryMin || 0),
        retryTail: source.retryTail || '',
        chatGuard: !!source.chatGuard,
        exportOptimization: source.exportOptimization === true,
        generationSound: source.generationSound === true,
        generationNotification: source.generationNotification === true,
        generationSoundPreset: ['soft', 'bell', 'short', 'chime'].includes(source.generationSoundPreset) ? source.generationSoundPreset : 'soft',
        generationSoundVolume: normalizeGenerationSoundVolume(source.generationSoundVolume),
        transferWandShortcut: source.transferWandShortcut === true,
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
