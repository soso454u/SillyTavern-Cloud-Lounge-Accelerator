// Convenience tools have independent preferences and do not inherit the three
// performance switches. Serialize startup; disabling invalidates late imports.
export class MiniFeatures {
    constructor({ factories, regexUiAdapter, regions = null }) {
        Object.assign(this, { factories, regexUiAdapter, regions }); this.modules = {}; this.active = new Set(); this.configured = {}; this.queue = Promise.resolve(); this.generation = 0;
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
        const enabled = key => (key === 'generationSound'
            ? desired.generationSound === true || desired.generationNotification === true
            : desired[key] !== false) && (this.regions?.allows(key) ?? true);
        if (!previous || previous.regexCollections !== desired.regexCollections) this.regexUiAdapter.setCollectionsEnabled(desired.regexCollections !== false);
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
                    : key === 'transferTools' ? ['transferWandShortcut'] : [key];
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
                        try { await module.start(); }
                        catch (error) { this.stopModule(key); throw error; }
                    }
                    if (!current() && (this.stopped || (key === 'generationSound' ? !this.desired.generationSound && !this.desired.generationNotification : this.desired[key] === false) || this.regions?.allows(key) === false)) this.stopModule(key);
                });
            }
            if (!current()) return;
            const adapterEnabled = Boolean(desired.chatOptimization || desired.regexCollections !== false);
            if (this.adapterActive === adapterEnabled) return;
            await scheduleStart(async () => {
                if (!current()) return;
                this.adapterActive = adapterEnabled;
                if (adapterEnabled) await this.regexUiAdapter.start();
                else this.regexUiAdapter.stop();
                if (!current() && (this.stopped || (!this.desired.chatOptimization && this.desired.regexCollections === false))) { this.regexUiAdapter.stop(); this.adapterActive = false; }
            });
        };
        this.queue = this.queue.then(run, run);
        return this.queue;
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
        this.regexUiAdapter.stop(); this.adapterActive = false;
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
