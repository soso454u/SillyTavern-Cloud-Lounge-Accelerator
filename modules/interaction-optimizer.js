import { PromptToggleAdapter } from '../adapters/prompt-toggle.js';
import { InteractionDiagnostics } from './interaction-diagnostics.js';
import { InteractionRecoveryGuard } from './interaction-recovery-guard.js';
import { InputRevealGuard, restoreNativeInputLayout } from './native-input.js';
import { MobileInteractionGuard } from './mobile-interaction-guard.js';
import { PresetDragGuard } from './preset-drag-guard.js';
import { TopDrawerSpeed } from './top-drawer-speed.js';

export class InteractionOptimizer {
    constructor({ isGenerating, eventSource, eventTypes, toggleDrawer, onStatus = null } = {}) {
        this.onStatus = onStatus;
        this.diagnostics = new InteractionDiagnostics({ eventSource, eventTypes });
        this.promptToggle = new PromptToggleAdapter({ isGenerating, eventSource, eventTypes });
        this.presetDragGuard = new PresetDragGuard();
        this.topDrawers = new TopDrawerSpeed({ toggleDrawer });
        this.mobileGuard = new MobileInteractionGuard({
            onRecovered: diagnostic => this.reportRecovery(diagnostic),
        });
        this.recoveryGuard = new InteractionRecoveryGuard({
            onRecovered: diagnostic => this.reportRecovery(diagnostic),
        });
        this.inputReveal = new InputRevealGuard();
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
        this.diagnostics.start();
        const presetDragGuardActive = this.presetDragGuard.start();
        const topDrawersActive = this.topDrawers.start();
        restoreNativeInputLayout();
        const [promptToggleActive, recoveryGuardActive, mobileGuardActive, inputRevealActive] = await Promise.all([
            this.promptToggle.start(),
            this.recoveryGuard.start(),
            this.mobileGuard.start(),
            this.inputReveal.start(),
        ]);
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

    stopFeatures() {
        this.diagnostics.stop();
        this.promptToggle.stop();
        this.presetDragGuard.stop();
        this.topDrawers.stop();
        this.recoveryGuard.stop();
        this.mobileGuard.stop();
        this.inputReveal.stop();
        restoreNativeInputLayout();
    }

    stop() {
        if (!this.started) return;
        this.started = false;
        this.stopFeatures();
        this.features = null;
        this.lastRecovery = null;
        this.recoveryCount = 0;
    }

    getDiagnosticSummary() {
        return this.diagnostics.getSummary();
    }

    getPreviousDiagnosticReport() {
        return this.diagnostics.getPreviousReport();
    }

    getDiagnosticReport() {
        return this.diagnostics.getReport();
    }
}
