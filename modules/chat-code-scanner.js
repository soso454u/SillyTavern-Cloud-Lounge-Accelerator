// Loaded after APP_READY. Own only traversal state, never the highlight library.
const CODE_SCAN_BATCH_SIZE = 160;
const CODE_SELECTOR = '.mes pre code';

export class ChatCodeScanner {
    constructor() {
        this.addedCodeRoots = new Set();
        this.reset();
    }

    reset() {
        this.job?.abort();
        this.job = null;
        this.addedCodeRoots.clear();
        this.codeScanCursor = null;
        this.scanAllCode = false;
    }

    add(root) { this.addedCodeRoots.add(root); }

    schedule(chat, scanAll) {
        this.scanAllCode ||= scanAll;
        if (chat.generationCode?.paused || chat.isGenerating?.()) return;
        if (this.job) return;
        if (!this.pending && !chat.deferredHighlights.size) return;
        if (chat.highlightBlocked()) return;
        const job = this.job = new AbortController();
        void chat.scheduler.schedule(deadline => {
            if (chat.generationCode?.paused || chat.isGenerating?.() || chat.highlightBlocked()) return;
            for (const [element, force] of chat.deferredHighlights) {
                if (performance.now() >= deadline) return;
                chat.deferredHighlights.delete(element);
                if (chat.chatElement?.contains(element)) chat.queueHighlight(element, force);
            }
            this.scan(chat.chatElement, deadline, node => chat.deferHighlight(node));
        }, { priority: 3, signal: job.signal }).catch(error => {
            if (error?.name !== 'AbortError') console.debug('[CloudMoon]', '代码块扫描失败', error);
        }).finally(() => {
            if (this.job !== job) return;
            this.job = null;
            chat.queueCodeScan();
        });
    }

    get pending() { return this.scanAllCode || this.addedCodeRoots.size > 0 || Boolean(this.codeScanCursor); }

    collect(records) {
        let removedElements = false;
        for (const { target, addedNodes, removedNodes } of records) {
            // Native copy icons and the highlighter's spans are inside code.
            if (target.closest?.('code')) continue;
            if (!this.scanAllCode && !this.addedCodeRoots.has(target)) {
                for (const node of addedNodes) {
                    if (node.nodeType === 1) this.addedCodeRoots.add(node);
                }
            }
            // Status counters and ordinary text updates do not detach code.
            // Avoid walking every deferred block for these frequent mutations.
            if (!removedElements) for (const node of removedNodes) {
                if (node.nodeType === 1) { removedElements = true; break; }
            }
        }
        return removedElements;
    }

    releaseDetached(chatElement) {
        if (this.codeScanCursor && !chatElement?.contains(this.codeScanCursor.root)) this.codeScanCursor = null;
        for (const root of this.addedCodeRoots) if (!chatElement?.contains(root)) this.addedCodeRoots.delete(root);
    }

    scan(chatElement, deadline, defer) {
        if (this.scanAllCode) {
            this.scanAllCode = false;
            this.codeScanCursor = null;
            this.addedCodeRoots.clear();
            for (let node = chatElement?.lastElementChild; node; node = node.previousElementSibling) {
                this.addedCodeRoots.add(node);
            }
        }
        let visited = 0;
        while (this.codeScanCursor || this.addedCodeRoots.size) {
            if (performance.now() >= deadline || visited >= CODE_SCAN_BATCH_SIZE) return;
            if (!this.codeScanCursor) {
                const root = this.addedCodeRoots.values().next().value;
                this.addedCodeRoots.delete(root);
                if (!chatElement?.contains(root)) continue;
                // A single mutation batch can report both a panel and all of
                // its children. Let the queued ancestor cover the subtree once.
                let covered = false;
                for (let parent = root.parentElement; parent && parent !== chatElement; parent = parent.parentElement) {
                    if (this.addedCodeRoots.has(parent)) { covered = true; break; }
                }
                if (covered) continue;
                this.codeScanCursor = { root, next: root, walker: document.createTreeWalker(root, 1) };
            }
            const cursor = this.codeScanCursor;
            if (!chatElement?.contains(cursor.root)) { this.codeScanCursor = null; continue; }
            const node = cursor.next;
            visited++;
            this.addedCodeRoots.delete(node);
            if (node.localName === 'code' && node.matches(CODE_SELECTOR) && !node.dataset.claHighlighted) defer(node);
            cursor.next = cursor.walker.nextNode();
            if (!cursor.next) this.codeScanCursor = null;
        }
    }
}
