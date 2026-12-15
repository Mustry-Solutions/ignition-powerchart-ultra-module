/**
 * Editing several pens at once: which pens are picked in the Pens tab (a click with Ctrl or Cmd
 * adds or takes away one, with Shift a range from the last one picked), what the picked pens share
 * of each setting the multi-edit offers (or that they differ: Mixed), and a change made there
 * applied to every picked pen it applies to, nothing else changed. Pure.
 */
import { PenRow } from './penRows';
import { ShowAs, showAsPatch } from './showAs';
import { AxisSide, DEFAULT_LINE_WIDTH, PenDash, PenState } from './state';

/** The pens picked, in the order of the chart's list, and the pen a Shift-click ranges from. */
export interface PenPick {
    ids: string[];
    anchor: string | null;
}

export const NO_PICK: PenPick = { ids: [], anchor: null };

/** How a click picks: `toggle` (Ctrl, Cmd, or a tap while picking) adds or takes away one; `range` (Shift) the pens from the anchor. */
export type PickGesture = 'toggle' | 'range';

/**
 * The pick after a click on pen `id` with this gesture, its pens in the order of `order` (the
 * chart's pens). A range runs from the anchor (else the pen itself) to the pen, added to what is
 * picked; a toggle moves the anchor to the pen. Pens no longer on the chart drop out.
 */
export function pickPen(pick: PenPick, id: string, gesture: PickGesture, order: string[]): PenPick {
    const on = new Set(pick.ids.filter((x) => order.includes(x)));
    if (!order.includes(id)) return { ids: order.filter((x) => on.has(x)), anchor: pick.anchor };
    if (gesture === 'range') {
        const from = pick.anchor && order.includes(pick.anchor) ? order.indexOf(pick.anchor) : order.indexOf(id);
        const to = order.indexOf(id);
        for (let i = Math.min(from, to); i <= Math.max(from, to); i++) on.add(order[i]);
        return { ids: order.filter((x) => on.has(x)), anchor: pick.anchor ?? id };
    }
    if (on.has(id)) on.delete(id);
    else on.add(id);
    return { ids: order.filter((x) => on.has(x)), anchor: id };
}

/** The pick with only the pens still on the chart, in its order. */
export function keptPick(pick: PenPick, order: string[]): PenPick {
    const ids = order.filter((x) => pick.ids.includes(x));
    if (ids.length === pick.ids.length && ids.every((x, i) => x === pick.ids[i])) return pick;
    return { ids, anchor: pick.anchor && order.includes(pick.anchor) ? pick.anchor : null };
}

/** The settings the multi-edit offers. */
export type MultiField = 'showAs' | 'color' | 'width' | 'dash' | 'axis' | 'visible';
export const MULTI_FIELDS: MultiField[] = ['showAs', 'color', 'width', 'dash', 'axis', 'visible'];

/** The ways several pens can be shown at once: not a state lane, which only a pen's own values decide. */
export const MULTI_SHOW_AS: ShowAs[] = ['line', 'step', 'area', 'bar', 'points'];

/** A setting's value as the multi-edit shows it: one value, Mixed, or none (it applies to none of the pens). */
export type Shared<T> = { value: T } | 'mixed' | null;

/** The values the multi-edit's fields hold. */
export interface MultiValues {
    showAs: ShowAs;
    color: string;
    width: number;
    dash: PenDash | 'auto';
    axis: AxisSide;
    visible: boolean;
}

/** A state lane with states of its own colour: no colour, no line, no axis of its own. */
function lane(r: PenRow): boolean {
    return r.discrete;
}

/** How a pen is drawn now, as its row says. */
function shownAs(r: PenRow): ShowAs {
    return r.showAs ?? (r.discrete ? 'lane' : 'line');
}

/**
 * Whether a setting applies to a pen: Show as, colour and axis to every pen but a step lane (a
 * boolean, text or state pen, or a condition); width and dash to a pen drawn as a line, a step
 * line or an area; whether it is shown to every pen.
 */
export function applies(field: MultiField, r: PenRow): boolean {
    switch (field) {
        case 'visible': return true;
        case 'showAs':
        case 'color':
        case 'axis': return !lane(r) && r.pen.kind !== 'cond';
        case 'width':
        case 'dash': return !lane(r) && r.pen.kind !== 'cond' && ['line', 'step', 'area'].includes(shownAs(r));
    }
}

/** A setting's value on one pen. */
export function valueOf<F extends MultiField>(field: F, r: PenRow): MultiValues[F] {
    const p = r.pen;
    const v: MultiValues = {
        showAs: shownAs(r), color: p.color.toLowerCase(), width: p.width ?? DEFAULT_LINE_WIDTH,
        dash: p.dash ?? 'auto', axis: p.axis, visible: p.visible
    };
    return v[field];
}

/** What the picked pens share of a setting, among those it applies to. */
export function shared<F extends MultiField>(field: F, rows: PenRow[]): Shared<MultiValues[F]> {
    const own = rows.filter((r) => applies(field, r));
    if (!own.length) return null;
    const first = valueOf(field, own[0]);
    return own.every((r) => valueOf(field, r) === first) ? { value: first } : 'mixed';
}

/** The pen settings that give a pen this value of a setting (the single editor's own rules). */
export function patchFor<F extends MultiField>(field: F, value: MultiValues[F], pen: PenState): Partial<PenState> {
    switch (field) {
        case 'showAs': return showAsPatch(value as ShowAs, pen.kind);
        case 'color': return { color: value as string };
        case 'width': return { width: value === DEFAULT_LINE_WIDTH ? undefined : value as number };
        case 'dash': return { dash: value === 'auto' ? undefined : value as PenDash };
        case 'axis': return { axis: value as AxisSide };
        case 'visible': return { visible: value as boolean };
    }
    return {};
}

/**
 * The chart's pens with one setting changed on every picked pen it applies to: every other pen, and
 * every other setting of the picked ones, as it was. The same array when nothing changes.
 */
export function applyToPicked<F extends MultiField>(pens: PenState[], rows: PenRow[], ids: string[], field: F,
    value: MultiValues[F]): PenState[] {
    const picked = new Map(rows.filter((r) => ids.includes(r.pen.id) && applies(field, r)).map((r) => [r.pen.id, r]));
    let changed = false;
    const out = pens.map((p) => {
        const r = picked.get(p.id);
        if (!r || valueOf(field, r) === value) return p;
        changed = true;
        return { ...p, ...patchFor(field, value, p) };
    });
    return changed ? out : pens;
}
