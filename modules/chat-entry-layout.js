import { canFollow } from '../client-core.js';

// Only after APP_READY. Bound observation to the currently rendered rows
// and disconnect with the existing entry-settle lifecycle.
export function observeEntryLayout(chatElement, expectedLastId, optimizer) {
    if (!canFollow(optimizer)
        || typeof globalThis.ResizeObserver !== 'function' || typeof globalThis.requestAnimationFrame !== 'function') return undefined;
    const chatId = optimizer.getCurrentChatId?.();
    const tail = chatElement.querySelector?.(`.mes[mesid="${expectedLastId}"]`);
    if (!tail) return undefined;
    let frame = null;
    let active = true;
    const observer = new ResizeObserver(() => {
        if (!active || frame !== null) return;
        frame = requestAnimationFrame(() => {
            frame = null;
            if (!active || !optimizer.started || optimizer.chatElement !== chatElement
                || optimizer.getCurrentChatId?.() !== chatId || !canFollow(optimizer)
                || optimizer.chat.length - 1 !== expectedLastId || !tail.isConnected || !chatElement.contains(tail)) return;
            if (chatElement.scrollHeight - chatElement.clientHeight - chatElement.scrollTop > 5) {
                if (optimizer.scrollToBottom) optimizer.scrollToBottom({ waitForFrame: false });
                else chatElement.scrollTo?.(0, chatElement.scrollHeight);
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
