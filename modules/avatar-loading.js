const CHARACTER = '.character_select > .avatar > img';
const PERSONA = '.avatar-container > .avatar > img';
const RECENT = '.recentChatList > .recentChat > .avatar > img';
const MARKER = 'data-cla-avatar-hints';
const HINTS = { loading: 'lazy', decoding: 'async', fetchpriority: 'low' };
const attributes = Object.entries(HINTS);

function applyHints(image, recent) {
    if (image.hasAttribute(MARKER)) return;
    const added = [];
    for (const [name, value] of attributes) {
        if (recent && name === 'loading') continue;
        const property = name === 'fetchpriority' ? 'fetchPriority' : name;
        if (image.hasAttribute(name) || !(property in image)) continue;
        image.setAttribute(name, value);
        added.push(name);
    }
    if (added.length) image.setAttribute(MARKER, added.join(' '));
}

function restore(image) {
    if (!image.hasAttribute(MARKER)) return;
    for (const name of image.getAttribute(MARKER).split(' ')) {
        if (image.getAttribute(name) === HINTS[name]) image.removeAttribute(name);
    }
    image.removeAttribute(MARKER);
}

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
    }

    start() {
        if (this.observer || !globalThis.MutationObserver) return;
        this.templates = document.querySelectorAll('#character_template ' + CHARACTER + ', #user_avatar_template ' + PERSONA);
        for (const image of this.templates) applyHints(image, false);
        this.roots = new Map();
        this.observer = new MutationObserver(records => this.collect(records));
        this.bind();
        if (this.changed) this.events.on(this.changed, this.bind);
    }

    collect(records) {
        let changed = false;
        for (const { target, addedNodes, removedNodes } of records) {
            if (target === this.chat) {
                changed ||= [...addedNodes, ...removedNodes].some(node => node.matches?.('.welcomePanel'));
                continue;
            }
            const root = target.closest('#rm_print_characters_block, #user_avatar_block, .welcomePanel');
            const selector = this.roots.get(root);
            if (!selector) continue;
            for (const node of removedNodes) visit(node, '[' + MARKER + ']', restore);
            for (const node of addedNodes) visit(node, selector, image => applyHints(image, selector === RECENT));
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
        this.observer.disconnect();
        for (const root of this.roots.keys()) if (!next.has(root)) visit(root, '[' + MARKER + ']', restore);
        for (const [root, selector] of next) {
            if (!this.roots.has(root)) visit(root, selector, image => applyHints(image, selector === RECENT));
            this.observer.observe(root, { childList: true, subtree: true });
        }
        this.roots = next;
        this.chat = chat;
        if (chat) this.observer.observe(chat, { childList: true });
    }

    stop() {
        if (!this.observer) return;
        if (this.changed) this.events.removeListener(this.changed, this.bind);
        this.observer.disconnect();
        for (const image of this.templates) restore(image);
        for (const root of this.roots.keys()) visit(root, '[' + MARKER + ']', restore);
        this.templates = this.roots = this.chat = this.observer = null;
    }
}
