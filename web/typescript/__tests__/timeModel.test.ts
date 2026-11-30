import {
    emptyHistory, finalReadDue, goToNow, pan, parseSpan, popHistory, pushHistory, restore, setLive, setRange, tick, zoom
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
