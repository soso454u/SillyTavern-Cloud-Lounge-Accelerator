import { normalizeEmptyReplyRetryCount } from '../client-core.js';

export async function openEmptyReplySettings(settings, onSettingChange, scope) {
    if (scope?.signal.aborted) return;
    const { Popup, POPUP_TYPE } = await import('../../../../popup.js');
    if (scope?.signal.aborted) return;
    const body = document.createElement('div'); body.className = 'cla-empty-retry-settings';
    const note = document.createElement('p');
    note.textContent = '默认只重试空白和 ...。次数默认 3 次，可填写任意正整数；最短字数 0 和异常尾部留空均表示关闭。';
    body.append(note);
    const numberField = (key, labelText, defaultValue, normalize, minimum) => {
        const label = document.createElement('label'); label.className = 'cla-empty-retry-count';
        const input = document.createElement('input');
        input.type = 'number'; input.min = String(minimum); input.step = '1';
        input.value = String(settings[key] ?? defaultValue);
        input.dataset.claSetting = key; input.setAttribute('aria-label', labelText);
        input.addEventListener('change', async () => {
            const previous = settings[key] ?? defaultValue;
            const value = normalize(input.valueAsNumber);
            input.value = String(value); input.disabled = true;
            try { await onSettingChange(key, value); }
            catch (error) { input.value = String(previous); globalThis.toastr?.error?.(error.message, 'CloudMoon · 空回自动 Roll'); }
            finally { input.disabled = false; }
        });
        label.append(document.createTextNode(labelText), input);
        body.append(label);
    };
    numberField('emptyReplyRetryCount', '重试次数', 3, normalizeEmptyReplyRetryCount, 1);
    numberField('retryMin', '最短字数（0 关闭）', 0,
        value => Number.isFinite(value) ? Math.max(0, Math.round(value)) : 0, 0);
    const tailLabel = document.createElement('label'); tailLabel.className = 'cla-empty-retry-tail';
    const tail = document.createElement('textarea'); tail.rows = 3;
    tail.value = settings.retryTail ?? '';
    tail.dataset.claSetting = 'retryTail';
    tail.setAttribute('aria-label', '异常回复尾部，换行分隔'); tail.placeholder = '异常尾部，换行分隔（留空关闭）';
    tail.addEventListener('change', async () => {
        const previous = settings.retryTail ?? ''; tail.disabled = true;
        try { await onSettingChange('retryTail', String(tail.value)); }
        catch (error) { tail.value = previous; globalThis.toastr?.error?.(error.message, 'CloudMoon · 空回自动 Roll'); }
        finally { tail.disabled = false; }
    });
    tailLabel.append(document.createTextNode('异常尾部'), tail); body.append(tailLabel);
    const popup = new Popup(body, POPUP_TYPE.TEXT, '', { okButton: '完成', leftAlign: true, allowVerticalScrolling: true });
    popup.dlg.classList.add('cla-empty-retry-popup');
    return scope ? scope.show(popup) : popup.show();
}
