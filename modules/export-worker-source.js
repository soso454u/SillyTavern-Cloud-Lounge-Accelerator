// Kept as source text so the worker has no bundler-relative/native imports.
// Blob construction stays off the UI thread; only a Blob handle returns.
export const EXPORT_WORKER_SOURCE = `
self.onmessage = ({ data }) => {
    try {
        const blob = new Blob([JSON.stringify(data)], { type: 'application/json' });
        self.postMessage({ blob });
    } catch {
        self.postMessage({ error: '世界书数据无法序列化，请使用原生导出' });
    }
};`;
