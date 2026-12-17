const CONFIG_KEYS = {
    generationSound: ['generationSound', 'generationNotification', 'generationSoundPreset', 'generationSoundVolume'],
    emptyReplyRetry: ['emptyReplyRetry', 'emptyReplyRetryCount', 'retryMin', 'retryTail'],
    transferTools: ['transferWandShortcut'],
    regexUiAdapter: ['regexCollections'],
};

// Convenience tools have independent preferences and do not inherit the three
// performance switches. Serialize startup; disabling invalidates late imports.
export class MiniFeatures {
    constructor({ factories, regions = null, onError = (key, error) => console.warn('[CloudMoon]', key, error) }) {
        this.onError = onError;
        this.pendingStops = new Map();
        Object.assign(this, { factories, regions }); this.modules = {}; this.active = new Set(); this.configured = {}; this.queue = Promise.resolve(); this.generation = 0;
        if (regions) regions.onChange = () => { if (!this.stopped && this.desired) void this.apply(this.desired, this.startOptions).catch(error => {
            if (error?.name !== 'AbortError') console.debug('[CloudMoon · 云月 · 加速] 按需功能启动失败', error);
        }); };
    }
    apply(settings, { scheduleStart = this.startOptions?.scheduleStart ?? (callback => callback()) } = {}) {
        const previous = this.desired;
        if (previous && (previous.presetEntryActions !== settings.presetEntryActions || previous.presetTokenPreview !== settings.presetTokenPreview)) {
            this.stopModule('presetTokenPreview'); this.stopModule('presetEntryActions');
        }
        const desired = this.desired = { ...settings }, generation = ++this.generation;
        this.stopped = false;
        this.startOptions = { scheduleStart };
        this.regions?.configure(desired);
        const enabled = key => this.isEnabled(key, desired);
        for (const key of Object.keys(this.modules)) {
            if (!enabled(key)) this.stopModule(key);
        }
        const current = () => !this.stopped && this.generation === generation;
        const run = async () => {
            if (!current()) return;
            for (const [key, create] of Object.entries(this.factories)) {
                if (!current()) return;
                if (!enabled(key)) continue;
                const dependencies = CONFIG_KEYS[key] ?? [key];
                const configured = this.configured[key];
                const changed = !configured || dependencies.some(name => configured[name] !== desired[name]);
                if (this.active.has(key) && !changed) continue;
                try {
                    if (this.pendingStops.has(key)) await this.pendingStops.get(key);
                    if (!current()) return;
                    await scheduleStart(async () => {
                        if (!current()) return;
                        let module = this.modules[key];
                        if (!module) {
                            module = await create();
                            if (!current() || !enabled(key)) { await module.stop(); return; }
                            this.modules[key] = module;
                        }
                        // Register before configure/start so partial installation is reversible.
                        const starting = !this.active.has(key);
                        this.active.add(key);
                        if (changed) {
                            const result = module.configure?.(desired);
                            if (result?.then) await result;
                            if (!current()) {
                                if (starting) this.stopModule(key);
                                return;
                            }
                            this.configured[key] = Object.fromEntries(dependencies.map(name => [name, desired[name]]));
                        }
                        if (starting && await module.start() === false) this.stopModule(key);
                    });
                } catch (error) {
                    this.stopModule(key);
                    if (error?.name !== 'AbortError') this.onError(key, error);
                }
            }
            await Promise.all(this.pendingStops.values());
        };
        this.queue = this.queue.then(run, run);
        return this.queue;
    }
    isEnabled(key, settings) {
        if (this.regions?.allows(key) === false) return false;
        if (key === 'generationSound') return settings.generationSound === true || settings.generationNotification === true;
        if (key === 'emptyReplyRetry') return settings.emptyReplyRetry === true;
        if (key === 'chatGuard') return settings.chatGuard === true;
        if (key === 'regexUiAdapter') return Boolean(settings.chatOptimization || settings.regexCollections !== false);
        return settings[key] !== false;
    }
    stopModule(key) {
        if (!this.active.delete(key)) return;
        delete this.configured[key];
        this.trackStop(key, this.modules[key]);
    }
    trackStop(key, module) {
        try {
            const result = module.stop();
            if (!result?.then) return;
            const pending = Promise.resolve(result)
                .catch(error => this.onError(key, error))
                .finally(() => this.pendingStops.delete(key));
            this.pendingStops.set(key, pending);
        } catch (error) { this.onError(key, error); }
    }
    stop() {
        if (!this.stopped) {
            this.stopped = true;
            this.generation++;
            if (this.regions) this.trackStop('regions', this.regions);
            for (const key of Object.keys(this.factories).reverse()) this.stopModule(key);
            this.configured = {}; this.desired = null; this.startOptions = null;
        }
        // Wait for real writes, never for an unresolved import or a cancelled start.
        return Promise.all(this.pendingStops.values());
    }

    getLifecycleDiagnostics() {
        return {
            stopped: Boolean(this.stopped),
            instantiated: Object.keys(this.modules),
            active: [...this.active],
            regions: this.regions?.getDiagnostics() ?? null,
        };
    }
}
