import { clusterFlags, FLAG_GAP, flagX, NoteFlag, noteFlags } from '../chart/flags';
import { arrange } from '../chart/layout';
import { PenState } from '../chart/state';

const flag = (id: string, x: number, y = 10): NoteFlag => ({ id, x, y, color: '#000', text: id, open: true });

describe('note flags', () => {
    it('groups flags within 24 px on one plot, keeps the others apart', () => {
        const groups = clusterFlags([flag('a', 100), flag('b', 100.2), flag('c', 108), flag('d', 140), flag('e', 101, 200)]);
        expect(groups.map((g) => g.map((f) => f.id))).toEqual([['a', 'b', 'c'], ['d'], ['e']]);
    });

    it('makes many groups of a long run of notes, never one', () => {
        const run = Array.from({ length: 20 }, (_, i) => flag(`n${i}`, 10 + i * 10));
        const groups = clusterFlags(run);
        expect(groups.length).toBeGreaterThanOrEqual(6);
        // Each flag at its notes' time, and never on top of the one before it.
        groups.slice(1).forEach((g, i) => expect(flagX(g) - flagX(groups[i])).toBeGreaterThanOrEqual(FLAG_GAP));
        expect(groups.every((g) => g[g.length - 1].x - g[0].x <= 48)).toBe(true);
    });

    it('never draws two flags closer than a flag is wide', () => {
        // A group of two (drawn at 1386) and a single note at 1404: they would overlap, so they join.
        const groups = clusterFlags([flag('a', 1375), flag('b', 1397), flag('c', 1404)]);
        expect(groups.map((g) => g.map((f) => f.id))).toEqual([['a', 'b', 'c']]);
    });
});

describe('the flags of the notes on screen', () => {
    test('on their pen\'s plot, in the range only, saying when, on which pen, and whether a click changes them', () => {
        const T = Date.UTC(2026, 10, 30, 12);
        const H = 3_600_000;
        const pens: PenState[] = [
            { id: 'p1', kind: 'tag', path: '[default]A', unit: 'bar', color: '#111', visible: true, axis: 'auto', line: 'linear' },
            { id: 'p2', kind: 'tag', path: '[default]B', unit: 'm³/h', color: '#222', visible: true, axis: 'auto', line: 'linear' }
        ];
        const axisPens = pens.map((p) => ({ id: p.id, unit: p.unit!, side: 'auto' as const, visible: true, discrete: false,
            data: { mode: 'raw' as const, t: [T - H, T], v: [1, 2] } }));
        const { layout, geometry } = arrange(axisPens, T - H, T, true, {}, 1000, 600);
        expect(layout.plots).toBe(2);
        const flags = noteFlags({
            notes: [{ id: 'h:1', t: T - H / 2, text: 'Valve', penId: 'p2', color: '#222' }, { id: 'n1', t: T - 2 * H, text: 'Before' },
                { id: 'n2', t: T - H / 4, t2: T, text: 'Run' }],
            chart: { start: T - H, end: T, pens }, geometry, layout, tz: 'UTC',
            label: (p) => p.path!, editable: (id) => id.startsWith('h:'), source: () => 'Kept with this chart.'
        });
        expect(flags.map((f) => f.id)).toEqual(['h:1', 'n2']);
        expect(flags[0]).toMatchObject({ y: geometry.plots[1].top + 1, color: '#222', open: true });
        expect(flags[0].text).toBe('Valve\nMon 30 Nov 2026 11:30:00\nOn [default]B\nClick to change or delete');
        // (A note without a colour in the theme's secondary ink.)
        expect(flags[1]).toMatchObject({ y: geometry.plots[0].top + 1, color: 'var(--pcu-ink-2)', open: false });
        expect(flags[1].text).toMatch(/^Run\n.+ to .+\nKept with this chart\.$/);
    });
});

