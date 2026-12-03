// Each user-initiated download gets a bounded grace period. Do not revoke in
// the click stack or on feature disable: WebKit may still be opening the URL.
export class ExportDownloads {
    constructor({ documentRef = globalThis.document, urlApi = globalThis.URL, ttl = 60000,
        setTimer = (callback, delay) => globalThis.setTimeout(callback, delay) } = {}) {
        Object.assign(this, { document: documentRef, urlApi, ttl, setTimer });
        this.leases = new Set();
    }
    get available() { return this.leases.size < 4; }
    offer(blob, name, host) {
        if (!this.available) throw new Error('下载链接正在保留中，稍等一分钟再导出哦。');
        const url = this.urlApi.createObjectURL(blob);
        const link = this.document.createElement('a');
        link.href = url; link.download = name; link.textContent = '点这里下载 · ' + name;
        link.className = 'menu_button'; link.style.overflowWrap = 'anywhere';
        link.style.whiteSpace = 'normal'; link.style.maxWidth = '100%';
        const lease = { url, link };
        const release = () => {
            if (!this.leases.delete(lease)) return;
            link.remove(); this.urlApi.revokeObjectURL(url);
        };
        this.leases.add(lease);
        lease.timer = this.setTimer(release, this.ttl);
        try {
            (host?.isConnected ? host : this.document.body).append(link);
            link.click();
        } catch {
            // The attached link is still available for an explicit Safari tap.
        }
        return link;
    }
    detach() {
        // Grace-period timers own the remaining URLs and expire even after stop.
        for (const { link } of this.leases) link.remove();
    }
}
