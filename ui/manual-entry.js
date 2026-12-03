export async function openManual() {
    const { openManual: show } = await import('./manual.js');
    return show();
}
