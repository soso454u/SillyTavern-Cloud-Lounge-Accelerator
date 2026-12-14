// Convenience tools have independent preferences and do not inherit the three
// performance switches. Serialize startup; disabling invalidates late imports.
export class MiniFeatures {
    constructor({ factories, regions = null }) {
        Object.assign(this, { factories, regions }); this.modules = {}; this.active = new Set(); this.configured = {}; this.queue = Promise.resolve(); this.generation = 0;
        if (regions) regions.onChange = () => { void this.apply(this.desired, this.startOptions).catch(error => {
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
                const dependencies = key === 'generationSound'
                    ? ['generationSound', 'generationNotification', 'generationSoundPreset', 'generationSoundVolume']
                    : key === 'emptyReplyRetry' ? ['emptyReplyRetry', 'emptyReplyRetryCount', 'retryMin', 'retryTail']
                        : key === 'transferTools' ? ['transferWandShortcut']
                        : key === 'regexUiAdapter' ? ['regexCollections'] : [key];
                const configured = this.configured[key];
                const needsConfigure = !configured || dependencies.some(name => configured[name] !== desired[name]);
                if (this.active.has(key) && !needsConfigure) continue;
                await scheduleStart(async () => {
                    if (!current()) return;
                    // A dynamic import cannot be unloaded, but an obsolete
                    // factory must never install/start an instance after stop.
                    let module = this.modules[key];
                    if (!module) {
                        module = await create();
                        if (!current() || !enabled(key)) { module.stop(); return; }
                        this.modules[key] = module;
                    }
                    if (needsConfigure) { module.configure?.(desired); this.configured[key] = Object.fromEntries(dependencies.map(name => [name, desired[name]])); }
                    if (!this.active.has(key)) {
                        this.active.add(key);
                        try {
                            const started = await module.start();
                            if (started === false) this.stopModule(key);
                        }
                        catch (error) { this.stopModule(key); throw error; }
                    }
                    if (!current() && (this.stopped || !this.isEnabled(key, this.desired))) this.stopModule(key);
                });
            }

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
        this.modules[key]?.stop();
        delete this.configured[key];
    }
    stop() {
        this.stopped = true; this.generation++;
        this.regions?.stop();
        for (const key of Object.keys(this.factories).reverse()) this.stopModule(key);
        this.configured = {}; this.desired = null; this.startOptions = null;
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
