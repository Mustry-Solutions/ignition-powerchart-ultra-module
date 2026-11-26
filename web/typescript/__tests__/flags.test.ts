import { clusterFlags, FLAG_GAP, flagX, NoteFlag } from '../chart/flags';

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
