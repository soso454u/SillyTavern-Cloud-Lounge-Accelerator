import { element } from './resource-elements.js';

export function releaseThumbnails(panel) {
    panel.thumbnailCleanup?.();
    panel.thumbnailCleanup = null;
}

export function observeThumbnails(panel, sources) {
    if (!sources.size) return;
    const queue = new Set(), loading = new Set();
    let disposed = false;
    const load = () => {
        if (disposed || !panel.fileRows?.isConnected) return;
        for (const thumb of queue) {
            if (loading.size >= 2) break;
            queue.delete(thumb);
            observer.unobserve(thumb);
            const { primary, fallback } = sources.get(thumb);
            sources.delete(thumb);
            const image = element('img');
            image.alt = '';
            image.decoding = 'async';
            loading.add(image);
            const finish = () => {
                image.onload = image.onerror = null;
                loading.delete(image);
                load();
            };
            image.onload = () => {
                thumb.classList.add('has-image');
                finish();
            };
            image.onerror = () => {
                if (fallback && image.getAttribute('src') !== fallback) {
                    image.src = fallback;
                    return;
                }
                image.remove();
                finish();
            };
            thumb.append(image);
            image.src = primary;
        }
    };
    const observer = new IntersectionObserver(entries => {
        for (const { target, isIntersecting } of entries) {
            if (isIntersecting && sources.has(target)) queue.add(target);
            else queue.delete(target);
        }
        load();
    }, { root: panel.fileScroll, rootMargin: '60px 0px' });
    panel.thumbnailCleanup = () => {
        disposed = true;
        observer.disconnect();
        for (const image of loading) {
            image.onload = image.onerror = null;
            image.removeAttribute('src');
        }
        loading.clear();
        queue.clear();
        sources.clear();
    };
    for (const thumb of sources.keys()) observer.observe(thumb);
}
