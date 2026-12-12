/**
 * A pen's limits on its plot: the lines, bands and labels of its levels, and the shading where its
 * line is beyond one. Pure.
 */
import { alpha, EMPHASIS, group } from './draw';
import { fadeOf, Ink, LIGHT_INK } from './ink';
import {
    EXCURSION_STITCH, LIMIT_DASH, limitAt, limitExcursionFill, limitExcursionHalo, limitFill, limitInk, LIMIT_LABEL_HEIGHT, LIMIT_NAMES, limitBands, Limit,
    formatLimit, LimitExcursion, levelsAt, ResolvedLimits, stepped, stepTimes
} from './limits';
import type { RenderPen } from './options';

/** A pen's limits as drawn on its axis: the lines on the plot, the bands, and its labels (laid out per plot, see limitLabelTops). */
export interface LimitDrawing {
    /** Each with its value at the plot's left end where it follows a pen (its steps drawn as they are). */
    lines: Limit[];
    /** From `from` to `to` on the axis; over the plot's whole width, or from time t0 to t1 where limits that follow a pen change over time. */
    bands: Array<{ level: Limit['level']; from: number; to: number; t0?: number; t1?: number }>;
    /** Labels: their rich text (labels of one pen too close together share one), where each would sit, its width. */
    labels: Array<{ id: string; texts: string[]; want: number; width: number; top?: number }>;
}

/**
 * A pen's limits on its axis: dashed lines with their level, value and unit at the plot's left end
 * (away from the newest values), and bands beyond them in the levels' fills. HiHi and LoLo are drawn
 * heavier than Hi and Lo. A limit off the axis's range is not drawn; its label sits at that edge with
 * an arrow ("HiHi 1,000 % ↑"). On a plot with several pens, each label starts with a square in its
 * pen's colour and, where the plot is wide enough (`nameRoom`, pixels), the pen's name. A high limit's
 * label sits above its line, a low one's below. Where (pixels from the plot's top) is settled for all
 * labels of a plot together, see buildOption. A level that follows a pen is drawn as its steps over
 * `span` (the plot's times), its bands beyond it with them, and labelled with that pen's name and its
 * value at the plot's left end, where the label is ("Hi (Setpoint) 82.0 %").
 */
export function limitDrawing(pen: RenderPen, lim: ResolvedLimits, axis: { min: number; max: number }, plotHeight: number,
    shared: boolean, nameRoom = 0, span?: { start: number; end: number }): LimitDrawing {
    const { min, max } = axis;
    const lines = lim.draw !== 'band';
    const bands = lim.draw !== 'line';
    const h = LIMIT_LABEL_HEIGHT;
    const yOf = (v: number) => plotHeight - ((v - min) / Math.max(1e-300, max - min)) * plotHeight;
    const unit = pen.unit ? ` ${pen.unit}` : '';
    const value = (l: Limit, arrow: string) => `${formatLimit(l.value, pen.format)}${unit}${arrow}`;
    // (A level that follows a pen: its pen's name after the level's.)
    const via = (l: Limit) => (l.penName ? ` (${l.penName})` : '');
    const viaRich = (l: Limit) => (l.penName ? ` {c|(${l.penName.replace(/[{}|]/g, ' ')})}` : '');
    // (The pen's name only where it fits: a fifth of the plot's width at most, with the label.)
    const named = shared && nameRoom > 0 && (pen.name.length + 16) * 6 <= nameRoom;
    // (A tag's setpoint now on a range in the past: "Current Hi 82.0 %", said once per label.)
    const cur = (l: Limit, after?: Limit) => (l.current && !after?.current ? 'Current ' : '');
    const plain = (l: Limit, arrow = '', lead = true, after?: Limit) =>
        `${lead && named ? `${pen.name} ` : ''}${cur(l, after)}${LIMIT_NAMES[l.level]}${via(l)} ${value(l, arrow)}`;
    const text = (l: Limit, arrow = '', lead = true, after?: Limit) =>
        `${lead && shared ? '{s|■} ' : ''}${lead && named ? `{p|${pen.name.replace(/[{}|]/g, ' ')}} ` : ''}${cur(l, after) ? '{c|Current} ' : ''}`
        + `{n|${LIMIT_NAMES[l.level]}}${viaRich(l)} ${value(l, arrow)}`;
    const out: LimitDrawing = { lines: [], bands: [], labels: [] };
    if (bands && span && stepped(lim.levels)) {
        // (Between two times a level changes, the bands of the levels as they are then.)
        const times = stepTimes(lim.levels, span.start, span.end);
        for (let i = 0; i + 1 < times.length; i++) {
            for (const b of limitBands(levelsAt(lim.levels, times[i]), min, max)) out.bands.push({ ...b, t0: times[i], t1: times[i + 1] });
        }
    } else if (bands) out.bands = limitBands(lim.levels.filter((l) => !l.steps), min, max);
    // (A level that follows a pen is placed and labelled by its value at the plot's left end, else its first in the plot.)
    const shownLevels: Limit[] = [];
    for (const l of lim.levels) {
        if (!l.steps) {
            shownLevels.push(l);
            continue;
        }
        if (!span) continue;
        let v = limitAt(l, span.start);
        for (const [t, x] of l.steps) {
            if (v !== null) break;
            if (t > span.start && t <= span.end) v = x;
        }
        if (v !== null) shownLevels.push({ ...l, value: v });
    }
    // (From the outermost in, per side: a label closer than its height to one already placed joins
    // that one, "HiHi 88.0 % · Hi 82.0 %", so a pen's labels stay few on a low plot.)
    const placed: Array<{ at: number; label: LimitDrawing['labels'][number]; last: Limit }> = [];
    const add = (at: number, want: number, l: Limit, arrow = '') => {
        const near = placed.find((p) => Math.abs(p.at - at) < h);
        if (near) {
            near.label.texts.push(text(l, arrow, false, near.last));
            near.label.width += plain(l, arrow, false, near.last).length * 6 + 10;
            near.last = l;
            return;
        }
        const width = plain(l, arrow).length * 6 + (shared ? 12 : 0) + 10;
        const label = { id: `${pen.id}:${placed.length}`, texts: [text(l, arrow)], want, width };
        placed.push({ at, label, last: l });
        out.labels.push(label);
    };
    const outward = shownLevels.sort((a, b) => {
        const high = (l: Limit) => l.level === 'hi' || l.level === 'hihi';
        return high(a) === high(b) ? (high(a) ? b.value - a.value : a.value - b.value) : high(a) ? -1 : 1;
    });
    for (const l of outward) {
        if (!lines) continue;
        const high = l.level === 'hi' || l.level === 'hihi';
        if (l.value > max || l.value < min) {
            // Off the axis: its label at the edge it is beyond, inside the plot.
            const above = l.value > max;
            add(above ? 0 : plotHeight, above ? 1 : plotHeight - h - 1, l, above ? ' ↑' : ' ↓');
            // (One that follows a pen may come onto the axis further on: its steps drawn all the same.)
            if (l.steps) out.lines.push(l);
            continue;
        }
        out.lines.push(l);
        const y = yOf(l.value);
        add(y, high ? y - 1 - h : y + 1, l);
    }
    return out;
}

/**
 * The limits of a pen as series of their own that fade with it when another pen is pointed at
 * (custom series, whose shapes take part in ECharts' blur, unlike mark lines): `limits:` the bands
 * and lines under the pen's line, `limitlabels:` the labels above it. Each also says what it draws
 * in `pcuLimits`, for checks that cannot read the canvas.
 */
export function limitSeries(pen: RenderPen, d: LimitDrawing, axis: { min: number; max: number; plot: number }, yi: number,
    start: number, ink: Ink = LIGHT_INK): Record<string, unknown>[] {
    const fade = { style: { opacity: fadeOf(ink) } };
    const rich = { s: { fill: pen.color, fontSize: 10 }, p: { fill: ink.secondary, fontSize: 10 },
        n: { fill: ink.primary, fontSize: 10, fontWeight: 600 }, c: { fill: ink.secondary, fontSize: 10, fontStyle: 'italic' } };
    const fills = limitFill(ink);
    const lines = limitInk(ink);
    const base = {
        type: 'custom', xAxisIndex: axis.plot, yAxisIndex: yi, data: [[start, axis.min]], encode: { x: 0, y: 1 },
        silent: true, animation: false, emphasis: EMPHASIS, clip: false
    };
    const shapes = {
        ...base,
        id: `limits:${pen.id}`,
        name: `${pen.name} limits`,
        z: 1,
        // (Limits that change over time step across the plot: kept to it.)
        ...(d.lines.some((l) => l.steps) || d.bands.some((b) => b.t0 !== undefined) ? { clip: true } : {}),
        pcuLimits: { lines: d.lines.map((l) => l.value), bands: d.bands.length, ...(d.lines.some((l) => l.steps) ? { stepped: d.lines.filter((l) => l.steps).length } : {}) },
        renderItem: (params: any, api: any) => {
            const cs = params.coordSys as { x: number; y: number; width: number; height: number };
            const y = (v: number) => api.coord([start, v])[1];
            const left = cs.x;
            const right = cs.x + cs.width;
            const x = (t: number) => Math.max(left, Math.min(right, api.coord([t, 0])[0]));
            const children: any[] = d.bands.map((b) => {
                const x0 = b.t0 === undefined ? left : x(b.t0);
                const x1 = b.t1 === undefined ? right : x(b.t1);
                return {
                    type: 'rect', shape: { x: x0, y: y(b.to), width: Math.max(0, x1 - x0), height: Math.max(0, y(b.from) - y(b.to)) },
                    style: { fill: fills[b.level] }, emphasis: { style: { fill: fills[b.level] } }, blur: fade
                };
            });
            for (const l of d.lines) {
                const heavy = l.level === 'hihi' || l.level === 'lolo';
                if (l.steps) {
                    // (Its steps across the plot: each value held to the next, a gap where it has none.)
                    const style = { stroke: lines[l.level], lineWidth: heavy ? 2 : 1, lineDash: heavy ? LIMIT_DASH.outer : LIMIT_DASH.inner, fill: null };
                    const runs: Array<Array<[number, number]>> = [];
                    let run: Array<[number, number]> | null = null;
                    let held = limitAt(l, start);
                    let at = left;
                    const flush = (to: number) => {
                        if (held === null) return;
                        const yy = Math.round(y(held)) + 0.5;
                        if (!run) run = [[at, yy]];
                        else if (run[run.length - 1][1] !== yy) run.push([at, yy]);
                        run.push([to, yy]);
                    };
                    for (const [t, v] of l.steps) {
                        const tx = api.coord([t, 0])[0];
                        if (tx <= left) continue;
                        if (tx >= right) break;
                        flush(tx);
                        if (v === null && run) {
                            runs.push(run);
                            run = null;
                        }
                        held = v;
                        at = tx;
                    }
                    flush(right);
                    if (run) runs.push(run);
                    for (const points of runs) children.push({ type: 'polyline', shape: { points }, style, emphasis: { style }, blur: fade });
                    continue;
                }
                // (On the half pixel, so a 1 px line is crisp. HiHi and LoLo dash-dotted and heavier: never
                // read as a pen's line, an orange one included, nor as Hi and Lo.)
                const at = Math.round(y(l.value)) + 0.5;
                const style = { stroke: lines[l.level], lineWidth: heavy ? 2 : 1, lineDash: heavy ? LIMIT_DASH.outer : LIMIT_DASH.inner, fill: null };
                // (Its pen pointed at: the limit keeps its colour, it does not light up.)
                children.push({ type: 'line', shape: { x1: cs.x, y1: at, x2: cs.x + cs.width, y2: at }, style, emphasis: { style }, blur: fade });
            }
            return group(children);
        }
    };
    const labels = {
        ...base,
        id: `limitlabels:${pen.id}`,
        name: `${pen.name} limit labels`,
        z: 4,
        pcuLimits: { labels: d.labels.filter((l) => l.top !== undefined).map((l) => ({ text: l.texts.join(' · '), top: l.top, height: LIMIT_LABEL_HEIGHT })) },
        renderItem: (params: any) => {
            const cs = params.coordSys as { x: number; y: number; width: number; height: number };
            return group(
                d.labels.filter((l) => l.top !== undefined).map((l) => ({
                    type: 'text', x: cs.x + 3, y: cs.y + l.top!,
                    // (A light chip, so a label reads over the lines, bands and the trend under it.)
                    style: { text: l.texts.join(' · '), rich, fill: ink.secondary, fontSize: 10, verticalAlign: 'top',
                        backgroundColor: alpha(ink.raised, 0.92), borderColor: alpha(ink.primary, 0.14), borderWidth: 1,
                        padding: [1, 4, 1, 4], borderRadius: 3 },
                    blur: fade
                }))
            );
        }
    };
    return [shapes, labels];
}

/**
 * Where a pen's line is beyond a limit: the shapes between the limit and the line, each in a light
 * shade of its limit's colour, and a halo along the line there, under the line (a custom series, so
 * they fade with the pen).
 */
export function excursionSeries(pen: RenderPen, shapes: LimitExcursion[], axis: { plot: number; min: number }, yi: number, start: number,
    ink: Ink = LIGHT_INK): Record<string, unknown>[] {
    const blur = { style: { opacity: 0.18 } };
    const fills = limitExcursionFill(ink);
    const halos = limitExcursionHalo(ink);
    // (The line beyond a limit stitched in the plot's ground over the pen's own line: it reads as broken there in
    // any pen colour, at any plot height, also where the shade beside it is a sliver.)
    const stitch = {
        id: `excursionstitch:${pen.id}`, name: `${pen.name} beyond its limits, stitched`, type: 'custom', xAxisIndex: axis.plot, yAxisIndex: yi,
        data: [[start, axis.min]], encode: { x: 0, y: 1 }, silent: true, animation: false, emphasis: EMPHASIS, clip: true, z: 3,
        tooltip: { show: false },
        renderItem: (_params: any, api: any) => group(shapes.map((x) => {
            const style = { fill: null, stroke: alpha(ink.raised, 0.95), lineWidth: 1.2, lineDash: EXCURSION_STITCH, lineCap: 'butt' };
            return { type: 'polyline', shape: { points: x.line.map((pt) => api.coord(pt)) }, style, emphasis: { style }, blur, z2: 10 };
        }))
    };
    return [{
        id: `excursion:${pen.id}`, name: `${pen.name} beyond its limits`, type: 'custom', xAxisIndex: axis.plot, yAxisIndex: yi,
        // (One item on the axis, so it is drawn; the shapes are its drawing.)
        data: [[start, axis.min]], encode: { x: 0, y: 1 }, silent: true, animation: false, emphasis: EMPHASIS, clip: true, z: 2,
        tooltip: { show: false },
        pcuExcursions: shapes.length,
        renderItem: (_params: any, api: any) => group(shapes.flatMap((x) => {
            const at = x.points.map((pt) => api.coord(pt));
            const fill = { fill: fills[x.level], stroke: null };
            // (And a halo along the line itself, so it reads thicker there: a small excursion has little shade.)
            const halo = { fill: null, stroke: halos[x.level], lineWidth: 5, lineJoin: 'round', lineCap: 'round' };
            return [
                { type: 'polygon', shape: { points: at }, style: fill, emphasis: { style: fill }, blur },
                { type: 'polyline', shape: { points: x.line.map((pt) => api.coord(pt)) }, style: halo, emphasis: { style: halo }, blur }
            ];
        }))
    }, stitch];
}
