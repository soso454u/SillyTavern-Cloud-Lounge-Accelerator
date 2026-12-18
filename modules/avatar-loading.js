import { avatarHints } from '../client-core.js';
const { CHARACTER, PERSONA, applyHints, restore, hintTemplates } = avatarHints;

const RECENT = '.recentChatList > .recentChat > .avatar > img';

function visit(root, selector, callback) {
    if (root.nodeType !== 1) return;
    if (root.matches(selector)) callback(root);
    for (const match of root.querySelectorAll(selector)) callback(match);
}

export class AvatarLoading {
    constructor({ eventSource, eventTypes }) {
        this.events = eventSource;
        this.changed = eventTypes.CHAT_CHANGED;
        this.bind = this.bind.bind(this);
        this.onSettled = event => this.unwatch(event.target);
        this.restore = image => {
            this.unwatch(image);
            restore(image);
        };
    }

    start() {
        if (this.observer || !globalThis.MutationObserver) return;
        this.templates = hintTemplates(document);
        this.roots = new Map();
        this.waiting = new Set();
        this.lowered = new WeakSet();
        if (globalThis.IntersectionObserver && 'fetchPriority' in (globalThis.HTMLImageElement?.prototype ?? {})) {
            this.visibility = new IntersectionObserver((entries, observer) => {
                if (observer !== this.visibility) return;
                for (const { target, isIntersecting } of entries) {
                    if (!this.waiting.has(target)) continue;
                    if (target.complete) this.unwatch(target);
                    else if (isIntersecting) this.restorePriority(target);
                    else if (!target.hasAttribute('fetchpriority')) {
                        target.setAttribute('fetchpriority', 'low');
                        this.lowered.add(target);
                    }
                }
            }, { rootMargin: '300px' });
        }
        this.observer = new MutationObserver(records => this.collect(records));
        this.bind();
        if (this.changed) this.events.on(this.changed, this.bind);
    }

    watch(image, recent) {
        applyHints(image, recent);
        if (!this.visibility || image.complete || image.loading === 'eager'
            || image.hasAttribute('fetchpriority') || this.waiting.has(image)) return;
        this.waiting.add(image);
        this.visibility.observe(image);
    }

    restorePriority(image) {
        if (this.lowered.delete(image) && image.getAttribute('fetchpriority') === 'low') {
            image.removeAttribute('fetchpriority');
        }
    }

    unwatch(image) {
        if (!this.waiting.delete(image)) return;
        this.visibility.unobserve(image);
        this.restorePriority(image);
    }

    releaseRoot(root) {
        root.removeEventListener('load', this.onSettled, true);
        root.removeEventListener('error', this.onSettled, true);
        visit(root, 'img', this.restore);
    }

    disconnect() {
        for (const { target, removedNodes } of this.observer.takeRecords()) {
            if (target === this.chat) continue;
            for (const node of removedNodes) visit(node, 'img', this.restore);
        }
        this.observer.disconnect();
    }

    collect(records) {
        let changed = false;
        for (const { target, addedNodes, removedNodes } of records) {
            if (target === this.chat) {
                changed ||= [...addedNodes, ...removedNodes].some(node => node.matches?.('.welcomePanel'));
                continue;
            }
            for (const node of removedNodes) visit(node, 'img', this.restore);
            const root = target.closest('#rm_print_characters_block, #user_avatar_block, .welcomePanel');
            const selector = this.roots.get(root);
            if (!selector) continue;
            for (const node of addedNodes) visit(node, selector, image => this.watch(image, selector === RECENT));
        }
        if (changed) this.bind();
    }

    bind() {
        const chat = document.getElementById('chat');
        const next = new Map();
        const add = (root, selector) => { if (root) next.set(root, selector); };
        add(document.getElementById('rm_print_characters_block'), CHARACTER);
        add(document.getElementById('user_avatar_block'), PERSONA);
        add(chat?.querySelector(':scope > .welcomePanel'), RECENT);
        if (this.chat === chat && next.size === this.roots.size && [...next.keys()].every(root => this.roots.has(root))) return;
        this.disconnect();
        for (const root of this.roots.keys()) if (!next.has(root)) this.releaseRoot(root);
        for (const [root, selector] of next) {
            if (!this.roots.has(root)) {
                if (this.visibility) {
                    root.addEventListener('load', this.onSettled, true);
                    root.addEventListener('error', this.onSettled, true);
                }
                visit(root, selector, image => this.watch(image, selector === RECENT));
            }
            this.observer.observe(root, { childList: true, subtree: true });
        }
        this.roots = next;
        this.chat = chat;
        if (chat) this.observer.observe(chat, { childList: true });
    }

    stop() {
        if (!this.observer) return;
        if (this.changed) this.events.removeListener(this.changed, this.bind);
        this.disconnect();
        for (const image of this.templates) restore(image);
        for (const root of this.roots.keys()) this.releaseRoot(root);
        for (const image of this.waiting) this.restore(image);
        this.visibility?.disconnect();
        this.visibility = this.waiting = this.lowered = null;
        this.templates = this.roots = this.chat = this.observer = null;
    }
}
