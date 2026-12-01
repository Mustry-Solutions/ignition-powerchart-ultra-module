/**
 * Where an editor (a pen's settings, a calculated pen, comparisons, chart settings) opens, and
 * how it steps from pen to pen. Pure.
 *
 * On a desktop the editor is a sheet docked at the left of the chart, in the side panel's place:
 * the chart keeps its width when the panel was open, and makes room when it was closed, so no
 * axis and none of the latest values are covered while the change shows on the chart. Under
 * 900 px (a tablet) it goes under the chart, as the side panel does there: the chart keeps its
 * width and plot layout above it, with every axis and the time axis in view. Under 600 px (a
 * phone) the editor takes over the whole component, with a back button to the chart.
 */

/** The width of the component under which it counts as a phone (as the legend and readout do). */
export const PHONE_WIDTH = 600;

/** The editor sheet's width bounds, px; it takes the side panel's width between them. */
export const SHEET_MIN = 320;
export const SHEET_MAX = 420;

/**
 * Narrower than this, the sheet goes under the chart rather than beside it: beside it, the chart
 * would be narrow enough to change its plots (one plot becoming a plot per unit) while the
 * editor is open, and change back when it closes; over it, it hid the edited pen's axis.
 */
export const SHEET_DOCKS = 900;

/**
 * - `dock`: in the layout at the left, the chart beside it.
 * - `below`: in the layout under the chart, across the component's width (a tablet).
 * - `takeover`: the whole component (a phone).
 */
export type EditorPlacement = 'dock' | 'below' | 'takeover';

export interface EditorBox {
    placement: EditorPlacement;
    /** The sheet's width, px (the component's width under the chart or on a phone). */
    width: number;
}

/** Where the editor opens in a component this wide, with a side panel this wide. */
export function editorBox(componentWidth: number, panelWidth: number): EditorBox {
    const w = Math.max(0, componentWidth);
    if (w > 0 && w < PHONE_WIDTH) return { placement: 'takeover', width: w };
    if (w > 0 && w < SHEET_DOCKS) return { placement: 'below', width: w };
    // (At 900 px and more a sheet of at most 420 px leaves the plot at least 480 px beside it.)
    return { placement: 'dock', width: Math.round(Math.max(SHEET_MIN, Math.min(SHEET_MAX, panelWidth || SHEET_MIN))) };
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

/**
 * An editor with the chart generation it was opened on (a chart opening, a link, a new chart and a
 * switch of configuration each move it on): it edits that chart only.
 */
export interface ChartScoped {
    gen: number;
}

/**
 * Whether an editor is still for the chart on screen (its generation `gen`). One opened on another
 * chart is closed and what it submits is refused: a calculated pen's draft names that chart's pens,
 * which another chart may have under the same ids.
 */
export function editorOn(editor: { gen?: number } | null | undefined, gen: number): boolean {
    return !!editor && editor.gen === gen;
}

/**
 * A component's chart generations. `asked` moves on with every chart asked for (a saved chart
 * opening, a link, New, browser Back and Forward, a switch of configuration): replies read for the
 * chart before are dropped from then on. `shown` moves on only once another chart is on screen
 * (`show`; at once for a chart put on screen at once, `replace`): the editors and dialogs belong to
 * it, so one opened while a saved chart is on its way belongs to the chart still on screen, and is
 * closed and refused once the one asked for comes.
 */
export class ChartGenerations {
    asked = 0;
    shown = 0;

    /** Another chart is asked for; the one on screen stays until it comes. */
    ask(): number {
        return ++this.asked;
    }

    /** Another chart is on screen. */
    show(): number {
        return ++this.shown;
    }

    /** Another chart is asked for and on screen at once. */
    replace(): number {
        this.ask();
        return this.show();
    }
}
