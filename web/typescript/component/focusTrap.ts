import { FocusStack, pickOpener } from '../chart/focusStack';

/** The editors and dialogs open in this window, each in the chart it belongs to. */
export const traps = new FocusStack<object, object>();

const CONTROL = 'button, a[href], input, select, textarea, [tabindex]';
let pressed: { el: HTMLElement; at: number } | null = null;

if (typeof document !== 'undefined') {
    // The control pressed with the pointer opens what opens now, also when the focus did not
    // reach it (a browser that does not focus a clicked button, another editor holding it).
    document.addEventListener('pointerdown', (e) => {
        const t = e.target instanceof Element ? e.target.closest<HTMLElement>(CONTROL) : null;
        pressed = t ? { el: t, at: Date.now() } : null;
    }, true);
    // (A key pressed since: what opens comes from the keyboard, from the focused control.)
    document.addEventListener('keydown', () => { pressed = null; }, true);
}

/** What opened an editor or dialog that is mounting now. */
export function openerNow(handOff: HTMLElement | null): HTMLElement | null {
    const p = pressed && pressed.el.isConnected && Date.now() - pressed.at < 1500 ? pressed.el : null;
    const a = document.activeElement;
    return pickOpener(p, a instanceof HTMLElement && a !== document.body ? a : null, handOff);
}
