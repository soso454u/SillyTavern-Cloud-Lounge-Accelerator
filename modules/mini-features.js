// Convenience tools have independent preferences and do not inherit the three
// performance switches. Serialize startup; disabling invalidates late imports.
export class MiniFeatures {
    constructor({ factories, regexUiAdapter, regions = null }) {
        Object.assign(this, { factories, regexUiAdapter, regions }); this.modules = {}; this.queue = Promise.resolve(); this.generation = 0;
        if (regions) regions.onChange = () => { void this.apply(this.desired, this.startOptions).catch(error => {
            if (error?.name !== 'AbortError') console.debug('[Cloud Lounge Accelerator] 按需功能启动失败', error);
        }); };
    }
    apply(settings, { scheduleStart = callback => callback() } = {}) {
        const previous = this.desired;
        if (previous && (previous.presetEntryActions !== settings.presetEntryActions || previous.presetTokenPreview !== settings.presetTokenPreview)) {
            this.modules.presetTokenPreview?.stop(); this.modules.presetEntryActions?.stop();
        }
        const desired = this.desired = { ...settings }, generation = ++this.generation;
        this.stopped = false;
        this.startOptions = { scheduleStart };
        this.regions?.configure(desired);
        const enabled = key => desired[key] !== false && (this.regions?.allows(key) ?? true);
        this.regexUiAdapter.setCollectionsEnabled(desired.regexCollections !== false);
        for (const [key, module] of Object.entries(this.modules)) {
            if (!enabled(key)) module.stop();
        }
        const current = () => !this.stopped && this.generation === generation;
        const run = async () => {
            if (!current()) return;
            for (const [key, create] of Object.entries(this.factories)) {
                if (!current()) return;
                if (!enabled(key)) continue;
                await scheduleStart(async () => {
                    if (!current()) return;
                    // A dynamic import cannot be unloaded, but an obsolete
                    // factory must never install/start an instance after stop.
                    let module = this.modules[key];
                    if (!module) {
                        module = await create();
                        if (!current() || !enabled(key)) return;
                        this.modules[key] = module;
                    }
                    module.configure?.(desired);
                    await module.start();
                    if (!current() && (this.stopped || this.desired[key] === false || this.regions?.allows(key) === false)) module.stop();
                });
            }
            if (!current()) return;
            await scheduleStart(async () => {
                if (!current()) return;
                if (desired.chatOptimization || desired.regexCollections !== false) await this.regexUiAdapter.start();
                else this.regexUiAdapter.stop();
                if (!current() && (this.stopped || (!this.desired.chatOptimization && this.desired.regexCollections === false))) this.regexUiAdapter.stop();
            });
        };
        this.queue = this.queue.then(run, run);
        return this.queue;
    }
    stop() {
        this.stopped = true; this.generation++;
        this.regions?.stop();
        for (const key of Object.keys(this.factories).reverse()) this.modules[key]?.stop();
        this.regexUiAdapter.stop();
    }

    getLifecycleDiagnostics() {
        return {
            stopped: Boolean(this.stopped),
            instantiated: Object.keys(this.modules),
            regions: this.regions?.getDiagnostics() ?? null,
        };
    }
}
