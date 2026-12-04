import { ChartState, defaultState } from '../chart/state';
import { formatInput } from '../chart/format';
import {
    adaptChart, adaptNotice, adaptOnScreen, EARLIEST, emptyHistory, finalReadDue, followClock, goToNow, keptRange, LATEST, MAX_SPAN, pan, parseSpan,
    pickRange, popHistory, pushHistory, restore, setLive, setRange, shiftHalf, tick, zoom, zoomOut
} from '../chart/timeModel';
import { resolveRange } from '../chart/timeRange';

const H = 3600_000;
const NOW = Date.UTC(2026, 10, 25, 12);
const MAX = 366 * 24 * H;
const tzOther = 'Europe/Brussels';
const fixed = { start: NOW - 10 * H, end: NOW - 2 * H, live: false, spanLock: false };
const live = { start: NOW - 8 * H, end: NOW, live: true, spanLock: false };

describe('time model', () => {
    test('spans parse', () => {
        expect(parseSpan('15m')).toBe(15 * 60_000);
        expect(parseSpan('8h')).toBe(8 * H);
        expect(parseSpan(' 7 d ')).toBe(7 * 24 * H);
        expect(parseSpan('1mo')).toBe(30 * 24 * H);
        // (As in the time picker: M a month, m a minute.)
        expect(parseSpan('1M')).toBe(30 * 24 * H);
        expect(parseSpan('1m')).toBe(60_000);
        expect(parseSpan('2W')).toBe(14 * 24 * H);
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
        expect(restore(fixed, p2.range, NOW + H, Infinity, 'UTC').chart).toMatchObject({ end: NOW + H, live: true, start: NOW - 7 * H });
        expect(popHistory(p2.history)).toBeNull();
    });

    test('the original live range survives expiration of old Back entries', () => {
        expect(pushHistory(emptyHistory(), live).origin).toBeUndefined();
        let h = pushHistory(emptyHistory(), live, true);
        for (let i = 0; i < 80; i++) {
            h = pushHistory(h, { start: fixed.start - i * H, end: fixed.end - i * H, live: false });
        }
        expect(h.stack[0].live).toBe(false);
        expect(h.origin).toEqual(keptRange(live));
        while (h.stack.length) h = popHistory(h)!.history;
        expect(h.origin).toEqual(keptRange(live));
        expect(popHistory(pushHistory(emptyHistory(), live, true))!.history.origin).toBeUndefined();
    });

    test('Back preserves the exploration origin when a later step happens to match it', () => {
        let h = pushHistory(emptyHistory(), live, true);
        h = pushHistory(h, fixed);
        h = pushHistory(h, live);
        h = popHistory(h)!.history;
        expect(h.origin).toEqual(keptRange(live));
        h = popHistory(h)!.history;
        expect(popHistory(h)!.history.origin).toBeUndefined();
    });

    test('Today so far in Brussels, a zoom, Back, then a tick: still Brussels\' today, as an expression', () => {
        const tz = 'Europe/Brussels';
        // 25 November, 12:00 UTC: Brussels' day started at 24 November 23:00 UTC.
        const midnight = Date.UTC(2026, 10, 24, 23);
        const r = resolveRange('now/d', 'now', tz, NOW);
        if (!r.ok) throw new Error('not a range');
        const today = { ...defaultState(NOW), start: r.start, end: r.end, live: r.live, expr: r.expr };
        expect([today.start, today.live]).toEqual([midnight, true]);
        // The zoom keeps the range it left, with its expression and zone (as the chart's sync link gives it).
        const h = pushHistory(emptyHistory(), keptRange(today, tz));
        expect(h.stack[0]).toEqual({ start: midnight, end: NOW, live: true, expr: { from: 'now/d', to: 'now' }, zone: tz });
        const zoomed = { ...zoom(today, 0.25, 0.5, NOW, MAX), expr: undefined };
        // Back an hour later, on a chart whose own zone is UTC: Brussels' today, up to now, kept as Today so far.
        const back = restore(zoomed, popHistory(h)!.range, NOW + H, MAX, 'UTC');
        expect([back.chart.start, back.chart.end, back.chart.live]).toEqual([midnight, NOW + H, true]);
        expect(back.chart.expr).toEqual({ from: 'now/d', to: 'now' });
        expect(back.full).toEqual({ start: midnight, end: NOW + H, live: true, expr: { from: 'now/d', to: 'now' }, zone: tz });
        // The tick that follows keeps its start at midnight (it no longer creeps forward as a rolling span).
        const later = followClock(back.chart, NOW + 2 * H, back.full.zone!, MAX);
        expect([later.start, later.end]).toEqual([midnight, NOW + 2 * H]);
        // Within a shorter maximum range: the newest part, still the expression; `full` is the whole.
        const cut = restore(zoomed, popHistory(h)!.range, NOW + H, 4 * H, 'UTC');
        expect([cut.chart.start, cut.chart.end, cut.chart.expr]).toEqual([NOW - 3 * H, NOW + H, { from: 'now/d', to: 'now' }]);
        expect(cut.full.start).toBe(midnight);
    });

    test('Reset brings back the first range with its expression; one kept without a zone is worked out in the chart\'s', () => {
        const home = { ...defaultState(NOW), start: Date.UTC(2026, 10, 25), end: NOW, live: true, expr: { from: 'now/d', to: 'now' } };
        const h = emptyHistory(home);
        // (Only the range is kept, not the chart.)
        expect(h.home).toEqual({ start: Date.UTC(2026, 10, 25), end: NOW, live: true, expr: { from: 'now/d', to: 'now' } });
        const r = restore({ ...home, start: NOW - H, expr: undefined }, h.home!, NOW + H, MAX, 'Asia/Tokyo');
        // Tokyo's day began at 15:00 UTC the day before.
        expect([r.chart.start, r.chart.end, r.chart.expr]).toEqual([Date.UTC(2026, 10, 24, 15), NOW + H, { from: 'now/d', to: 'now' }]);
        expect(r.full.zone).toBeUndefined();
        // The same range in another zone is another entry; the same twice is one.
        let s = pushHistory(emptyHistory(), keptRange(home, 'UTC'));
        s = pushHistory(s, keptRange(home, 'UTC'));
        s = pushHistory(s, keptRange(home, tzOther));
        expect(s.stack.map((e) => e.zone)).toEqual(['UTC', tzOther]);
        // A fixed range comes back as it was, without an expression.
        expect(restore(home, { start: NOW - 3 * H, end: NOW - H, live: false }, NOW + H, MAX, 'UTC').chart)
            .toMatchObject({ start: NOW - 3 * H, end: NOW - H, live: false, expr: undefined });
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

    test('the chart on screen under a configuration changed in place: kept as it is while it fits, else cut and said', () => {
        const shown = saved({ pens: pens(5), start: NOW - 2 * D, end: NOW - D, live: false, expr: { from: 'now-2d', to: 'now-1d' } });
        // (It fits: nothing worked out again, not even its expression.)
        expect(adaptOnScreen(shown, rules(10, 7 * D), NOW + H)).toBeNull();
        expect(adaptOnScreen(shown, rules(5, D), NOW)).toBeNull();
        // Maximum Pens down to 3: its first three pens, said as for the chart.
        const fewer = adaptOnScreen(shown, rules(3, 7 * D), NOW)!;
        expect(fewer.state.pens.map((p) => p.id)).toEqual(['p0', 'p1', 'p2']);
        expect(adaptNotice('chart', shown, fewer, rules(3, 7 * D))).toContain('3');
        // Maximum range down to 12 hours: its last 12 hours.
        const shorter = adaptOnScreen(shown, rules(10, 12 * H), NOW)!;
        expect([shorter.state.start, shorter.state.end]).toEqual([NOW - D - 12 * H, NOW - D]);
        expect(adaptNotice('chart', shown, shorter, rules(10, 12 * H))).toBe('This chart covers 1 day and a chart here shows at most 12 hours: it shows the last 12 hours.');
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

describe('the times any chart shows, whatever its maximum range', () => {
    const rules = (maxPens: number, maxRange: number) => ({ maxPens, maxRange, tz: 'UTC' });
    const inside = (c: { start: number; end: number }) => {
        expect(c.start).toBeGreaterThanOrEqual(EARLIEST);
        expect(c.end).toBeLessThanOrEqual(LATEST);
        expect(c.end - c.start).toBeLessThanOrEqual(MAX_SPAN);
        expect(c.end).toBeGreaterThan(c.start);
        // (What render writes: a Date it can format.)
        expect(() => formatInput(c.start, tzOther)).not.toThrow();
        expect(() => formatInput(c.end, tzOther)).not.toThrow();
    };

    test('zooming out with no maximum range stops at about 100 years, after 1970', () => {
        let f = { ...fixed };
        let l = { ...live };
        for (let i = 0; i < 200; i++) {
            f = zoomOut(f, NOW, Infinity);
            l = zoomOut(l, NOW, Infinity);
            inside(f);
            inside(l);
        }
        expect(l.end).toBe(NOW);
        expect(l.live).toBe(true);
        // (A fixed range grows forward from 1970 up to now.)
        expect(f.end).toBe(NOW);
        expect(f.start).toBe(Math.max(EARLIEST, NOW - MAX_SPAN));
        let w = { ...fixed };
        for (let i = 0; i < 1000; i++) w = zoom(w, 1.25, 0.3, NOW, Infinity);
        inside(w);
        expect(zoom(fixed, Infinity, 0.5, NOW, Infinity)).toMatchObject({ start: EARLIEST, end: NOW });
    });

    test('panning and the half steps back stop at 1970 with the span kept', () => {
        let c = { ...fixed };
        for (let i = 0; i < 100; i++) c = pan(c, -1e15, NOW);
        inside(c);
        expect(c).toMatchObject({ start: EARLIEST, end: EARLIEST + 8 * H });
        let d = { ...fixed, start: NOW - 50 * 365 * 24 * H };
        for (let i = 0; i < 100; i++) d = shiftHalf(d, -1, NOW);
        inside(d);
        expect(d.start).toBe(EARLIEST);
        expect(d.end - d.start).toBe(NOW - 2 * H - (NOW - 50 * 365 * 24 * H));
    });

    test('a range set or picked past the edges loses its start or is held to the year 9999', () => {
        inside(setRange(fixed, -1e16, NOW - H, NOW, Infinity));
        inside(pickRange(fixed, -Infinity, NOW, true, NOW, Infinity));
        inside(pickRange(fixed, 8e15, 8.6e15, false, NOW, Infinity));
        expect(pickRange(fixed, 8e15, 8.6e15, false, NOW, Infinity).end).toBe(LATEST);
        expect(setRange(fixed, NaN, NOW, NOW, Infinity)).toBe(fixed);
    });

    test('a link or saved chart before 1970 or longer than 100 years opens within them', () => {
        const old = { ...defaultState(NOW), start: Date.UTC(1950, 0, 1), end: Date.UTC(1971, 0, 1), live: false };
        const a = adaptChart(old, rules(10, Infinity), NOW);
        inside(a.state);
        expect(a.state).toMatchObject({ start: EARLIEST, end: Date.UTC(1971, 0, 1) });
        const long = { ...defaultState(NOW), start: Date.UTC(1800, 0, 1), end: NOW, live: false };
        const b = adaptChart(long, rules(10, Infinity), NOW);
        inside(b.state);
        expect(b.cutSpan).toBe(NOW - Date.UTC(1800, 0, 1));
        expect(adaptNotice('link', long, b, rules(10, Infinity))).toContain('a chart here shows at most 100 years');
    });

    test('a live expression reaching before 1970 follows the clock from 1970', () => {
        const c = { ...live, start: EARLIEST, end: NOW - 60_000, expr: { from: 'now-80y', to: 'now' } };
        const next = followClock(c, NOW, 'UTC', Infinity);
        expect(next.start).toBe(Math.max(EARLIEST, NOW - MAX_SPAN));
        expect(next.end).toBe(NOW);
    });
});
