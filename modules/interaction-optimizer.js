import { PromptToggleAdapter } from '../adapters/prompt-toggle.js';
import { InteractionRecoveryGuard } from './interaction-recovery-guard.js';
import { isIosWebKitTouch, restoreNativeInputLayout } from './native-input.js';
import { MobileInteractionGuard } from './mobile-interaction-guard.js';
import { PresetDragGuard } from './preset-drag-guard.js';
import { TopDrawerSpeed } from './top-drawer-speed.js';

export class InteractionOptimizer {
    constructor({ isGenerating, eventSource, eventTypes, toggleDrawer, onStatus = null } = {}) {
        this.onStatus = onStatus;
        this.diagnosticOptions = { eventSource, eventTypes };
        this.promptToggle = new PromptToggleAdapter({ isGenerating, eventSource, eventTypes });
        this.presetDragGuard = new PresetDragGuard();
        this.topDrawers = new TopDrawerSpeed({ toggleDrawer });
        this.mobileGuard = new MobileInteractionGuard({
            onRecovered: diagnostic => this.reportRecovery(diagnostic),
        });
        this.recoveryGuard = new InteractionRecoveryGuard({
            onRecovered: diagnostic => this.reportRecovery(diagnostic),
        });
        this.inputReveal = null;
        this.features = null;
        this.lastRecovery = null;
        this.recoveryCount = 0;
        this.started = false;
        this.generation = 0;
    }

    async start() {
        if (this.started) return;
        this.started = true;
        const generation = ++this.generation;
        void this.loadDiagnostics().then(diagnostics => {
            if (this.started && generation === this.generation) diagnostics.start();
        }).catch(error => console.debug('[CloudMoon · 云月 · 加速] 交互诊断加载失败', error));
        const start = async key => {
            try {
                if (key === 'inputReveal') {
                    if (!isIosWebKitTouch()) return false;
                    const { InputRevealGuard } = await import('./interaction-diagnostics.js');
                    if (!this.started || generation !== this.generation) return false;
                    this.inputReveal = new InputRevealGuard({ restoreLayout: restoreNativeInputLayout });
                }
                return await this[key].start();
            } catch (error) {
                if (this.started && generation === this.generation) await this.stopFeature(key);
                if (error?.name !== 'AbortError') console.warn('[CloudMoon] 交互功能启动失败', key, error);
                return false;
            }
        };
        const presetDrag = start('presetDragGuard');
        const topDrawers = start('topDrawers');
        restoreNativeInputLayout();
        const [presetDragGuardActive, topDrawersActive, promptToggleActive, recoveryGuardActive, mobileGuardActive, inputRevealActive] =
            await Promise.all([presetDrag, topDrawers, start('promptToggle'), start('recoveryGuard'), start('mobileGuard'), start('inputReveal')]);
        if (!this.started || generation !== this.generation) return;
        this.features = { topDrawersActive, promptToggleActive, presetDragGuardActive, recoveryGuardActive, mobileGuardActive, inputRevealActive };
        this.emitStatus();
    }

    reportRecovery(diagnostic = {}) {
        this.recoveryCount += 1;
        this.lastRecovery = {
            reason: diagnostic.reason || '交互阻塞',
            blocker: diagnostic.blocker || null,
        };
        this.emitStatus();
    }

    emitStatus() {
        if (!this.started) return;
        const {
            topDrawersActive,
            promptToggleActive,
            presetDragGuardActive,
            recoveryGuardActive,
            mobileGuardActive,
            inputRevealActive,
        } = this.features || {};
        const status = [
            topDrawersActive ? '顶栏即时开合' : null,
            promptToggleActive ? '预设即时切换' : null,
            presetDragGuardActive ? '预设防误拖' : null,
            recoveryGuardActive ? '全平台自愈' : null,
            mobileGuardActive ? '触控保护' : null,
            '原生输入布局',
            inputRevealActive ? 'iOS 输入显现' : null,
            this.lastRecovery
                ? `已恢复 ${this.lastRecovery.reason}${this.lastRecovery.blocker ? `（${this.lastRecovery.blocker}）` : ''} ×${this.recoveryCount}`
                : null,
        ].filter(Boolean).join(' · ');
        this.onStatus?.('interaction', status || '原生');
    }

    async stopFeature(key) {
        try { await this[key]?.stop(); }
        catch (error) { console.warn('[CloudMoon] 交互功能清理失败', key, error); }
    }

    stop() {
        if (!this.started) return;
        this.started = false;
        const pending = ['diagnostics', 'promptToggle', 'presetDragGuard', 'topDrawers', 'recoveryGuard', 'mobileGuard', 'inputReveal']
            .map(key => this.stopFeature(key));
        this.inputReveal = this.features = this.lastRecovery = null;
        this.recoveryCount = 0;
        restoreNativeInputLayout();
        return Promise.all(pending);
    }

    loadDiagnostics() {
        if (this.diagnostics) return Promise.resolve(this.diagnostics);
        return this.diagnosticLoad ??= import('./interaction-diagnostics.js').then(({ InteractionDiagnostics }) => {
            return this.diagnostics = new InteractionDiagnostics(this.diagnosticOptions);
        }).finally(() => { this.diagnosticLoad = null; });
    }

    getDiagnosticSummary() {
        return this.diagnostics?.getSummary();
    }

    getPreviousDiagnosticReport() {
        return this.diagnostics?.getPreviousReport() ?? null;
    }

    getDiagnosticReport() {
        return this.diagnostics?.getReport() ?? null;
    }
}
