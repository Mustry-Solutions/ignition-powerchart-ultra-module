import { chainScale, CUT_PX, cutText, scaleTicks, scaleTimeText, sinceScale, timeNear, xNear } from '../chart/timeScale';

const H = 3_600_000;
const T0 = Date.UTC(2026, 11, 8, 8, 0);
// Two capsules of 2 h and 1 h, 3 h apart.
const caps = [{ start: T0, end: T0 + 2 * H }, { start: T0 + 5 * H, end: T0 + 6 * H }];

describe('Chain View\'s scale', () => {
    const s = chainScale(caps, T0 + 10 * H);

    test('the capsules end to end from the first one\'s start, a narrow cut between, which says how much time it left out', () => {
        expect(s.segments.map((g) => g.x0)).toEqual([T0, T0 + 2 * H + s.cuts[0].x1 - s.cuts[0].x0]);
        expect(s.cuts).toHaveLength(1);
        expect(s.cuts[0].ms).toBe(3 * H);
        // (A narrow band across the plot: CUT_PX of 1000 px.)
        const px = ((s.cuts[0].x1 - s.cuts[0].x0) / (s.max - s.min)) * 1000;
        expect(px).toBeCloseTo(CUT_PX, 0);
        // (Wider plots, the same few pixels.)
        const wide = chainScale(caps, T0 + 10 * H, 2000);
        expect(((wide.cuts[0].x1 - wide.cuts[0].x0) / (wide.max - wide.min)) * 2000).toBeCloseTo(CUT_PX, 0);
        expect(cutText(s.cuts[0].ms)).toBe('3 h cut');
        expect(s.max).toBe(s.segments[1].x0 + H);
    });

    test('a time maps to x and back; a time cut out has no x, a cut no time', () => {
        expect(s.toX(T0 + H)).toBe(T0 + H);
        expect(s.toTime(T0 + H)).toBe(T0 + H);
        expect(s.toX(T0 + 3 * H)).toBeNull();
        expect(s.toTime((s.cuts[0].x0 + s.cuts[0].x1) / 2)).toBeNull();
        const x = s.toX(T0 + 5.5 * H)!;
        expect(s.toTime(x)).toBe(T0 + 5.5 * H);
    });

    test('near a cut: the edge on the side asked for', () => {
        const mid = (s.cuts[0].x0 + s.cuts[0].x1) / 2;
        expect(timeNear(s, mid, -1)).toBe(T0 + 2 * H);
        expect(timeNear(s, mid, 1)).toBe(T0 + 5 * H);
        expect(xNear(s, T0 + 3 * H)).toBe(s.segments[1].x0);
        expect(xNear(s, T0 - H)).toBe(T0);
    });

    test('each capsule\'s start with its full date and time, and ticks inside it clear of that label', () => {
        const ticks = scaleTicks(s, s.min, s.max, 1200, 'UTC', T0);
        const strong = ticks.filter((t) => t.strong);
        expect(strong.map((t) => t.label)).toEqual(['Tue 8 Dec 08:00', 'Tue 8 Dec 13:00']);
        const inner = ticks.filter((t) => !t.strong);
        expect(inner.length).toBeGreaterThan(0);
        expect(inner.every((t) => /^\d\d:\d\d$/.test(t.label))).toBe(true);
    });

    test('the x-trace\'s header: the real time, or the cut', () => {
        expect(scaleTimeText(s, T0 + H, 'UTC')).toContain('09:00');
        expect(scaleTimeText(s, (s.cuts[0].x0 + s.cuts[0].x1) / 2, 'UTC')).toBe('3 h cut out');
    });

    test('an open capsule ends now, and its growing moves no cut', () => {
        const live = chainScale([{ start: T0, end: T0 + H, open: true }], T0 + 4 * H);
        expect(live.segments[0]).toMatchObject({ end: T0 + 4 * H, open: true });
        const two = (now: number) => chainScale([caps[0], { start: T0 + 5 * H, end: T0 + 5 * H, open: true }], now);
        expect(two(T0 + 6 * H).cuts).toEqual(two(T0 + 9 * H).cuts);
        expect(two(T0 + 6 * H).segments[1].x0).toBe(two(T0 + 9 * H).segments[1].x0);
    });
});

describe('Capsule Time\'s scale', () => {
    const s = sinceScale(caps, T0 + 10 * H);

    const N = T0 + 5 * H;

    test('every capsule from the newest one\'s start, as long as the longest; a time maps through the newest', () => {
        expect([s.min, s.max]).toEqual([N, N + 2 * H]);
        expect(s.toX(T0 + 5.5 * H)).toBe(T0 + 5.5 * H);
        expect(s.toX(T0 + H)).toBeNull();
        expect(s.toTime(N + 0.5 * H)).toBe(N + 0.5 * H);
    });

    test('ticks at whole durations since the start', () => {
        const ticks = scaleTicks(s, s.min, s.max, 800, 'UTC', T0);
        expect(ticks[0]).toEqual({ x: N, label: 'start', strong: true });
        expect(ticks.map((t) => t.label)).toContain('+1 h');
        expect(scaleTimeText(s, N + 1.5 * H, 'UTC')).toBe('+1 h 30 min from each start');
    });
});
