/**
 * Where an editor (a pen's settings, a calculated pen, comparisons, chart settings) opens, and
 * how it steps from pen to pen. Pure.
 *
 * On a desktop the editor is a sheet docked at the left of the chart, in the side panel's place:
 * the chart keeps its width when the panel was open, and makes room when it was closed, so no
 * axis and none of the latest values are covered while the change shows on the chart. Under
 * 900 px it goes over the chart's left, so the chart keeps its layout. Under 600 px (a phone)
 * the editor takes over the whole component, with a back button to the chart.
 */

/** The width of the component under which it counts as a phone (as the legend and readout do). */
export const PHONE_WIDTH = 600;

/** The editor sheet's width bounds, px; it takes the side panel's width between them. */
export const SHEET_MIN = 320;
export const SHEET_MAX = 420;

/** The plot keeps at least this much width beside a docked sheet; else the sheet goes over it. */
export const PLOT_BESIDE_SHEET = 420;

/**
 * Narrower than this, the sheet goes over the chart rather than beside it: beside it, the chart
 * would be narrow enough to change its plots (one plot becoming a plot per unit) while the
 * editor is open, and change back when it closes.
 */
export const SHEET_DOCKS = 900;

/**
 * - `dock`: in the layout at the left, the chart beside it.
 * - `overlay`: at the left over the chart (too narrow to give the sheet room beside it).
 * - `takeover`: the whole component (a phone).
 */
export type EditorPlacement = 'dock' | 'overlay' | 'takeover';

export interface EditorBox {
    placement: EditorPlacement;
    /** The sheet's width, px (the component's width on a phone). */
    width: number;
}

/** Where the editor opens in a component this wide, with a side panel this wide. */
export function editorBox(componentWidth: number, panelWidth: number): EditorBox {
    const w = Math.max(0, componentWidth);
    if (w > 0 && w < PHONE_WIDTH) return { placement: 'takeover', width: w };
    const width = Math.round(Math.max(SHEET_MIN, Math.min(SHEET_MAX, panelWidth || SHEET_MIN)));
    return { placement: w === 0 || (w >= SHEET_DOCKS && w - width >= PLOT_BESIDE_SHEET) ? 'dock' : 'overlay', width };
}

/** The pen before or after this one in the list, or null at its end (the list does not wrap). */
export function stepPen(ids: string[], id: string, dir: -1 | 1): string | null {
    const i = ids.indexOf(id);
    if (i < 0) return ids.length ? ids[dir > 0 ? 0 : ids.length - 1] : null;
    const j = i + dir;
    return j >= 0 && j < ids.length ? ids[j] : null;
}

/** What a key in the pen editor does: Alt+Up and Alt+Down step to the previous and next pen. */
export type EditorKey = 'prev' | 'next' | 'close' | null;

export function editorKey(e: { key: string; altKey: boolean; ctrlKey: boolean; metaKey: boolean; shiftKey: boolean }, target: string): EditorKey {
    if (e.key === 'Escape') return 'close';
    if (!e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return null;
    // (Alt+Down opens a select's list in some browsers: there it keeps that meaning.)
    if (target.toUpperCase() === 'SELECT') return null;
    if (e.key === 'ArrowUp') return 'prev';
    if (e.key === 'ArrowDown') return 'next';
    return null;
}
