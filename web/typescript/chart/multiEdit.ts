/**
 * Editing several pens at once: which pens are picked in the Pens tab (a click with Ctrl or Cmd
 * adds or takes away one, with Shift a range from the last one picked), what the picked pens share
 * of each setting the multi-edit offers (or that they differ: Mixed), and a change made there
 * applied to every picked pen it applies to, nothing else changed.
 */
import { cssColor } from './ink';
import type { PenRow } from './penRows';
import { hasStateColours, hasLineSettings, ShowAs, showAsPatch } from './showAs';
import { AxisSide, DEFAULT_LINE_WIDTH, PenDash, PenState } from './state';

/** The pens picked, in the order of the chart's list, and the pen a Shift-click ranges from. */
export interface PenPick {
    ids: string[];
    anchor: string | null;
}

export const NO_PICK: PenPick = { ids: [], anchor: null };

/** How a click picks: `toggle` (Ctrl, Cmd, or a tap while picking) adds or takes away one; `range` (Shift) the pens from the anchor. */
export type PickGesture = 'toggle' | 'range';

/** Shift replaces the range in the displayed order, keeping the anchor for the next Shift-click. */
export function pickPen(pick: PenPick, id: string, gesture: PickGesture, order: string[]): PenPick {
    const to = order.indexOf(id);
    if (to < 0) return keptPick(pick, order);
    if (gesture === 'range') {
        const from = pick.anchor === null ? -1 : order.indexOf(pick.anchor);
        return from < 0 ? { ids: [id], anchor: id }
            : { ids: order.slice(Math.min(from, to), Math.max(from, to) + 1), anchor: pick.anchor };
    }
    const on = new Set(pick.ids);
    if (on.has(id)) on.delete(id);
    else on.add(id);
    return on.size ? { ids: order.filter((x) => on.has(x)), anchor: id } : NO_PICK;
}

/** Forget removed pens before the chart can reuse their ids. */
export function keptPick(pick: PenPick, order: string[]): PenPick {
    const remaining = new Set(order);
    const ids = pick.ids.filter((x) => remaining.has(x));
    if (!ids.length) return NO_PICK;
    const anchor = pick.anchor && remaining.has(pick.anchor) ? pick.anchor : null;
    return ids.length === pick.ids.length && anchor === pick.anchor ? pick : { ids, anchor };
}

/** The settings the multi-edit offers. */
export type MultiField = 'showAs' | 'color' | 'width' | 'dash' | 'axis' | 'visible';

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

/** The single editor's rules, including a lane with a colour for each state. */
export function applies(field: MultiField, r: PenRow): boolean {
    switch (field) {
        case 'visible':
        case 'showAs':
        case 'axis': return true;
        case 'color': return !hasStateColours(r);
        case 'width':
        case 'dash': return hasLineSettings(r);
    }
}

/** Compare colours as drawn, keeping alpha and leaving the stored spelling alone. */
function valueOf<F extends MultiField>(field: F, r: PenRow): MultiValues[F] {
    const p = r.pen;
    const v: MultiValues = {
        showAs: r.showAs ?? (r.discrete ? 'lane' : 'line'),
        color: field === 'color' ? cssColor(p.color) ?? p.color.toLowerCase() : p.color,
        width: p.width ?? DEFAULT_LINE_WIDTH, dash: p.dash ?? 'auto', axis: p.axis, visible: p.visible
    };
    return v[field];
}

/** What the picked pens share of a setting, among those it applies to. */
export function shared<F extends MultiField>(field: F, rows: PenRow[]): Shared<MultiValues[F]> {
    const own = rows.filter((r) => applies(field, r));
    if (!own.length) return null;
    const first = valueOf(field, own[0]);
    return own.every((r, i) => !i || valueOf(field, r) === first) ? { value: first } : 'mixed';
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
