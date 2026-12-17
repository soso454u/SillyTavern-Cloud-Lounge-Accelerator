import { detectSwipeAxis } from '../client-core.js';

export function installSwipeGuard() {
    let touchState = null, swipeSuppressUntil = 0;
    const onTouchStart = event => {
        const touch = event.touches?.[0];
        if (!touch || !event.target.closest?.('#chat .mes')) return;
        touchState = { x: touch.clientX, y: touch.clientY, axis: 'pending' };
    };
    const onTouchMove = event => {
        if (!touchState) return;
        const touch = event.touches?.[0];
        if (!touch) return;
        touchState.axis = detectSwipeAxis({
            deltaX: touch.clientX - touchState.x,
            deltaY: touch.clientY - touchState.y,
        });
    };
    const onTouchEnd = () => {
        if (touchState?.axis === 'vertical') swipeSuppressUntil = performance.now() + 220;
        touchState = null;
    };
    const onSwipeClick = event => {
        if (performance.now() > swipeSuppressUntil) return;
        if (event.target instanceof Element && event.target.closest('.swipe_left, .swipe_right')) {
            event.preventDefault();
            event.stopImmediatePropagation();
        }
    };
    document.addEventListener('touchstart', onTouchStart, { passive: true, capture: true });
    document.addEventListener('touchmove', onTouchMove, { passive: true, capture: true });
    document.addEventListener('touchend', onTouchEnd, { passive: true, capture: true });
    document.addEventListener('touchcancel', onTouchEnd, { passive: true, capture: true });
    document.addEventListener('click', onSwipeClick, true);
    return () => {
        document.removeEventListener('touchstart', onTouchStart, true);
        document.removeEventListener('touchmove', onTouchMove, true);
        document.removeEventListener('touchend', onTouchEnd, true);
        document.removeEventListener('touchcancel', onTouchEnd, true);
        document.removeEventListener('click', onSwipeClick, true);
    };
}
