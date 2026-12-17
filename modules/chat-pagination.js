const ORIGINAL_TRUNCATION_KEY = 'cloud-lounge-accelerator:original-chat-truncation';

// Remember the native limit across reloads. Legacy limits must be restored
// before the host persists a migration.
export function applyPageLimit(powerUser, pageSize, legacyTruncation, saveSettings) {
    const storedTruncation = Number(localStorage.getItem(ORIGINAL_TRUNCATION_KEY));
    const restoredTruncation = Number.isFinite(legacyTruncation)
        ? legacyTruncation
        : (Number.isFinite(storedTruncation) && storedTruncation > 0 ? storedTruncation : null);
    if (Number.isFinite(legacyTruncation)) {
        powerUser.chat_truncation = legacyTruncation;
        saveSettings?.();
    }
    const original = Number.isFinite(restoredTruncation)
        ? restoredTruncation
        : (Number.isFinite(powerUser?.chat_truncation) ? powerUser.chat_truncation : 100);
    localStorage.setItem(ORIGINAL_TRUNCATION_KEY, String(original));
    powerUser.chat_truncation = pageSize;
    return original;
}

export function restorePageLimit(powerUser, original, saveSettings) {
    if (powerUser && Number.isFinite(original)) {
        powerUser.chat_truncation = original;
        saveSettings?.();
    }
    localStorage.removeItem(ORIGINAL_TRUNCATION_KEY);
}
