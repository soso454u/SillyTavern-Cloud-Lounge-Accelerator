// SillyTavern invokes the hidden input after awaiting the replacement dialog.
// Keep its change handler and the original FileList, even if activation expired.
export function bindCharacterPicker(document) {
    const input = document.getElementById('character_replace_file');
    if (input?.type !== 'file') return;
    let close;
    function onClick(event) {
        if (event.isTrusted || event.defaultPrevented || close) return;
        if (input.showPicker) {
            try { input.showPicker(); event.preventDefault(); return; }
            catch (error) { if (error.name !== 'NotAllowedError') return; }
        }
        const dialog = document.createElement('dialog');
        if (!dialog.showModal) return;
        const cancel = document.createElement('button');
        cancel.type = 'button';
        cancel.textContent = '取消';
        const placeholder = document.createComment('character_replace_file');
        const hidden = input.hidden;
        dialog.append('选择替换角色卡文件', cancel);
        document.body.append(dialog);
        dialog.showModal();
        event.preventDefault();
        input.replaceWith(placeholder);
        input.hidden = false;
        cancel.before(input);
        close = () => {
            input.removeEventListener('change', close, true);
            input.hidden = hidden;
            placeholder.replaceWith(input);
            dialog.remove();
            close = null;
        };
        input.addEventListener('change', close, true);
        cancel.onclick = dialog.oncancel = close;
    }
    input.addEventListener('click', onClick);
    return () => { close?.(); input.removeEventListener('click', onClick); };
}
