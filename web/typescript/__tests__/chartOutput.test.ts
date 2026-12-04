import { ChartOutput, OUTPUT_DELAY_MS, OutputNow, OutputValue } from '../component/ChartOutput';

const T0 = Date.UTC(2026, 10, 30, 12);
const H = 3_600_000;

function setup(over: Partial<OutputNow> = {}) {
    let now: OutputNow = { start: T0 - H, end: T0, live: false, shifts: [], chartId: '', title: '', changed: false, ...over };
    const written: OutputValue[] = [];
    let timer: (() => void) | null = null;
    let writable = true;
    let schedules = 0;
    const out = new ChartOutput({
        writable: () => writable,
        now: () => now,
        write: (o) => written.push(o),
        setTimer: (fn, ms) => {
            expect(ms).toBe(OUTPUT_DELAY_MS);
            timer = fn;
            return ++schedules;
        },
        clearTimer: () => { timer = null; }
    });
    return {
        out, written,
        set: (o: Partial<OutputNow>) => { now = { ...now, ...o }; },
        fire: () => { const t = timer; timer = null; t?.(); },
        pending: () => timer !== null,
        schedules: () => schedules,
        designer: () => { writable = false; }
    };
}

describe('props.output', () => {
    test('follows the chart after its delay, from as far back as the longest comparison needs', () => {
        const x = setup({ shifts: [24 * H, 7 * 24 * H], chartId: 'c1', title: 'Flow', changed: true });
        x.out.schedule();
        expect(x.written).toEqual([]);
        x.fire();
        expect(x.written).toEqual([{ start: T0 - H, end: T0, dataStart: T0 - H - 7 * 24 * H, live: false, chartId: 'c1', title: 'Flow', changed: true }]);
    });

    test('a live chart tells its bindings only once it moved a twentieth of its span; the end a pen should cover is the one asked', () => {
        const x = setup({ live: true });
        x.out.schedule();
        x.fire();
        x.set({ start: T0 - H + 60_000, end: T0 + 60_000 });
        x.out.schedule();
        x.fire();
        expect(x.written).toHaveLength(1);
        expect(x.out.coverWanted(true, T0 + 60_000)).toBe(T0);
        expect(x.out.coverWanted(false, T0 + 60_000)).toBe(T0 + 60_000);
        x.set({ start: T0 - H + 3 * 60_000 + 1, end: T0 + 3 * 60_000 + 1 });
        x.out.schedule();
        x.fire();
        expect(x.written).toHaveLength(2);
        // (Another span, or the saved chart changed: told at once.)
        x.set({ changed: true });
        x.out.schedule();
        x.fire();
        expect(x.written).toHaveLength(3);
    });

    test('continuous responsive ticks keep the scheduled output and publish the latest state', () => {
        const x = setup({ live: true });
        for (let i = 0; i <= 5; i++) {
            x.set({ start: T0 - H + i * 100, end: T0 + i * 100 });
            x.out.schedule(true);
        }
        expect(x.schedules()).toBe(1);
        x.fire();
        expect(x.written[0].end).toBe(T0 + 500);
        x.out.schedule(true);
        expect(x.schedules()).toBe(2);
    });

    test('an export writes its captured range at once and holds what follows until it is released', () => {
        const x = setup({ live: true, shifts: [H] });
        const range = x.out.capture(T0 + 1234);
        expect(range).toEqual({ start: T0 - H, end: T0 + 1234, dataStart: T0 - 2 * H });
        x.out.hold(range);
        expect(x.written).toEqual([{ ...range, live: true, chartId: '', title: '', changed: false }]);
        // A live tick, a new range: held.
        x.set({ start: T0, end: T0 + H });
        x.out.schedule();
        x.fire();
        expect(x.written).toHaveLength(1);
        expect(x.out.coverWanted(true, T0 + H)).toBe(T0 + 1234);
        // Two exports at once: the output follows the chart once both are done.
        x.out.hold(x.out.capture(T0 + H));
        x.out.release();
        expect(x.pending()).toBe(false);
        x.out.release();
        x.fire();
        expect(x.written[x.written.length - 1]).toMatchObject({ start: T0, end: T0 + H, dataStart: T0 - H });
    });

    test('never written where it may not be (the Designer saves every prop a component holds)', () => {
        const x = setup();
        x.designer();
        x.out.schedule();
        x.fire();
        x.out.hold(x.out.capture(T0));
        expect(x.written).toEqual([]);
    });
});
