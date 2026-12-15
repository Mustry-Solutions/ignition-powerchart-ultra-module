/**
 * Something of the page that floats over the component's bottom edge (Perspective's app bar
 * toggle, a help or chat button): how far it reaches up into an element, so the element can keep
 * that much room free at its bottom and its last buttons and rows stay reachable.
 */

/** The fixed-position element a point of the page belongs to, outside `root`; null if none. */
function floatingAt(x: number, y: number, root: Element): Element | null {
    let el: Element | null = document.elementFromPoint(x, y);
    if (!el || root.contains(el)) return null;
    while (el && el !== document.body && el !== document.documentElement) {
        if (getComputedStyle(el).position === 'fixed') return el;
        el = el.parentElement;
    }
    return null;
}

/**
 * How many pixels of the bottom of `el` a fixed element outside `root` covers, read along a few
 * lines near its bottom edge (a floating button often keeps a margin from the edge); 0 when
 * nothing does. Capped: a page-high layer is not a button.
 */
export function coveredAtBottom(el: HTMLElement, root: Element, cap = 120): number {
    const r = el.getBoundingClientRect();
    if (r.width < 1 || r.height < 1) return 0;
    const bottom = Math.min(r.bottom, window.innerHeight);
    let lift = 0;
    for (const up of [2, 12, 24, 40]) {
        for (let x = r.left + 4; x < r.right; x += 16) {
            const f = floatingAt(x, bottom - up, root);
            if (!f) continue;
            const fr = f.getBoundingClientRect();
            // (Only something low on the edge and shorter than the cap.)
            if (fr.height > cap || fr.top < r.top) continue;
            lift = Math.max(lift, Math.ceil(bottom - fr.top));
        }
    }
    return Math.min(lift, cap);
}

/**
 * Keeps `--pcu-cover` on `target` at the height an overlay covers of `measure`'s bottom (0px when
 * none), now, shortly after (an overlay drawn a moment later) and when the window resizes. The
 * styles add it to the bottom padding. Returns a function that stops it.
 */
export function watchCover(measure: () => HTMLElement | null, target: () => HTMLElement | null): () => void {
    let frame = 0;
    const check = () => {
        window.cancelAnimationFrame(frame);
        frame = window.requestAnimationFrame(() => {
            const m = measure();
            const t = target();
            const root = m?.closest('.pcu');
            if (!m || !t || !root) return;
            const px = coveredAtBottom(m, root);
            const value = px ? `${px}px` : '0px';
            if (t.style.getPropertyValue('--pcu-cover') !== value) t.style.setProperty('--pcu-cover', value);
        });
    };
    const timers = [0, 400, 1500].map((ms) => window.setTimeout(check, ms));
    window.addEventListener('resize', check);
    return () => {
        timers.forEach((t) => window.clearTimeout(t));
        window.cancelAnimationFrame(frame);
        window.removeEventListener('resize', check);
    };
}
