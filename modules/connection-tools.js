const loadOpenAI = () => import('../../../../openai.js');
const loadSecrets = () => import('../../../../secrets.js');

// Use the native binding preference. No secret values, preset edits or global
// function/fetch replacement are needed to keep ordinary presets independent.
export class PresetConnectionSeparation {
    constructor({ documentRef = globalThis.document, loadApi = loadOpenAI } = {}) {
        Object.assign(this, { document: documentRef, loadApi });
        this.generation = 0;
    }
    async start() {
        if (this.started) return;
        const generation = ++this.generation;
        let api;
        try { api = await this.loadApi(); } catch { return; }
        const settings = api.oai_settings;
        if (generation !== this.generation) return;
        const control = this.document.getElementById('bind_preset_to_connection');
        if (typeof settings?.bind_preset_to_connection !== 'boolean' || !control) return;
        this.started = true;
        this.previous = settings.bind_preset_to_connection;
        this.settings = settings;
        this.set(false);
    }
    set(value) {
        const control = this.document.getElementById('bind_preset_to_connection');
        if (!control || this.settings.bind_preset_to_connection === value) return;
        control.checked = value;
        // Native handler updates settings and uses the native settings saver.
        control.dispatchEvent(new this.document.defaultView.Event('input', { bubbles: true }));
    }
    stop() {
        ++this.generation;
        if (this.started && this.settings.bind_preset_to_connection === false) this.set(this.previous);
        this.started = false;
        this.settings = this.previous = null;
    }
}

const CACHE_TTL = 5 * 60 * 1000;
const MAX_ENTRIES = 4;
const MAX_BYTES = 128 * 1024;

// Cache only the native Custom model selector, keyed by an opaque digest of
// endpoint + active secret ID + custom headers. Never fetch/read secret values,
// suppress a native connection request or call a cached list a fresh response.
export class ModelListPreview {
    constructor({ documentRef = globalThis.document, scriptApi = {},
        loadApi = () => Promise.all([loadOpenAI(), loadSecrets()]),
        digest = async value => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value))), byte => byte.toString(16).padStart(2, '0')).join(''),
        now = () => Date.now(),
    } = {}) {
        Object.assign(this, { document: documentRef, scriptApi, loadApi, digest, now });
        this.cache = new Map();
        this.generation = 0;
        this.listeners = [];
        this.onVisibility = () => {
            if (this.document.hidden) { ++this.revision; this.observer?.disconnect(); }
            else { this.observe(); void this.update(); }
        };
        this.onInput = event => {
            if (event.target?.matches?.('#custom_api_url_text, #chat_completion_source, #custom_include_headers')) {
                ++this.revision; this.previewScope = null; this.note?.remove(); this.note = null;
            }
        };
    }
    async start() {
        if (this.started) return;
        const generation = ++this.generation;
        let apis;
        try { apis = await this.loadApi(); } catch { return; }
        const [openai, secrets] = apis;
        if (generation !== this.generation) return;
        const select = this.document.getElementById('model_custom_select');
        const button = this.document.getElementById('api_button_openai');
        if (!select || !button || !openai.oai_settings || typeof secrets.resolveSecretKey !== 'function') return;
        Object.assign(this, { settings: openai.oai_settings, secrets, select, button, started: true, revision: 0 });
        this.observer = new this.document.defaultView.MutationObserver(records => {
            const nativeList = records.some(record => record.target === this.select);
            void this.update(nativeList);
        });
        this.document.addEventListener('visibilitychange', this.onVisibility);
        this.document.addEventListener('input', this.onInput);
        this.document.addEventListener('change', this.onInput);
        const types = this.scriptApi.event_types || {};
        for (const name of ['SECRET_ROTATED', 'SECRET_WRITTEN', 'SECRET_DELETED']) {
            if (!types[name]) continue;
            const callback = () => {
                if (name !== 'SECRET_ROTATED') this.cache.clear();
                this.receivedScope = null;
                void this.update();
            };
            this.scriptApi.eventSource?.on(types[name], callback);
            this.listeners.push([types[name], callback]);
        }
        this.observe();
        await this.update(true);
    }
    observe() {
        if (!this.started || this.document.hidden) return;
        this.observer.observe(this.select, { childList: true });
        this.observer.observe(this.button, { attributes: true, attributeFilter: ['disabled', 'class'] });
    }
    scope() {
        const settings = this.settings;
        if (!settings || settings.chat_completion_source !== 'custom') return null;
        const key = this.secrets.resolveSecretKey();
        const state = this.secrets.secret_state?.[key];
        const id = Array.isArray(state) ? state.find(item => item.active)?.id : null;
        // Older secret state contains only booleans, so identity cannot safely
        // be separated there. Keep the native list without caching it.
        if (!id || !settings.custom_url) return null;
        return JSON.stringify([settings.chat_completion_source, settings.custom_url, key, id, settings.custom_include_headers || '']);
    }
    async update(nativeList = false) {
        if (!this.started || this.document.hidden) return;
        const revision = ++this.revision, generation = this.generation, identity = this.scope();
        if (!identity) { this.note?.remove(); this.note = null; return; }
        let scope;
        try { scope = await this.digest(identity); } catch { return; }
        if (!this.started || generation !== this.generation || revision !== this.revision || identity !== this.scope() || this.document.hidden) return;
        if (this.previewScope && this.previewScope !== scope && !nativeList) {
            this.select.replaceChildren(); this.observer.takeRecords(); this.previewScope = null;
        }
        const options = Array.from(this.select.options);
        if (nativeList && options.length) this.receivedScope = !this.requestScope || this.requestScope === scope ? scope : null;
        if (options.length && (!this.previewScope || nativeList)) {
            this.previewScope = null;
            this.note?.remove(); this.note = null;
            // Entries from a request spanning a scope change are not reusable.
            if (!this.button.disabled && this.receivedScope === scope) {
                this.cache.delete(scope);
                this.remember(scope, options);
            }
            return;
        }
        if (options.length && this.previewScope === scope) return;
        if (this.requestScope !== scope) this.requestScope = scope;
        this.prune();
        const cached = this.cache.get(scope);
        if (cached && !options.length) {
            const fragment = this.document.createDocumentFragment();
            for (const { value, text } of cached.options) {
                const option = this.document.createElement('option');
                option.value = value; option.textContent = text;
                option.selected = value === this.settings.custom_model;
                fragment.append(option);
            }
            this.select.replaceChildren(fragment);
            this.observer.takeRecords();
            this.previewScope = scope;
        }
        if (!this.note) {
            this.note = this.document.createElement('small');
            this.note.className = 'cla-model-list-status';
            this.note.setAttribute('role', 'status');
            this.select.after(this.note);
        }
        this.note.textContent = cached ? '显示此密钥最近的模型列表，连接后以最新结果为准。' : '正在获取此密钥的可用模型；可直接使用上方已填写的模型名。';
    }
    remember(scope, options) {
        if (options.length > 1000 || options.some(option => option.value.length > 512 || option.text.length > 512)) return;
        const values = options.map(option => ({ value: option.value, text: option.text }));
        const bytes = new TextEncoder().encode(JSON.stringify(values)).byteLength;
        if (bytes > MAX_BYTES || !values.some(option => option.value)) return;
        this.cache.delete(scope);
        this.cache.set(scope, { options: values, bytes, at: this.now() });
        this.prune();
    }
    prune() {
        let bytes = 0;
        for (const [key, value] of this.cache) {
            if (this.now() - value.at > CACHE_TTL) this.cache.delete(key);
            else bytes += value.bytes;
        }
        while (this.cache.size > MAX_ENTRIES || bytes > MAX_BYTES) {
            const key = this.cache.keys().next().value;
            bytes -= this.cache.get(key).bytes; this.cache.delete(key);
        }
    }
    stop() {
        this.started = false; ++this.generation; ++this.revision;
        this.observer?.disconnect();
        this.document.removeEventListener('visibilitychange', this.onVisibility);
        this.document.removeEventListener('input', this.onInput);
        this.document.removeEventListener('change', this.onInput);
        for (const [type, callback] of this.listeners) this.scriptApi.eventSource?.removeListener(type, callback);
        this.listeners = [];
        // Cached options already displayed remain ordinary native options;
        // stopping must not empty a selector during a native request.
        this.note?.remove(); this.cache.clear();
        this.note = this.select = this.button = this.settings = this.secrets = this.observer = null;
        this.previewScope = this.requestScope = this.receivedScope = null;
    }
}
