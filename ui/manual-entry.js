export async function openManual(scope) {
    const { openManual: show } = await import('./manual.js');
    if (!scope?.signal.aborted) return show(scope);
}
