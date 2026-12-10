export async function copyDiagnosticText(text, {
    navigatorRef = globalThis.navigator,
    documentRef = globalThis.document,
} = {}) {
    if (typeof text !== 'string') {
        // WebKit requires the clipboard action during the original click, even
        // when the report still needs to load and collect its data.
        try {
            if (globalThis.ClipboardItem && navigatorRef?.clipboard?.write) {
                const item = new ClipboardItem({ 'text/plain': Promise.resolve(text).then(value => new Blob([value], { type: 'text/plain' })) });
                await navigatorRef.clipboard.write([item]);
                return true;
            }
        } catch {
            // Use the text or legacy path if deferred clipboard writes are unavailable.
        }
        text = await text;
    }
    try {
        if (navigatorRef?.clipboard?.writeText) {
            await navigatorRef.clipboard.writeText(String(text));
            return true;
        }
    } catch {
        // Fall back to the legacy copy path for Web Apps without clipboard permission.
    }
    const active = documentRef?.activeElement;
    const selection = documentRef?.getSelection?.();
    const ranges = [];
    try {
        for (let index = 0; index < Number(selection?.rangeCount || 0); index += 1) {
            ranges.push(selection.getRangeAt(index).cloneRange());
        }
    } catch {
        ranges.length = 0;
    }
    const parent = documentRef?.querySelector?.('dialog[open]:last-of-type') || documentRef?.body;
    if (!parent?.appendChild || !documentRef?.createElement) throw new Error('无法写入剪贴板');
    const textarea = documentRef.createElement('textarea');
    textarea.value = String(text);
    textarea.readOnly = true;
    textarea.setAttribute('aria-hidden', 'true');
    Object.assign(textarea.style, { position: 'fixed', inset: '0 auto auto -10000px', opacity: '0' });
    parent.appendChild(textarea);
    textarea.select?.();
    let copied = false;
    try {
        copied = Boolean(documentRef.execCommand?.('copy'));
    } finally {
        textarea.remove?.();
        try {
            selection?.removeAllRanges?.();
            for (const range of ranges) selection?.addRange?.(range);
        } catch {
            // Selection restoration is best-effort on older WebKit builds.
        }
        if (active?.isConnected) active.focus?.({ preventScroll: true });
    }
    if (!copied) throw new Error('无法写入剪贴板');
    return true;
}
