import { SentPromptTotal } from './sent-prompt-total.js';
import { presetPanelHidden } from '../adapters/preset-panel.js';
import { hookPresetMethod } from './preset-method-hooks.js';
import { PresetRowIndex } from './preset-row-index.js';

// Preview the edited prompt using the native asynchronous model tokenizer.
// Row previews fill only native placeholders and never replace native counts.
const NATIVE_CONTEXT_IDS = new Set([
    'chatHistory', 'dialogueExamples', 'worldInfoBefore', 'worldInfoAfter',
    'charDescription', 'charPersonality', 'scenario', 'personaDescription',
]);
const RAW_TOKENS = 'data-cla-preset-raw-tokens';
const MAX_CACHED_PROMPT_CHARS = 8192;
const weak = value => value ? new WeakRef(value) : null;

function canPreview(prompt) {
    return Boolean(prompt?.identifier && !prompt.marker && !NATIVE_CONTEXT_IDS.has(prompt.identifier));
}
export class PresetTokenPreview {
    constructor({ documentRef = globalThis.document, delay = 300, sentOptions, getRows, loadApi = async () => {
        const [openai, tokenizer] = await Promise.all([import('../../../../openai.js'), import('../../../../tokenizers.js')]);
        return { manager: openai.promptManager, count: tokenizer.countTokensOpenAIAsync, tokenizerModel: tokenizer.getTokenizerModel,
            model: () => JSON.stringify([tokenizer.getTokenizerModel?.(), openai.getChatCompletionModel?.(), openai.oai_settings?.chat_completion_source]) };
    } } = {}) {
        Object.assign(this, { document: documentRef, delay, loadApi, sentOptions, getRows });
        this.started = false; this.generation = 0; this.revision = 0;
        this.tracked = new WeakMap(); this.cache = new Map(); this.wrappers = []; this.previewCells = new Set();
        this.onInput = ({ target, isComposing }) => {
            if (isComposing || !this.isField(target)) return;
            this.schedule(!!this.draft && (target === this.field('prompt') || target === this.field('role')));
        };
    }

    async start() {
        if (this.started) return false;
        const generation = ++this.generation;
        try {
            const api = await this.loadApi();
            if (generation !== this.generation) return false;
            const manager = api.manager;
            if (!manager || typeof api.count !== 'function'
                || !['loadPromptIntoEditForm', 'clearEditForm', 'renderPromptManagerListItems'].every(key => typeof manager[key] === 'function')) return false;
            Object.assign(this, { manager, count: api.count, model: api.model || (() => '') });
            this.started = true;
            this.wrap('loadPromptIntoEditForm', (original, args) => {
                const result = original(...args);
                const prompt = args[0];
                this.draft = canPreview(prompt) && !this.field('prompt')?.disabled
                    ? { id: prompt.identifier, scope: this.scope() } : null;
                this.badge?.remove();
                this.badge = null;
                if (this.draft) {
                    this.track(this.draft.id);
                    this.ensureBadge();
                    if (this.badge) this.badge.textContent = '草稿：计数中…';
                }
                this.schedule();
                return result;
            });
            this.wrap('clearEditForm', (original, args) => {
                const draft = this.draft;
                const scope = this.scope();
                // The insert/copy tool saves a new prompt by appending it in
                // a replacement array. A preset switch must not inherit IDs.
                if (draft?.scope && scope?.length === draft.scope.length + 1
                    && draft.scope.every((prompt, index) => scope[index] === prompt)
                    && scope.at(-1)?.identifier === draft.id && canPreview(scope.at(-1))) {
                    this.track(draft.id);
                }
                this.draft = null; this.badge?.remove(); this.badge = null;
                const result = original(...args);
                this.schedule(); return result;
            });
            if (this.sentOptions) {
                this.sent = new SentPromptTotal({ ...this.sentOptions, manager, model: this.model, tokenizerModel: api.tokenizerModel });
                this.sent.start();
            }
            this.wrap('renderPromptManagerListItems', async (original, args) => {
                const result = await original(...args);
                if (this.started && this.generation === generation) {
                    this.sent?.render();
                    this.schedule();
                }
                return result;
            });
            for (const type of ['input', 'change', 'compositionend']) this.document.addEventListener(type, this.onInput);
            return true;
        } catch (error) {
            console.debug('[CloudMoon · 云月 · 加速] 预设实时 token 不可用', error);
            this.stop(); return false;
        }
    }

    wrap(key, handler) {
        const generation = this.generation;
        this.wrappers.push(hookPresetMethod(this.manager, key, (original, args) =>
            this.started && this.generation === generation ? handler(original, args) : original(...args)));
    }

    scope() { return this.manager?.serviceSettings?.prompts; }
    track(id) {
        const scope = this.scope();
        if (!scope || !id) return;
        if (!this.tracked.has(scope)) this.tracked.set(scope, new Set());
        this.tracked.get(scope).add(id);
    }
    isField(target) {
        const prefix = this.manager?.configuration?.prefix;
        return target?.id?.startsWith(`${prefix}prompt_manager_popup_entry_form_`)
            || ['openai_model', 'chat_completion_source', 'custom_model_id'].includes(target?.id)
            || /^model_.+_select$/.test(target?.id || '');
    }
    field(name) { return this.document.getElementById(`${this.manager.configuration.prefix}prompt_manager_popup_entry_form_${name}`); }

    ensureBadge() {
        const field = this.field('prompt');
        if (!this.badge?.isConnected && field) {
            this.badge = this.document.createElement('small');
            this.badge.className = 'cla-preset-token-preview';
            this.badge.setAttribute('role', 'status'); this.badge.setAttribute('aria-live', 'polite');
            field.after(this.badge);
        }
    }

    schedule(draftOnly = false) {
        this.revision++;
        if (this.draft && this.draft.scope !== this.scope()) {
            this.draft = null; this.badge?.remove(); this.badge = null;
        }
        // Edits cannot supersede a pending list rebuild, model change or an
        // interrupted full pass. Once settled, only the open draft changed.
        this.draftOnly = draftOnly && !!this.draft && !this.running && (this.timer == null || this.draftOnly);
        clearTimeout(this.timer);
        this.timer = null;
        // The native container can be replaced before a debounced preview
        // runs. Release removed cells even when the drawer stays closed.
        for (const cell of this.previewCells) if (!cell.isConnected) this.previewCells.delete(cell);
        if (!this.draft && presetPanelHidden(this.manager, this.document)) return;
        if (this.started && (this.draft || this.tracked.get(this.scope())?.size
            || this.previewCells.size || this.sent?.snapshot)) {
            this.timer = setTimeout(() => { this.timer = null; void this.refresh(this.draftOnly); }, this.delay);
        }
    }

    async refresh(draftOnly = false) {
        if (!this.started) return;
        if (!this.draft && presetPanelHidden(this.manager, this.document)) return;
        this.sent?.render();
        // At most one tokenizer request is in flight. New input supersedes it.
        if (this.running) { this.queued = true; return; }
        this.running = true;
        // Share lookups inside this refresh only. Closing a drawer must not
        // leave the preview holding a list tree until the next render.
        const rows = new PresetRowIndex();
        // A slow tokenizer must not retain a replaced preset's complete array.
        const generation = this.generation, revision = this.revision, scope = weak(this.scope()), model = this.model();
        if (this.cacheScope?.deref() !== scope?.deref() || this.cacheModel !== model) {
            draftOnly = false;
            this.cache.clear();
            this.cacheScope = scope;
            this.cacheModel = model;
        }
        const sameContext = () => this.started && this.generation === generation
            && this.scope() === scope?.deref() && this.model() === model
            && (this.draft || !presetPanelHidden(this.manager, this.document));
        const valid = () => this.revision === revision && sameContext();
        try {
            for (const cell of this.previewCells) {
                if (!cell.isConnected || cell.getAttribute('data-pm-tokens') !== '-') {
                    cell.removeAttribute(RAW_TOKENS);
                    this.previewCells.delete(cell);
                }
            }
            const draftId = this.draft?.scope === scope?.deref() ? this.draft?.id : null;
            const ids = new Set(draftId ? [draftId] : []);
            if (!draftOnly || !draftId) {
                for (const id of this.tracked.get(scope?.deref()) || []) ids.add(id);
            }
            for (const id of ids) {
                if (!valid()) break;
                const draft = draftId === id && this.field('save')?.dataset.pmPrompt === id && !this.field('prompt')?.disabled;
                let cell = this.rowPlaceholder(id, rows);
                if (!draft && !cell) continue;
                const prompt = this.manager.getPromptById(id);
                if (prompt ? !canPreview(prompt) : !draft) continue;
                const content = draft ? this.field('prompt')?.value ?? '' : prompt.content ?? '';
                const role = draft ? this.field('role')?.value || 'system' : prompt.role || 'system';
                // Macro expansion can execute setvar/custom macros. Count raw
                // editor text only; never run prompt macros just for a preview.
                const prepared = { role, content };
                const key = typeof content === 'string' && content.length <= MAX_CACHED_PROMPT_CHARS
                    ? JSON.stringify(role) + content : null;
                let count = key === null ? undefined : this.cache.get(key);
                if (count === undefined) {
                    count = content ? await this.count(prepared) : 0;
                    // The native list may have been rebuilt while counting.
                    if (content && valid()) cell = this.rowPlaceholder(id, rows);
                    if (!Number.isFinite(count) || count < 0) throw new Error('token count unavailable');
                    // A redraw may supersede the paint, but the exact same
                    // model, role and text can still use the completed count.
                    if (key !== null && sameContext()) {
                        this.cache.set(key, count);
                        if (this.cache.size > 64) this.cache.delete(this.cache.keys().next().value);
                    }
                }
                if (!valid()) break;
                if (cell) {
                    const value = String(count);
                    if (cell.getAttribute(RAW_TOKENS) !== value) cell.setAttribute(RAW_TOKENS, value);
                    this.previewCells.add(cell);
                }
                if (draft) {
                    this.ensureBadge();
                    const label = `草稿：${count} tokens`;
                    if (this.badge && this.badge.textContent !== label) this.badge.textContent = label;
                }
            }
        } catch {
            if (valid() && this.badge) this.badge.textContent = 'token 计数暂不可用';
        } finally {
            this.running = false;
            if (this.queued && this.started) { this.queued = false; this.schedule(); }
        }
    }

    rowPlaceholder(id, rows = new PresetRowIndex()) {
        const row = (this.getRows?.() || rows.get(this.manager.listElement)).get(id);
        const cell = row?.querySelector(':scope > .prompt_manager_prompt_tokens');
        if (cell?.getAttribute('data-pm-tokens') !== '-' || row.classList.contains(`${this.manager.configuration.prefix}prompt_manager_marker`)) return null;
        return row.querySelector('.prompt-manager-edit-action') ? cell : null;
    }

    stop() {
        this.started = false; this.generation++; this.revision++;
        this.sent?.stop(); this.sent = null;
        clearTimeout(this.timer); this.timer = null; this.queued = false;
        for (const type of ['input', 'change', 'compositionend']) this.document?.removeEventListener(type, this.onInput);
        for (const release of this.wrappers.reverse()) release();
        this.wrappers = [];
        this.badge?.remove(); this.badge = null; this.draft = null;
        for (const cell of this.previewCells) cell.removeAttribute(RAW_TOKENS);
        this.previewCells.clear(); this.cache.clear(); this.tracked = new WeakMap();
        this.cacheScope = this.cacheModel = null;
    }
}
