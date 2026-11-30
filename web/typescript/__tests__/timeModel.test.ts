import { ChartState, defaultState } from '../chart/state';
import {
    adaptChart, adaptNotice, emptyHistory, finalReadDue, goToNow, pan, parseSpan, popHistory, pushHistory, restore, setLive, setRange, tick, zoom
} from '../chart/timeModel';

const H = 3600_000;
const NOW = Date.UTC(2026, 10, 25, 12);
const MAX = 366 * 24 * H;
const fixed = { start: NOW - 10 * H, end: NOW - 2 * H, live: false, spanLock: false };
const live = { start: NOW - 8 * H, end: NOW, live: true, spanLock: false };

describe('time model', () => {
    test('spans parse', () => {
        expect(parseSpan('15m')).toBe(15 * 60_000);
        expect(parseSpan('8h')).toBe(8 * H);
        expect(parseSpan(' 7 d ')).toBe(7 * 24 * H);
        expect(parseSpan('1mo')).toBe(30 * 24 * H);
        expect(parseSpan('x')).toBeNaN();
        expect(parseSpan('-1h')).toBeNaN();
    });

    test('go to now keeps the span and follows the clock', () => {
        expect(goToNow(fixed, NOW)).toMatchObject({ start: NOW - 8 * H, end: NOW, live: true });
        expect(setLive(live, false, NOW)).toMatchObject({ start: live.start, end: live.end, live: false });
        expect(tick(live, NOW + 1000)).toMatchObject({ start: live.start + 1000, end: NOW + 1000 });
        expect(tick(fixed, NOW + 1000)).toBe(fixed);
    });

    test('panning back stops live, never passes now', () => {
        expect(pan(live, -H, NOW)).toMatchObject({ start: NOW - 9 * H, end: NOW - H, live: false });
        expect(pan(fixed, 10 * H, NOW)).toMatchObject({ start: NOW - 8 * H, end: NOW, live: false });
        expect(pan(live, H, NOW)).toBe(live);
    });

    test('zoom keeps the anchor, live zooms around now, span lock refuses', () => {
        const z = zoom(fixed, 0.5, 0.5, NOW, MAX);
        expect(z.end - z.start).toBe(4 * H);
        expect((z.start + z.end) / 2).toBe((fixed.start + fixed.end) / 2);
        expect(zoom(live, 0.5, 0.2, NOW, MAX)).toMatchObject({ start: NOW - 4 * H, end: NOW, live: true });
        const locked = { ...fixed, spanLock: true };
        expect(zoom(locked, 0.5, 0.5, NOW, MAX)).toBe(locked);
        const out = zoom(fixed, 10, 1, NOW, MAX);
        expect(out.end).toBeLessThanOrEqual(NOW);
    });

    test('box zoom sets the range; with span lock it only moves', () => {
        expect(setRange(live, NOW - 5 * H, NOW - 4 * H, NOW, MAX)).toMatchObject({ start: NOW - 5 * H, end: NOW - 4 * H, live: false });
        const locked = { ...fixed, spanLock: true };
        const r = setRange(locked, NOW - 5 * H, NOW - 4 * H, NOW, MAX);
        expect(r.end - r.start).toBe(8 * H);
        expect((r.start + r.end) / 2).toBe(NOW - 4.5 * H);
        expect(setRange(fixed, NOW, NOW - 1, NOW, MAX)).toBe(fixed);
    });

    test('history goes back and restores live ranges at now', () => {
        let h = emptyHistory();
        h = pushHistory(h, live);
        h = pushHistory(h, live);
        expect(h.stack).toHaveLength(1);
        h = pushHistory(h, fixed);
        const p = popHistory(h)!;
        expect(p.range).toMatchObject({ start: fixed.start, end: fixed.end });
        const p2 = popHistory(p.history)!;
        expect(restore(fixed, p2.range, NOW + H)).toMatchObject({ end: NOW + H, live: true, start: NOW - 7 * H });
        expect(popHistory(p2.history)).toBeNull();
    });
});

describe('a range moved by the user, not by Live creeping forward', () => {
    const { rangeMoved } = require('../chart/timeModel') as typeof import('../chart/timeModel');
    const H = 3_600_000;
    test('a zoom, a pan or a jump moves it; a second of Live does not', () => {
        expect(rangeMoved({ start: 0, end: 8 * H }, { start: 2 * H, end: 4 * H })).toBe(true);
        expect(rangeMoved({ start: 0, end: 8 * H }, { start: H, end: 9 * H })).toBe(true);
        expect(rangeMoved({ start: 0, end: 8 * H }, { start: 1000, end: 8 * H + 1000 })).toBe(false);
    });
});

describe('the final read of a fixed range whose end has passed', () => {
    const DAY_START = Date.UTC(2026, 10, 29);
    const day = { start: DAY_START, end: DAY_START + 86_400_000, live: false };
    const lastRead = day.end - 20_000;

    test('once its end has settled, when what is shown was read before that', () => {
        // (Read at 23:59:40: its last 20 seconds and its last bar are missing.)
        expect(finalReadDue(day, lastRead, day.end + 30_000, null)).toBe(false);
        expect(finalReadDue(day, lastRead, day.end + 60_000, null)).toBe(true);
        // (A read once the end had settled has everything.)
        expect(finalReadDue(day, day.end + 60_000, day.end + 90_000, null)).toBe(false);
        expect(finalReadDue(day, day.end + 3_600_000, day.end + 7_200_000, null)).toBe(false);
    });

    test('once per range, also when it fails; another range is judged on its own', () => {
        expect(finalReadDue(day, lastRead, day.end + 65_000, { start: day.start, end: day.end })).toBe(false);
        expect(finalReadDue(day, lastRead, day.end + 65_000, { start: day.start - 86_400_000, end: day.start })).toBe(true);
    });

    test('not while live or still ending later, nor before anything of the range was read', () => {
        expect(finalReadDue({ ...day, live: true }, lastRead, day.end + 65_000, null)).toBe(false);
        expect(finalReadDue(day, lastRead, day.end - 1, null)).toBe(false);
        expect(finalReadDue(day, null, day.end + 65_000, null)).toBe(false);
    });
});

describe('a chart snapshot opened under the configuration now', () => {
    const D = 24 * H;
    const pens = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `p${i}`, kind: 'tag' as const, path: `[default]T${i}`,
        color: '#2a78d6', visible: true, axis: 'auto' as const, line: 'linear' as const }));
    const saved = (over: Partial<ChartState>): ChartState => ({ ...defaultState(NOW - 5 * D), ...over });
    const rules = (maxPens: number, maxRange: number) => ({ maxPens, maxRange, tz: 'UTC' });

    test('a saved fixed week after the maximum went down to a day: its last day, and the notice says so', () => {
        const s = saved({ start: NOW - 9 * D, end: NOW - 2 * D, live: false });
        const before = JSON.stringify(s);
        const a = adaptChart(s, rules(20, D), NOW);
        expect([a.state.start, a.state.end, a.state.live]).toEqual([NOW - 3 * D, NOW - 2 * D, false]);
        expect(a.cutSpan).toBe(7 * D);
        // The snapshot itself is left as it was.
        expect(JSON.stringify(s)).toBe(before);
        expect(adaptNotice('saved', s, a, rules(20, D))).toBe('This saved chart covers 7 days and a chart here shows at most 1 day: it shows the last 1 day.');
    });

    test('a live week without an expression ends now with the shorter span, so later ticks keep a day', () => {
        const s = saved({ start: NOW - 12 * D, end: NOW - 5 * D, live: true });
        const a = adaptChart(s, rules(20, D), NOW);
        expect([a.state.start, a.state.end, a.state.live]).toEqual([NOW - D, NOW, true]);
        const later = tick(a.state, NOW + H);
        expect(later.end - later.start).toBe(D);
    });

    test('a range kept as an expression is worked out now; one longer than allowed loses the expression', () => {
        const today = adaptChart(saved({ expr: { from: 'now/d', to: 'now' } }), rules(20, 7 * D), NOW);
        expect([today.state.start, today.state.end, today.state.live, today.state.expr]).toEqual([Date.UTC(2026, 10, 25), NOW, true, { from: 'now/d', to: 'now' }]);
        expect(today.cutSpan).toBeNull();
        const month = adaptChart(saved({ expr: { from: 'now-30d', to: 'now' } }), rules(20, 7 * D), NOW);
        expect([month.state.start, month.state.end, month.state.live, month.state.expr]).toEqual([NOW - 7 * D, NOW, true, undefined]);
        expect(month.cutSpan).toBe(30 * D);
        // (An expression that no longer reads keeps the range it had.)
        const bad = adaptChart(saved({ start: NOW - 2 * H, end: NOW - H, live: false, expr: { from: 'now-x', to: 'now' } }), rules(20, D), NOW);
        expect([bad.state.start, bad.state.end, bad.state.expr]).toEqual([NOW - 2 * H, NOW - H, undefined]);
    });

    test('pens past the limit are left out, together with the range; both are said', () => {
        const s = saved({ pens: pens(5), start: NOW - 9 * D, end: NOW - 2 * D, live: false });
        const a = adaptChart(s, rules(3, D), NOW);
        expect(a.state.pens.map((p) => p.id)).toEqual(['p0', 'p1', 'p2']);
        expect(a.leftOut).toBe(2);
        expect(s.pens).toHaveLength(5);
        expect(adaptNotice('link', s, a, rules(3, D))).toBe('This link has 5 pens and a chart here has at most 3: the first 3 are shown. '
            + 'This link covers 7 days and a chart here shows at most 1 day: it shows the last 1 day.');
    });

    test('a snapshot within the limits opens as it is, and says nothing', () => {
        const s = saved({ pens: pens(2), start: NOW - 3 * H, end: NOW - H, live: false });
        const a = adaptChart(s, rules(3, D), NOW);
        expect(a.state).toEqual(s);
        expect(adaptNotice('view', s, a, rules(3, D))).toBeNull();
        expect(adaptChart(s, rules(Infinity, Infinity), NOW).cutSpan).toBeNull();
    });
});
